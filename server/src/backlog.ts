import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';
import type { BacklogItem } from '../../shared/types.js';
import type { Bus } from './bus.js';
import type { DB } from './db.js';
import { badRequest, notFound } from './errors.js';
import { expandHome, tildify } from './launch.js';
import type { Projects } from './projects.js';
import { readAutoRun } from './autoRun.js';
import { callerInput, type Sessions } from './sessions.js';

export const BACKLOG_TITLE_MAX = 120;
export const BACKLOG_PROMPT_MAX = 12_000;
export const LAUNCHED_KEEP_MS = 7 * 24 * 3600 * 1000;

interface BacklogRow {
  id: string;
  title: string;
  prompt: string;
  auto_run: number;
  cwd: string;
  project_path: string | null;
  source_session_id: string | null;
  state: 'open' | 'launched';
  card_id: string | null;
  created_at: number;
  updated_at: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function title(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('title is required');
  const t = value.replace(/\s+/g, ' ').trim();
  if (!t) throw badRequest('title is required');
  if (t.length > BACKLOG_TITLE_MAX) throw badRequest(`title is longer than ${BACKLOG_TITLE_MAX}`);
  return t;
}

function prompt(value: unknown): string {
  if (value == null) return '';
  if (typeof value !== 'string') throw badRequest('prompt must be a string');
  const p = value.trim();
  if (p.length > BACKLOG_PROMPT_MAX) throw badRequest(`prompt is longer than ${BACKLOG_PROMPT_MAX}`);
  return p;
}

export class Backlog {
  constructor(
    private readonly db: DB,
    private readonly bus: Bus,
    private readonly sessions: Sessions,
    private readonly projects: Projects,
    private readonly homeDir: string,
  ) {}

  private toItem(r: BacklogRow): BacklogItem {
    const source = r.source_session_id ? (this.db.prepare('SELECT title, summary_title, user_title FROM sessions WHERE id = ?').get(r.source_session_id) as { title: string | null; summary_title: string | null; user_title: string | null } | undefined) : undefined;
    return {
      id: r.id,
      title: r.title,
      prompt: r.prompt,
      autoRun: r.auto_run === 1,
      cwd: r.cwd,
      projectPath: r.project_path,
      sourceId: source ? r.source_session_id : null,
      sourceTitle: source ? (source.user_title || source.summary_title || source.title || null) : null,
      state: r.state,
      cardId: r.card_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private row(id: string): BacklogRow {
    const r = this.db.prepare('SELECT * FROM backlog WHERE id = ?').get(id) as BacklogRow | undefined;
    if (!r) throw notFound('backlog item not found');
    return r;
  }

  prune(now = Date.now()): number {
    return this.db.prepare(`DELETE FROM backlog WHERE state = 'launched' AND updated_at < ?`).run(now - LAUNCHED_KEEP_MS).changes;
  }

  list(now = Date.now()): BacklogItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM backlog WHERE state = 'open' OR updated_at >= ? ORDER BY state = 'launched', created_at DESC`)
      .all(now - LAUNCHED_KEEP_MS) as BacklogRow[];
    return rows.map((r) => this.toItem(r));
  }

  private changed(): void {
    this.bus.emit({ type: 'backlog.updated', items: this.list() });
  }

  private async folder(value: unknown): Promise<{ cwd: string; projectPath: string | null }> {
    if (typeof value !== 'string' || !value.trim()) throw badRequest('cwd is required');
    const raw = value.trim();
    const abs = normalize(expandHome(raw, this.homeDir));
    if (!isAbsolute(abs)) throw badRequest('cwd must be absolute or start with ~');
    let dir = false;
    try {
      dir = statSync(abs).isDirectory();
    } catch {
      dir = false;
    }
    if (!dir) throw badRequest('cwd is not a folder');
    const projectPath = await this.projects.root(abs).catch(() => abs);
    return { cwd: tildify(abs, this.homeDir), projectPath };
  }

  async create(body: unknown, now = Date.now()): Promise<BacklogItem> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const t = title(body.title);
    const p = prompt(body.prompt);
    const autoRun = readAutoRun(body.autoRun);
    const resolveInput = callerInput(body);
    const hasCaller = resolveInput.claudeSessionId || resolveInput.agtermSessionId || resolveInput.cwd;
    const { sessionId } = hasCaller ? await this.sessions.resolve(resolveInput).catch(() => ({ sessionId: null })) : { sessionId: null };
    const source = sessionId ? this.sessions.row(sessionId) : null;
    const sourceRepo = source?.project_id != null ? (this.projects.get(source.project_id)?.path ?? null) : null;
    const where = await this.folder(body.cwd ?? sourceRepo ?? source?.cwd ?? resolveInput.cwd);
    let id = '';
    do id = randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    while (id.length < 6 || this.db.prepare('SELECT 1 FROM backlog WHERE id = ?').get(id));
    this.db
      .prepare(`INSERT INTO backlog (id, title, prompt, auto_run, cwd, project_path, source_session_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`)
      .run(id, t, p, Number(autoRun), where.cwd, where.projectPath, sessionId, now, now);
    this.changed();
    return this.toItem(this.row(id));
  }

  async update(id: string, body: unknown, now = Date.now()): Promise<BacklogItem> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const where = body.cwd === undefined ? null : await this.folder(body.cwd);
    const next = this.row(id);
    if (body.title !== undefined) next.title = title(body.title);
    if (body.autoRun !== undefined) next.auto_run = Number(readAutoRun(body.autoRun));
    if (body.prompt !== undefined) next.prompt = prompt(body.prompt);
    if (where) {
      next.cwd = where.cwd;
      next.project_path = where.projectPath;
    }
    if (body.launched === true) next.state = 'launched';
    if (body.cardId !== undefined) {
      if (typeof body.cardId !== 'string' || !this.db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(body.cardId)) throw badRequest('cardId must be a card id');
      next.state = 'launched';
      next.card_id = body.cardId;
    }
    this.db
      .prepare('UPDATE backlog SET title = ?, prompt = ?, auto_run = ?, cwd = ?, project_path = ?, state = ?, card_id = ?, updated_at = ? WHERE id = ?')
      .run(next.title, next.prompt, next.auto_run, next.cwd, next.project_path, next.state, next.card_id, Math.max(next.updated_at, now), id);
    this.changed();
    return this.toItem(this.row(id));
  }

  remove(id: string): void {
    this.row(id);
    this.db.prepare('DELETE FROM backlog WHERE id = ?').run(id);
    this.changed();
  }
}
