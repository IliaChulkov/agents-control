import { randomBytes } from 'node:crypto';
import type { Vote, VoteAnswer, VoteConfig, VoteItem, VoteOption, VoteStatus, VoteSummary } from '../../shared/types.js';
import type { Bus } from './bus.js';
import { parseJson, type DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import type { ResolveInput, Sessions } from './sessions.js';
import { t } from '../../shared/i18n.js';

/** Decisions of a vote whose config has none, in the current language. */
export const defaultDecisions = (): VoteOption[] => [
  { key: 'approve', label: t('👍 Делаем') },
  { key: 'reject', label: t('👎 Не делаем') },
  { key: 'discuss', label: t('💬 Обсудить') },
  { key: 'later', label: t('⏳ Позже') },
];
const RESERVED = new Set(['comment_only', 'counts', 'title', 'source', 'exported_at', 'unanswered']);
const TONES = new Set(['critical', 'high', 'med', 'low', 'muted', 'ok']);
export const MAX_WAIT_SECONDS = 3600;

export interface VoteRow {
  id: string;
  session_id: string | null;
  project_id: number | null;
  project_name: string | null;
  title: string;
  config: string;
  answer: string | null;
  status: VoteStatus;
  created_at: number;
  answered_at: number | null;
}

const SELECT = 'SELECT v.*, p.name AS project_name FROM votes v LEFT JOIN projects p ON p.id = v.project_id';

export function slug(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, 60) || 'vote';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function truthy(value: unknown): boolean {
  if (value == null || value === false || value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value)) return Object.keys(value).length > 0;
  return true;
}

function validateOptions(opts: unknown, where: string): VoteOption[] {
  if (!Array.isArray(opts) || opts.length === 0) throw badRequest(`${where}: options must be a non-empty list`);
  const keys = new Set<string>();
  for (const o of opts) {
    if (!isObject(o) || !truthy(o.key) || !truthy(o.label)) throw badRequest(`${where}: each option needs key and label`);
    if (typeof o.label !== 'string' && typeof o.label !== 'number') throw badRequest(`${where}: option label must be a string`);
    o.label = String(o.label);
    if (o.body != null) {
      if (typeof o.body !== 'string') throw badRequest(`${where}: option body must be a string`);
      if (!o.body.trim()) delete o.body;
    }
    const key = String(o.key);
    o.key = key;
    if (RESERVED.has(key)) throw badRequest(`${where}: option key '${key}' is reserved`);
    if (keys.has(key)) throw badRequest(`${where}: duplicate option key '${key}'`);
    keys.add(key);
  }
  return opts as VoteOption[];
}

export function validateVoteConfig(input: unknown): VoteConfig {
  if (!isObject(input)) throw badRequest('config must be an object');
  const cfg = input;
  if (!truthy(cfg.title)) throw badRequest('title is required');
  const items = cfg.items;
  if (!Array.isArray(items) || items.length === 0) throw badRequest('items must be a non-empty list');
  const decisions = truthy(cfg.decisions) ? cfg.decisions : defaultDecisions();
  validateOptions(decisions, 'decisions');

  const seen = new Set<string>();
  const outItems: VoteItem[] = items.map((it, i) => {
    if (!isObject(it) || it.id == null || it.id === '' || !truthy(it.title)) throw badRequest(`items[${i}]: id and title are required`);
    const id = String(it.id);
    if (seen.has(id)) throw badRequest(`duplicate item id '${id}'`);
    seen.add(id);
    for (const field of ['title', 'body', 'section', 'group', 'placeholder'] as const) {
      const v = it[field];
      if (v == null) continue;
      if (typeof v === 'number') it[field] = String(v);
      else if (typeof v !== 'string') throw badRequest(`items[${i}]: ${field} must be a string`);
    }
    if ('options' in it) validateOptions(it.options, `items[${i}] (${id})`);
    const tags = it.tags;
    if (tags != null && !Array.isArray(tags)) throw badRequest(`items[${i}]: tags must be a list`);
    for (const t of (tags as unknown[] | undefined) ?? []) {
      if (typeof t !== 'string' && !(isObject(t) && typeof t.text === 'string')) throw badRequest(`items[${i}]: each tag is a string or { text }`);
      if (isObject(t) && truthy(t.tone) && !TONES.has(String(t.tone))) {
        throw badRequest(`items[${i}]: unknown tone '${String(t.tone)}', use one of ${[...TONES].sort().join(', ')}`);
      }
    }
    return { ...it, id } as unknown as VoteItem;
  });

  const title = String(cfg.title);
  return {
    title,
    source: typeof cfg.source === 'string' ? cfg.source : '',
    intro: typeof cfg.intro === 'string' ? cfg.intro : '',
    storage_key: slug(truthy(cfg.storage_key) ? String(cfg.storage_key) : title),
    decisions: decisions as VoteOption[],
    comment_placeholder: typeof cfg.comment_placeholder === 'string' ? cfg.comment_placeholder : t('Комментарий (необязательно)'),
    items: outItems,
  };
}

