import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { CardShot, ShotPhase } from '../../shared/types.js';
import type { DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { expandHome } from './launch.js';
import { callerInput, type SessionRow, type Sessions } from './sessions.js';
import { sniffImage } from './uploads.js';
import { t } from '../../shared/i18n.js';

export const SHOT_MAX_BYTES = 10 * 1024 * 1024;
export const SHOT_LABEL_MAX = 80;
export const SHOT_TTL_MS = 30 * 24 * 3600 * 1000;
const TASK_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const ID_RE = /^[a-z0-9]{8,16}$/;

interface ShotRow {
  id: string;
  card_id: string;
  task_ext_id: string | null;
  label: string;
  phase: ShotPhase;
  file: string;
  mime: string;
  created_at: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function isSvg(data: Buffer): boolean {
  const head = data.subarray(0, 512).toString('utf8').trimStart();
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

export class Shots {
  constructor(
    private readonly db: DB,
    private readonly sessions: Sessions,
    readonly dir: string,
    private readonly homeDir: string,
    private readonly codexHome: string,
  ) {}

  private cardDir(cardId: string): string {
    return join(this.dir, cardId.replace(/[^\w.-]/g, '_'));
  }

  private toShot(r: ShotRow): CardShot {
    return { id: r.id, taskExtId: r.task_ext_id, label: r.label, phase: r.phase, createdAt: r.created_at, url: `/api/shots/${r.id}` };
  }

  forCard(cardId: string): CardShot[] {
    return (this.db.prepare('SELECT * FROM shots WHERE card_id = ? ORDER BY created_at').all(cardId) as ShotRow[]).map((r) => this.toShot(r));
  }

  private async destination(body: Record<string, unknown>) {
    const input = callerInput(body);
    const thread = str(body.codexThreadId);
    let candidates: SessionRow[] = [];
    if (body.cardId != null) {
      const id = str(body.cardId);
      if (!id) throw badRequest('cardId must be a non-empty string');
      const card = this.sessions.row(id);
      if (card) candidates = [card];
    } else if (input.claudeSessionId) {
      const caller = this.sessions.row(input.claudeSessionId);
      if (caller?.agent === 'claude' && caller.status !== 'ended') candidates = [caller];
    } else if (thread) {
      candidates = await this.sessions.codexRows(thread, this.codexHome, input);
    } else if (input.agtermSessionId) {
      candidates = this.sessions.tabRows(input.agtermSessionId, input.agtermPane);
    } else if (input.cwd) {
      candidates = this.sessions.cwdRows(input.cwd);
    }
    if (!candidates.length) throw notFound('no matching session for this screenshot, specify --card <id>');
    const sessionId = this.sessions.rootOf(candidates[0].id);
    if (candidates.some((row) => this.sessions.rootOf(row.id) !== sessionId)) {
      throw conflict('multiple cards match this screenshot, specify --card <id>');
    }
    if (!this.sessions.row(sessionId)) throw notFound('no card for this session');
    const tasks = new Set(candidates.map((row) => row.task_ext_id));
    return { sessionId, task: str(body.task) ?? (tasks.size === 1 ? candidates[0].task_ext_id : null) };
  }

  async add(body: unknown, now = Date.now()): Promise<CardShot> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const phase = body.phase;
    if (phase !== 'before' && phase !== 'after') throw badRequest('phase must be before or after');
    const label = str(body.label) ?? t('экран');
    if (label.length > SHOT_LABEL_MAX) throw badRequest(`label is longer than ${SHOT_LABEL_MAX}`);
    const { sessionId, task } = await this.destination(body);
    if (task && !TASK_RE.test(task)) throw badRequest('task must be a subtask id like S1');
    const raw = str(body.path);
    if (!raw) throw badRequest('path is required');
    const abs = expandHome(raw, this.homeDir);
    if (!isAbsolute(abs)) throw badRequest('path must be absolute or start with ~');
    const file = resolve(abs);
    const st = await stat(file).catch(() => null);
    if (!st || !st.isFile()) throw notFound(`no file ${file}`);
    if (st.size > SHOT_MAX_BYTES) throw badRequest(`image is larger than ${SHOT_MAX_BYTES / 1024 / 1024} MB`);
    const data = await readFile(file);
    const type = sniffImage(data) ?? (isSvg(data) ? { ext: 'svg', mime: 'image/svg+xml' } : null);
    if (!type) throw badRequest('only png, jpeg, gif, webp and svg images');
    let id = '';
    do id = randomBytes(8).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
    while (id.length < 8 || this.db.prepare('SELECT 1 FROM shots WHERE id = ?').get(id));
    const dir = this.cardDir(sessionId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = `${id}.${type.ext}`;
    await writeFile(join(dir, name), data, { mode: 0o600 });
    this.db
      .prepare('INSERT INTO shots (id, card_id, task_ext_id, label, phase, file, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, sessionId, task, label, phase, join(dir, name), type.mime, now);
    this.sessions.broadcast(sessionId);
    return this.toShot(this.row(id));
  }

  private row(id: string): ShotRow {
    const r = ID_RE.test(id) ? (this.db.prepare('SELECT * FROM shots WHERE id = ?').get(id) as ShotRow | undefined) : undefined;
    if (!r) throw notFound('screenshot not found');
    return r;
  }

  async read(id: string): Promise<{ data: Buffer; mime: string }> {
    const r = this.row(id);
    const data = await readFile(r.file).catch(() => null);
    if (!data) throw notFound('screenshot file is gone');
    return { data, mime: r.mime };
  }

  remove(id: string): void {
    const r = this.row(id);
    this.db.prepare('DELETE FROM shots WHERE id = ?').run(id);
    rmSync(r.file, { force: true });
    this.sessions.broadcast(r.card_id);
  }

  removeForCards(ids: string[]): void {
    for (const cardId of ids) {
      const rows = this.db.prepare('SELECT file FROM shots WHERE card_id = ?').all(cardId) as { file: string }[];
      if (!rows.length) continue;
      this.db.prepare('DELETE FROM shots WHERE card_id = ?').run(cardId);
      for (const r of rows) rmSync(r.file, { force: true });
      rmSync(this.cardDir(cardId), { recursive: true, force: true });
    }
  }

  prune(now = Date.now(), ttlMs = SHOT_TTL_MS): number {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.card_id, s.file FROM shots s LEFT JOIN sessions x ON x.id = s.card_id
         WHERE (x.id IS NULL OR x.status = 'ended') AND MAX(s.created_at, COALESCE(x.ended_at, 0)) < ?`,
      )
      .all(now - ttlMs) as { id: string; card_id: string; file: string }[];
    if (!rows.length) return 0;
    const del = this.db.prepare('DELETE FROM shots WHERE id = ?');
    this.db.transaction(() => {
      for (const r of rows) del.run(r.id);
    })();
    for (const r of rows) {
      try {
        rmSync(r.file, { force: true });
      } catch {
        continue;
      }
    }
    for (const cardId of new Set(rows.map((r) => r.card_id))) if (this.sessions.row(cardId)) this.sessions.broadcast(cardId);
    return rows.length;
  }
}
