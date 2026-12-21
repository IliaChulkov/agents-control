import { createHash } from 'node:crypto';
import type { ReviewComment, ReviewMark, ReviewReply, ReviewRound, ReviewState, ReviewThread } from '../../shared/types.js';
import type { DB } from './db.js';
import { parseJson } from './db.js';
import { snapshotTree } from './diff.js';
import { badRequest, notFound } from './errors.js';
import type { GitRunner } from './git.js';
import { t } from '../../shared/i18n.js';

export const REVIEW_ROUNDS_KEEP = 10;
export const REVIEW_QUESTIONS_KEEP = 30;
export const REVIEW_REPLY_MAX = 4000;
const CONTEXT_LINES = 3;
const SNAPSHOT_LINE_MAX = 500;

export interface Snapshot {
  start: number;
  before: string[];
  lines: string[];
  after: string[];
  eof: boolean;
  between?: string[];
  hash?: string | null;
}

export type FileLines = string[] | null | undefined;

export interface SnapshotFiles {
  side: (side: 'old' | 'new', path: string) => Promise<FileLines>;
}

interface RoundRow {
  id: number;
  card_id: string;
  n: number;
  note: string | null;
  rev: string | null;
  created_at: number;
}

interface ThreadRow {
  project_checkout: number;
  id: number;
  card_id: string;
  round_id: number | null;
  kind: 'comment' | 'question';
  n: number;
  path: string;
  line: number | null;
  from_line: number | null;
  side: 'old' | 'new';
  code: string | null;
  suggestion: string | null;
  text: string;
  snapshot: string | null;
  closed_at: number | null;
  created_at: number;
}

interface ReplyRow {
  id: number;
  thread_id: number;
  author: 'agent' | 'user';
  text: string;
  created_at: number;
}