export function validateVoteAnswer(input: unknown): VoteAnswer {
  if (!isObject(input)) throw badRequest('answer must be an object');
  if (input.counts != null && !isObject(input.counts)) throw badRequest('answer.counts must be an object');
  if (input.comment_only != null && !Array.isArray(input.comment_only)) throw badRequest('answer.comment_only must be a list');
  return input as VoteAnswer;
}

export interface VotesOptions {
  baseUrl: string;
  agcBin: string;
  log?: (msg: string) => void;
}

export class Votes {
  private waiters = new Map<string, number>();
  constructor(
    private readonly db: DB,
    private readonly bus: Bus,
    private readonly sessions: Sessions,
    private readonly opts: VotesOptions,
  ) {}

  private rowById(id: string): VoteRow | null {
    return (this.db.prepare(`${SELECT} WHERE v.id = ?`).get(id) as VoteRow | undefined) ?? null;
  }

  private summary(r: VoteRow): VoteSummary {
    const config = parseJson<VoteConfig>(r.config, { title: r.title, items: [] });
    return {
      id: r.id,
      title: r.title,
      status: r.status,
      sessionId: r.session_id,
      projectId: r.project_id,
      projectName: r.project_name,
      items: Array.isArray(config.items) ? config.items.length : 0,
      createdAt: r.created_at,
      answeredAt: r.answered_at,
    };
  }

  private full(r: VoteRow): Vote {
    return {
      ...this.summary(r),
      config: parseJson<VoteConfig>(r.config, { title: r.title, items: [] }),
      answer: parseJson<VoteAnswer | null>(r.answer, null),
    };
  }

  private changed(id: string): Vote {
    const vote = this.require(id);
    const { config: _c, answer: _a, ...summary } = vote;
    this.bus.emit({ type: 'vote.updated', vote: summary });
    if (vote.sessionId) this.sessions.broadcast(vote.sessionId);
    return vote;
  }

  get(id: string): Vote | null {
    const r = this.rowById(id);
    return r ? this.full(r) : null;
  }

  require(id: string): Vote {
    const v = this.get(id);
    if (!v) throw notFound('vote not found');
    return v;
  }

  url(id: string): string {
    return `${this.opts.baseUrl}/votes/${id}`;
  }

  async create(body: unknown, now = Date.now()): Promise<{ id: string; url: string }> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const config = validateVoteConfig(body.config);
    const resolveInput: ResolveInput = {
      claudeSessionId: typeof body.claudeSessionId === 'string' ? body.claudeSessionId : null,
      agtermSessionId: typeof body.agtermSessionId === 'string' ? body.agtermSessionId : null,
      agtermPane: typeof body.agtermPane === 'string' ? body.agtermPane : null,
      cwd: typeof body.cwd === 'string' ? body.cwd : null,
    };
    const { sessionId, projectId } = await this.sessions.resolve(resolveInput);
    let id = '';
    do id = randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    while (id.length < 6 || this.rowById(id));
    this.db
      .prepare('INSERT INTO votes (id, session_id, project_id, title, config, status, created_at, attention_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, sessionId, projectId, config.title, JSON.stringify(config), 'open', now, now);
    this.changed(id);
    return { id, url: this.url(id) };
  }

  inbox(sessionId: string, promptAt: number | null) {
    const open = this.db.prepare(`SELECT id, attention_at FROM votes WHERE session_id = ? AND status = 'open'`).all(sessionId) as { id: string; attention_at: number | null }[];
    const pendingVotes: Record<string, number> = {};
    for (const vote of open) {
      if (vote.attention_at != null && vote.attention_at >= (promptAt ?? 0)) pendingVotes[vote.id] = vote.attention_at;
    }
    return { openVotes: open.length, pendingVotes };
  }

  markSeen(sessionId: string, votes: Record<string, unknown>) {
    const mark = this.db.prepare(`UPDATE votes SET attention_at = NULL WHERE session_id = ? AND id = ? AND status = 'open' AND attention_at = ?`);
    for (const [id, at] of Object.entries(votes)) {
      if (typeof at === 'number') mark.run(sessionId, id, at);
    }
  }

  list(status?: string | null, projectId?: number | null): VoteSummary[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (status) {
      where.push('v.status = ?');
      params.push(status);
    }
    if (projectId != null) {
      where.push('v.project_id = ?');
      params.push(projectId);
    }
    const sql = `${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY v.created_at DESC, v.rowid DESC`;
    return (this.db.prepare(sql).all(...params) as VoteRow[]).map((r) => this.summary(r));
  }

  listForSession(sessionId: string): VoteSummary[] {
    return (this.db.prepare(`${SELECT} WHERE v.session_id = ? ORDER BY v.created_at DESC, v.rowid DESC`).all(sessionId) as VoteRow[]).map((r) => this.summary(r));
  }

  async answer(id: string, body: unknown, now = Date.now()): Promise<Vote> {
    const current = this.rowById(id);
    if (!current) throw notFound('vote not found');
    const answer = validateVoteAnswer(isObject(body) ? body.answer : undefined);
    const res = this.db.prepare(`UPDATE votes SET answer = ?, status = 'answered', answered_at = ? WHERE id = ? AND status != 'closed'`).run(JSON.stringify(answer), now, id);
    if (res.changes === 0) throw conflict('vote is closed');
    const awaited = (this.waiters.get(id) ?? 0) > 0;
    const vote = this.changed(id);
    if (!awaited) await this.ping(vote);
    return vote;
  }

  /** Replaces the items of an open vote in place: same id and url, the page re-reads it. */
  update(id: string, body: unknown): Vote {
    const current = this.rowById(id);
    if (!current) throw notFound('vote not found');
    if (!isObject(body)) throw badRequest('body must be an object');
    if (current.status !== 'open') throw conflict(`vote is ${current.status}, create a new one`);
    const config = validateVoteConfig(body.config);
    const res = this.db
      .prepare(`UPDATE votes SET title = ?, config = ?, attention_at = MAX(?, COALESCE(attention_at, created_at) + 1) WHERE id = ? AND status = 'open'`)
      .run(config.title, JSON.stringify(config), Date.now(), id);
    if (res.changes === 0) throw conflict('vote is not open anymore, create a new one');
    return this.changed(id);
  }

  remove(id: string): void {
    const current = this.rowById(id);
    if (!current) throw notFound('vote not found');
    this.db.prepare('DELETE FROM votes WHERE id = ?').run(id);
    this.removed(current);
  }

  /** Deletes the votes of a card that is being deleted, the caller runs it inside its transaction. */
  removeForSession(sessionId: string): VoteRow[] {
    const rows = this.db.prepare(`${SELECT} WHERE v.session_id = ?`).all(sessionId) as VoteRow[];
    this.db.prepare('DELETE FROM votes WHERE session_id = ?').run(sessionId);
    return rows;
  }

  removed(row: VoteRow): void {
    this.bus.emit({ type: 'vote.removed', id: row.id, sessionId: row.session_id });
    if (row.session_id && this.sessions.row(row.session_id)) this.sessions.broadcast(row.session_id);
  }

  close(id: string): Vote {
    if (!this.rowById(id)) throw notFound('vote not found');
    this.db.prepare(`UPDATE votes SET status = 'closed' WHERE id = ?`).run(id);
    return this.changed(id);
  }

  private async ping(vote: Vote): Promise<void> {
    if (!vote.sessionId) return;
    const row = this.sessions.row(vote.sessionId);
    if (!row || !this.sessions.canMessage(row)) return;
    const text = t('ответ на голосование "{title}" готов: {agc} vote get {id}', { title: vote.title, agc: this.opts.agcBin, id: vote.id });
    const sent = await this.sessions.deliver(row, text);
    if (!sent.delivered) this.opts.log?.(`vote ${vote.id}: ping failed: ${sent.error}`);
  }

  wait(id: string, timeoutSeconds: number, signal?: AbortSignal): Promise<Vote | null> {
    const current = this.require(id);
    if (current.status === 'answered') return Promise.resolve(current);
    const seconds = Math.max(0, Math.min(Number.isFinite(timeoutSeconds) ? timeoutSeconds : 600, MAX_WAIT_SECONDS));
    this.waiters.set(id, (this.waiters.get(id) ?? 0) + 1);
    return new Promise((resolve) => {
      let done = false;
      const finish = (value: Vote | null) => {
        if (done) return;
        done = true;
        const left = (this.waiters.get(id) ?? 1) - 1;
        if (left > 0) this.waiters.set(id, left);
        else this.waiters.delete(id);
        clearTimeout(timer);
        off();
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const onAbort = () => finish(null);
      const off = this.bus.on((event) => {
        if (event.type === 'vote.updated' && event.vote.id === id && event.vote.status === 'answered') finish(this.get(id));
        if (event.type === 'vote.removed' && event.id === id) finish(null);
      });
      const timer = setTimeout(() => finish(null), seconds * 1000);
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}