export function toLines(data: Buffer | string): string[] {
  const text = typeof data === 'string' ? data : data.toString('utf8');
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

const clip = (lines: string[]) => lines.map((l) => l.slice(0, SNAPSHOT_LINE_MAX));
const same = (a: string, b: string) => a.trimEnd() === b.trimEnd();

function matchAt(cur: string[], block: string[], p: number): boolean {
  if (p < 0 || p + block.length > cur.length) return false;
  for (let i = 0; i < block.length; i++) if (!same(cur[p + i], block[i])) return false;
  return true;
}

function findAll(cur: string[], block: string[]): number[] {
  if (!block.length) return [];
  const hits: number[] = [];
  for (let p = 0; p + block.length <= cur.length; p++) if (matchAt(cur, block, p)) hits.push(p);
  return hits;
}

function nearest(list: number[], x: number): number | null {
  let best: number | null = null;
  for (const p of list) if (best == null || Math.abs(p - x) < Math.abs(best - x)) best = p;
  return best;
}

const distinctive = (lines: string[]) => lines.join('').replace(/[\s{}()[\];,.'"`<>/]/g, '').length >= 8;

function anchors(snap: Snapshot, cur: string[]): { end: number | null; start: number | null } {
  const exp = snap.start - 1;
  const ends = snap.before.length ? findAll(cur, snap.before).map((p) => p + snap.before.length) : snap.start === 1 ? [0] : [];
  const starts = snap.after.length ? findAll(cur, snap.after) : snap.eof ? [cur.length] : [];
  const end = nearest(ends, exp);
  const start = nearest(
    starts.filter((s) => end == null || s >= end),
    (end ?? exp) + (snap.between?.length ?? snap.lines.length),
  );
  return { end, start };
}

export function takeSnapshot(file: string[], from: number, to: number): Snapshot {
  const a = Math.max(1, Math.min(from, to));
  const b = Math.max(a, to);
  return {
    start: a,
    before: clip(file.slice(Math.max(0, a - 1 - CONTEXT_LINES), a - 1)),
    lines: clip(file.slice(a - 1, b)),
    after: clip(file.slice(b, b + CONTEXT_LINES)),
    eof: b + CONTEXT_LINES >= file.length,
  };
}

export function hashLines(lines: string[]): string {
  return createHash('sha1').update(lines.join('\n')).digest('hex');
}

export function relocate(snap: Snapshot, cur: string[]): { mark: ReviewMark; at: { from: number; line: number } | null } {
  const size = snap.lines.length;
  const exp = snap.start - 1;
  if (size) {
    const ctx = (p: number) => {
      let n = 0;
      snap.before.forEach((l, i) => (matchAt(cur, [l], p - snap.before.length + i) ? n++ : 0));
      snap.after.forEach((l, i) => (matchAt(cur, [l], p + size + i) ? n++ : 0));
      return n;
    };
    const loose = !(snap.before.length + snap.after.length) || distinctive(snap.lines);
    const hits = findAll(cur, snap.lines)
      .map((p) => ({ p, s: ctx(p) }))
      .filter((h) => h.s > 0 || loose)
      .sort((x, y) => y.s - x.s || Math.abs(x.p - exp) - Math.abs(y.p - exp));
    if (hits.length) return { mark: 'untouched', at: { from: hits[0].p + 1, line: hits[0].p + size } };
  }
  const { end, start } = anchors(snap, cur);
  if (!cur.length || (end == null && start == null)) return { mark: 'gone', at: null };
  const clamp = (n: number) => Math.max(1, Math.min(cur.length, n));
  if (end != null && start != null) return start > end ? { mark: 'changed', at: { from: clamp(end + 1), line: clamp(start) } } : { mark: 'changed', at: { from: clamp(end), line: clamp(end) } };
  if (end != null) return { mark: 'changed', at: { from: clamp(end + 1), line: clamp(end + 1) } };
  const s = start as number;
  return { mark: 'changed', at: { from: clamp(s - size + 1), line: clamp(s) } };
}

export function relocateOld(snap: Snapshot, cur: string[]): { mark: ReviewMark; at: { from: number; line: number } | null } {
  const { end, start } = anchors(snap, cur);
  if (!cur.length || (end == null && start == null)) return { mark: 'gone', at: null };
  const place = end ?? Math.max(0, (start as number) - (snap.between?.length ?? 0));
  const line = Math.max(1, Math.min(cur.length, place + 1));
  const at = { from: line, line };
  if (snap.lines.length && matchAt(cur, snap.lines, place)) return { mark: 'changed', at };
  if (snap.between && end != null && start != null) {
    const now = cur.slice(end, start);
    return { mark: now.length === snap.between.length && now.every((l, i) => same(l, snap.between![i])) ? 'untouched' : 'changed', at };
  }
  return { mark: 'untouched', at };
}

export function markOf(row: { line: number | null; side: 'old' | 'new'; snapshot: Snapshot | null }, cur: FileLines): { mark: ReviewMark | null; at: { from: number; line: number } | null } {
  if (cur === undefined || !row.snapshot) return { mark: null, at: null };
  if (cur === null) return { mark: 'gone', at: null };
  if (row.line == null) return { mark: row.snapshot.hash === hashLines(cur) ? 'untouched' : 'changed', at: null };
  return row.side === 'old' ? relocateOld(row.snapshot, cur) : relocate(row.snapshot, cur);
}

export async function snapshotOf(c: Pick<ReviewComment, 'path' | 'line' | 'from' | 'side' | 'code'>, files: SnapshotFiles): Promise<Snapshot | null> {
  if (c.line == null) {
    const cur = await files.side('new', c.path);
    return cur === undefined ? null : { start: 1, before: [], lines: [], after: [], eof: true, hash: cur ? hashLines(cur) : null };
  }
  const from = c.from ?? c.line;
  const file = await files.side(c.side, c.path);
  const snap = file ? takeSnapshot(file, from, c.line) : c.code ? { start: from, before: [], lines: clip(c.code.split('\n')), after: [], eof: false } : null;
  if (!snap || c.side !== 'old') return snap;
  const cur = await files.side('new', c.path);
  if (cur) {
    const { end, start } = anchors({ ...snap, between: [] }, cur);
    if (end != null && start != null && start >= end) snap.between = clip(cur.slice(end, start));
  }
  return snap;
}

export function refName(cardId: string, n: number): string {
  return `refs/agc/review/${cardId.replace(/[^A-Za-z0-9_-]/g, '_')}/${n}`;
}

export interface PreparedRound {
  project: boolean;
  cardId: string;
  top: string | null;
  n: number;
  rev: string | null;
  comments: ReviewComment[];
  snapshots: (Snapshot | null)[];
}

export interface QuestionInput {
  path: string;
  from: number;
  to: number;
  code: string;
  text: string;
}

export class Reviews {
  constructor(
    private readonly db: DB,
    private readonly git: GitRunner,
  ) {}

  private readonly issued = new Map<string, number>();

  private issue(key: string, stored: number | null): number {
    const n = Math.max(stored ?? 0, this.issued.get(key) ?? 0) + 1;
    this.issued.set(key, n);
    return n;
  }

  nextRound(cardId: string): number {
    return this.issue(`${cardId}\nround`, (this.db.prepare('SELECT MAX(n) AS n FROM review_rounds WHERE card_id = ?').get(cardId) as { n: number | null }).n);
  }

  nextQuestion(cardId: string): number {
    return this.issue(`${cardId}\nquestion`, (this.db.prepare(`SELECT MAX(n) AS n FROM review_threads WHERE card_id = ? AND kind = 'question'`).get(cardId) as { n: number | null }).n);
  }

  async prepare(cardId: string, top: string | null, comments: ReviewComment[], files: SnapshotFiles | null, paths?: string[]): Promise<PreparedRound> {
    const n = this.nextRound(cardId);
    const snapshots = await Promise.all(comments.map((c) => (files ? snapshotOf(c, files).catch(() => null) : null)));
    let rev: string | null = null;
    if (top) {
      const tree = await snapshotTree(this.git, top, paths).catch(() => null);
      if (tree) {
        const head = await this.git(['rev-parse', '--verify', '--quiet', 'HEAD'], top);
        const parent = head.code === 0 && head.stdout.trim() ? ['-p', head.stdout.trim()] : [];
        const commit = await this.git(['-c', 'user.name=agents-control', '-c', 'user.email=agents-control@localhost', 'commit-tree', tree, ...parent, '-m', `agents-control review round ${n}`], top);
        if (commit.code === 0 && /^[0-9a-f]{40,64}$/.test(commit.stdout.trim())) rev = commit.stdout.trim();
      }
    }
    return { cardId, top, n, rev, comments, snapshots, project: !!paths };
  }

  async commit(p: PreparedRound, note: string, now = Date.now()): Promise<number> {
    const n = p.n;
    if (p.rev && p.top) {
      const r = await this.git(['update-ref', refName(p.cardId, n), p.rev], p.top);
      if (r.code !== 0) p.rev = null;
    }
    this.db.transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO review_rounds (card_id, n, note, rev, created_at, project_checkout) VALUES (?, ?, ?, ?, ?, ?)').run(p.cardId, n, note || null, p.rev, now, Number(p.project)).lastInsertRowid);
      const ins = this.db.prepare(
        `INSERT INTO review_threads (card_id, round_id, kind, n, path, line, from_line, side, code, suggestion, text, snapshot, created_at, project_checkout) VALUES (?, ?, 'comment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      p.comments.forEach((c, i) => ins.run(p.cardId, id, i + 1, c.path, c.line, c.from ?? null, c.side, c.code ?? null, c.suggestion ?? null, c.text, p.snapshots[i] ? JSON.stringify(p.snapshots[i]) : null, now, Number(p.project)));
    })();
    await this.prune(p.cardId, p.top);
    return n;
  }

  async prune(cardId: string, top: string | null): Promise<void> {
    const old = this.db.prepare('SELECT id, n, rev FROM review_rounds WHERE card_id = ? ORDER BY n DESC LIMIT -1 OFFSET ?').all(cardId, REVIEW_ROUNDS_KEEP) as Pick<RoundRow, 'id' | 'n' | 'rev'>[];
    for (const r of old) {
      if (r.rev && top) await this.git(['update-ref', '-d', refName(cardId, r.n)], top).catch(() => undefined);
      this.db.prepare('DELETE FROM review_rounds WHERE id = ?').run(r.id);
    }
    this.db
      .prepare(`DELETE FROM review_threads WHERE card_id = ? AND kind = 'question' AND id NOT IN (SELECT id FROM review_threads WHERE card_id = ? AND kind = 'question' ORDER BY n DESC LIMIT ?)`)
      .run(cardId, cardId, REVIEW_QUESTIONS_KEEP);
  }

  async addQuestion(cardId: string, q: QuestionInput, snapshot: Snapshot | null, n: number, now = Date.now(), project = false): Promise<ReviewThread> {
    const id = Number(
      this.db
        .prepare(`INSERT INTO review_threads (card_id, round_id, kind, n, path, line, from_line, side, code, text, snapshot, created_at, project_checkout) VALUES (?, NULL, 'question', ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?)`)
        .run(cardId, n, q.path, q.to, q.from < q.to ? q.from : null, q.code, q.text, snapshot ? JSON.stringify(snapshot) : null, now, Number(project)).lastInsertRowid,
    );
    await this.prune(cardId, null);
    return this.thread(cardId, id);
  }

  sinceRev(cardId: string, n: number, project = false): string {
    const r = this.db.prepare('SELECT rev FROM review_rounds WHERE card_id = ? AND n = ? AND project_checkout = ?').get(cardId, n, Number(project)) as { rev: string | null } | undefined;
    if (!r) throw notFound(`no review round ${n}`);
    if (!r.rev) throw badRequest(`review round ${n} has no snapshot of the working folder`);
    return r.rev;
  }

  private threadRow(cardId: string, id: number): ThreadRow {
    const r = this.db.prepare('SELECT * FROM review_threads WHERE card_id = ? AND id = ?').get(cardId, id) as ThreadRow | undefined;
    if (!r) throw notFound('review thread not found');
    return r;
  }

  roundOf(t: { round_id: number | null }): number | null {
    return t.round_id == null ? null : ((this.db.prepare('SELECT n FROM review_rounds WHERE id = ?').get(t.round_id) as { n: number } | undefined)?.n ?? null);
  }

  latestRound(cardId: string): number | null {
    return (this.db.prepare('SELECT MAX(n) AS n FROM review_rounds WHERE card_id = ?').get(cardId) as { n: number | null }).n;
  }

  private replies(ids: number[]): Map<number, ReviewReply[]> {
    const map = new Map<number, ReviewReply[]>();
    if (!ids.length) return map;
    const rows = this.db.prepare(`SELECT * FROM review_replies WHERE thread_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids) as ReplyRow[];
    for (const r of rows) {
      const list = map.get(r.thread_id) ?? [];
      list.push({ id: r.id, author: r.author, text: r.text, createdAt: r.created_at });
      map.set(r.thread_id, list);
    }
    return map;
  }

  private toThread(r: ThreadRow, round: number | null, replies: ReviewReply[], cur: FileLines): ReviewThread {
    const snapshot = parseJson<Snapshot | null>(r.snapshot, null);
    const m = markOf({ line: r.line, side: r.side, snapshot }, cur);
    const question = r.kind === 'question';
    const mark = question ? null : m.mark;
    const at = !question ? m.at : m.mark === 'untouched' ? m.at : r.line != null ? { from: r.from_line ?? r.line, line: r.line } : null;
    return {
      id: r.id,
      kind: r.kind,
      round,
      n: r.n,
      ref: r.kind === 'question' ? `q${r.n}` : String(r.n),
      path: r.path,
      line: r.line,
      ...(r.from_line != null ? { from: r.from_line } : {}),
      side: r.side,
      ...(r.code ? { code: r.code } : {}),
      ...(r.suggestion != null ? { suggestion: r.suggestion } : {}),
      text: r.text,
      mark,
      at,
      closed: r.closed_at != null,
      replies,
      createdAt: r.created_at,
    };
  }

  thread(cardId: string, id: number): ReviewThread {
    const r = this.threadRow(cardId, id);
    return this.toThread(r, this.roundOf(r), this.replies([id]).get(id) ?? [], undefined);
  }

  async state(cardId: string, read: ((path: string) => Promise<FileLines>) | null, project = false): Promise<ReviewState> {
    const rounds = this.db.prepare('SELECT * FROM review_rounds WHERE card_id = ? AND project_checkout = ? ORDER BY n DESC').all(cardId, Number(project)) as RoundRow[];
    const threads = this.db.prepare('SELECT * FROM review_threads WHERE card_id = ? AND project_checkout = ? ORDER BY round_id, n').all(cardId, Number(project)) as ThreadRow[];
    const replies = this.replies(threads.map((t) => t.id));
    const files = new Map<string, Promise<FileLines>>();
    const fileOf = (path: string): Promise<FileLines> => {
      if (!read) return Promise.resolve(undefined);
      let f = files.get(path);
      if (!f) files.set(path, (f = read(path).catch(() => undefined)));
      return f;
    };
    const roundN = new Map(rounds.map((r) => [r.id, r.n]));
    const built = await Promise.all(threads.map(async (t) => this.toThread(t, t.round_id == null ? null : (roundN.get(t.round_id) ?? null), replies.get(t.id) ?? [], await fileOf(t.path))));
    const byRound = new Map<number, ReviewThread[]>();
    for (const t of built) {
      if (t.kind !== 'comment' || t.round == null) continue;
      const list = byRound.get(t.round) ?? [];
      list.push(t);
      byRound.set(t.round, list);
    }
    const out: ReviewRound[] = rounds.map((r) => ({ n: r.n, note: r.note, createdAt: r.created_at, since: r.rev != null, threads: byRound.get(r.n) ?? [] }));
    return { rounds: out, questions: built.filter((t) => t.kind === 'question').sort((a, b) => b.n - a.n) };
  }

  find(cardIds: string[], ref: string, round: number | null): ThreadRow {
    const q = /^[qв](\d+)$/i.exec(ref.trim()); // i18n-ok
    const c = /^(\d+)$/.exec(ref.trim());
    if (!q && !c) throw badRequest('number must be like 3 (a comment of the round) or q2 (a question to a hunk)');
    for (const cardId of cardIds) {
      if (q) {
        const r = this.db.prepare(`SELECT * FROM review_threads WHERE card_id = ? AND kind = 'question' AND n = ?`).get(cardId, Number(q[1])) as ThreadRow | undefined;
        if (r) return r;
        continue;
      }
      const n = round ?? this.latestRound(cardId);
      if (n == null) continue;
      const r = this.db
        .prepare(`SELECT t.* FROM review_threads t JOIN review_rounds r ON r.id = t.round_id WHERE t.card_id = ? AND t.kind = 'comment' AND r.n = ? AND t.n = ?`)
        .get(cardId, n, Number(c![1])) as ThreadRow | undefined;
      if (r) return r;
      if (round == null && this.latestRound(cardId) != null) throw notFound(`round ${n} has no comment ${c![1]}`);
    }
    throw notFound(q ? `no question ${ref}` : round != null ? `no comment ${ref} in round ${round}` : 'no review rounds for this session');
  }

  addReply(cardId: string, threadId: number, author: 'agent' | 'user', text: string, now = Date.now()): ReviewThread {
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO review_replies (thread_id, author, text, created_at) VALUES (?, ?, ?, ?)').run(threadId, author, text, now);
      if (author === 'agent') this.db.prepare('UPDATE review_threads SET closed_at = NULL WHERE id = ?').run(threadId);
    })();
    return this.thread(cardId, threadId);
  }

  rawThread(cardId: string, id: number): ThreadRow & { round: number | null } {
    const r = this.threadRow(cardId, id);
    return { ...r, round: this.roundOf(r) };
  }

  close(cardId: string, id: number, closed: boolean, now = Date.now()): ReviewThread {
    this.threadRow(cardId, id);
    this.db.prepare('UPDATE review_threads SET closed_at = ? WHERE id = ?').run(closed ? now : null, id);
    return this.thread(cardId, id);
  }

  closeRound(cardId: string, n: number, now = Date.now()): void {
    this.db.prepare(`UPDATE review_threads SET closed_at = ? WHERE card_id = ? AND closed_at IS NULL AND round_id = (SELECT id FROM review_rounds WHERE card_id = ? AND n = ?)`).run(now, cardId, cardId, n);
  }

  async dropRefs(cardId: string, top: string | null): Promise<void> {
    if (!top) return;
    const rows = this.db.prepare('SELECT n FROM review_rounds WHERE card_id = ? AND rev IS NOT NULL').all(cardId) as { n: number }[];
    for (const r of rows) await this.git(['update-ref', '-d', refName(cardId, r.n)], top).catch(() => undefined);
  }

  removeCard(cardId: string): void {
    this.db.prepare('DELETE FROM review_threads WHERE card_id = ?').run(cardId);
    this.db.prepare('DELETE FROM review_rounds WHERE card_id = ?').run(cardId);
  }
}

export const QUESTION_CODE_LINES = 80;
export const QUESTION_TEXT_MAX = 2000;
const QUESTION_LINE_MAX = 300;
/** Text of a question to a hunk sent without text, in the current language. */
export const questionDefault = (): string => t('Зачем это изменение?');

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function whereOf(th: { path: string; line: number | null; from_line?: number | null; side: 'old' | 'new' }): string {
  if (th.line == null) return `\`${th.path}\``;
  const from = th.from_line ?? null;
  if (th.side === 'old') return `\`${th.path}\`, ${from != null ? t('удаленные строки {from}–{to}', { from, to: th.line }) : t('удаленная строка {line}', { line: th.line })}`;
  return `\`${th.path}:${from != null ? `${from}-${th.line}` : th.line}\``;
}

export function replyText(body: unknown, name = 'text'): string {
  const raw = isObject(body) ? body[name] : undefined;
  if (raw != null && typeof raw !== 'string') throw badRequest(`${name} must be a string`);
  const text = (raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw badRequest(`${name} is required`);
  if (text.length > REVIEW_REPLY_MAX) throw badRequest(`${name} is longer than ${REVIEW_REPLY_MAX}`);
  return text;
}

export function replyCommand(ref: string, round: number | null, latest: number | null): string {
  return `agc review reply ${ref}${round != null && round !== latest ? ` --round ${round}` : ''} "${t('<текст>')}"`;
}

export function userReplyPrompt(th: { kind: 'comment' | 'question'; n: number; path: string; line: number | null; from_line: number | null; side: 'old' | 'new' }, round: number | null, latest: number | null, text: string): string {
  const ref = th.kind === 'question' ? `q${th.n}` : String(th.n);
  const where = whereOf(th);
  const head =
    th.kind === 'question'
      ? t('Ответ по вопросу {ref} ({where}): {text}', { ref, where, text })
      : round != null && round !== latest
        ? t('Ответ на замечание {n} из раунда {round} ({where}): {text}', { n: th.n, round, where, text })
        : t('Ответ на замечание {n} ({where}): {text}', { n: th.n, where, text });
  return `${head}\n\n${t('Ответить в тред: `{command}`', { command: replyCommand(ref, round, latest) })}`;
}

export function parseQuestion(body: unknown): QuestionInput {
  if (!isObject(body)) throw badRequest('body must be an object');
  const path = typeof body.path === 'string' ? body.path.trim() : '';
  if (!path || path.length > 500 || /[\n\r`]/.test(path)) throw badRequest('bad path');
  const int = (v: unknown, name: string) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw badRequest(`${name} must be a whole number`);
    return v;
  };
  const from = Math.max(1, int(body.from, 'from'));
  const to = Math.max(from, int(body.to, 'to'));
  if (typeof body.code !== 'string') throw badRequest('code must be a string');
  const rows = body.code.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  const code = [...rows.slice(0, QUESTION_CODE_LINES).map((l) => l.slice(0, QUESTION_LINE_MAX)), ...(rows.length > QUESTION_CODE_LINES ? [t('… еще {n} строк', { n: rows.length - QUESTION_CODE_LINES })] : [])].join('\n');
  const raw = body.text == null ? questionDefault() : body.text;
  if (typeof raw !== 'string') throw badRequest('text must be a string');
  const text = raw.replace(/\r\n?/g, '\n').trim() || questionDefault();
  if (text.length > QUESTION_TEXT_MAX) throw badRequest(`text is longer than ${QUESTION_TEXT_MAX}`);
  return { path, from, to, code, text };
}

export function questionPrompt(ref: string, q: QuestionInput, fence: string): string {
  const where = q.from < q.to ? `\`${q.path}:${q.from}-${q.to}\`` : `\`${q.path}:${q.from}\``;
  return [t('Вопрос {ref} к куску {where}:', { ref, where }), `${fence}diff\n${q.code}\n${fence}`, q.text, t('Ответь командой `agc review reply {ref} "<ответ>"`. Ответ появится в диффе под куском.', { ref })].join('\n\n');
}

export function newLinesOf(code: string): string[] {
  return code.split('\n').filter((l) => !l.startsWith('-')).map((l) => (l.startsWith('+') || l.startsWith(' ') ? l.slice(1) : l));
}
