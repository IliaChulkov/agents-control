import { randomBytes } from 'node:crypto';
import type { ChildAsk, MessageOrigin } from '../../shared/types.js';
import type { DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { callerInput, type SessionRow, type Sessions } from './sessions.js';
import { t } from '../../shared/i18n.js';

export const CHILD_ASK_TIMEOUT_MS = 15 * 60 * 1000;
export const CHILD_ASK_MAX = 4000;
export const CHILD_ASK_OPTIONS_MAX = 8;
const OPEN = `state IN ('asked', 'escalated')`;
// The child got a new prompt after asking: the answer came some other way (typed into its tab, sent by a script), so the question is stale.
const PROMPTED_AFTER = `EXISTS (SELECT 1 FROM sessions s WHERE s.id = q.child_session_id AND s.last_prompt_at > q.created_at)`;

interface AskRow {
  id: string;
  child_session_id: string;
  parent_session_id: string;
  card_id: string;
  task_ext_id: string | null;
  text: string;
  options: string | null;
  state: 'asked' | 'escalated' | 'answered' | 'cancelled';
  note: string | null;
  answer: string | null;
  answered_by: string | null;
  created_at: number;
  escalated_at: number | null;
  answered_at: number | null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export class ChildAsks {
  constructor(
    private readonly db: DB,
    private readonly sessions: Sessions,
    private readonly opts: { agcBin: string; timeoutMs?: number; log?: (line: string) => void },
  ) {}

  private toAsk(r: AskRow): ChildAsk {
    const task = r.task_ext_id;
    const title = task ? (this.db.prepare('SELECT title FROM tasks WHERE session_id = ? AND ext_id = ?').get(r.parent_session_id, task) as { title: string } | undefined)?.title ?? null : null;
    return {
      id: r.id,
      childId: r.child_session_id,
      taskExtId: task,
      taskTitle: title,
      text: r.text,
      options: r.options ? (JSON.parse(r.options) as string[]) : [],
      note: r.note,
      state: r.state,
      askedAt: r.created_at,
      escalatedAt: r.escalated_at,
    };
  }

  private row(id: string): AskRow {
    const r = this.db.prepare('SELECT * FROM child_questions WHERE id = ?').get(id) as AskRow | undefined;
    if (!r) throw notFound('question not found');
    return r;
  }

  escalatedFor(cardId: string): ChildAsk | null {
    const r = this.db.prepare(`SELECT q.* FROM child_questions q WHERE q.card_id = ? AND q.state = 'escalated' AND NOT ${PROMPTED_AFTER} ORDER BY q.created_at DESC LIMIT 1`).get(cardId) as AskRow | undefined;
    return r ? this.toAsk(r) : null;
  }

  private taskTitle(r: Pick<AskRow, 'task_ext_id' | 'parent_session_id'>): string | null {
    if (!r.task_ext_id) return null;
    const task = this.db.prepare('SELECT title FROM tasks WHERE session_id = ? AND ext_id = ?').get(r.parent_session_id, r.task_ext_id) as { title: string } | undefined;
    return task ? oneLine(task.title) || null : null;
  }

  private label(r: Pick<AskRow, 'task_ext_id' | 'parent_session_id'>): string {
    if (!r.task_ext_id) return t('подзадача');
    const title = this.taskTitle(r);
    return title ? t('подзадача {id} "{title}"', { id: r.task_ext_id, title }) : t('подзадача {id}', { id: r.task_ext_id });
  }

  async ask(body: unknown, now = Date.now()): Promise<ChildAsk> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const text = str(body.text);
    if (!text) throw badRequest('text is required');
    if (text.length > CHILD_ASK_MAX) throw badRequest(`text is longer than ${CHILD_ASK_MAX}`);
    const rawOptions = body.options ?? [];
    if (!Array.isArray(rawOptions) || rawOptions.some((o) => typeof o !== 'string')) throw badRequest('options must be a list of strings');
    const options = (rawOptions as string[]).map((o) => oneLine(o)).filter(Boolean);
    if (options.length > CHILD_ASK_OPTIONS_MAX) throw badRequest(`no more than ${CHILD_ASK_OPTIONS_MAX} options`);
    const child = this.sessions.resolveRow(callerInput(body));
    if (!child) throw notFound('no session for this caller');
    if (!child.parent_session_id) throw conflict('not a subtask: ask the user directly');
    const parent = this.sessions.row(child.parent_session_id);
    if (!parent) throw conflict('parent session is gone');
    const cardId = this.sessions.rootOf(child.id);
    let id = '';
    do id = randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
    while (id.length < 6 || this.db.prepare('SELECT 1 FROM child_questions WHERE id = ?').get(id));
    const hadEscalated = !!this.db.prepare(`SELECT 1 FROM child_questions WHERE child_session_id = ? AND state = 'escalated'`).get(child.id);
    this.db.transaction(() => {
      this.db.prepare(`UPDATE child_questions SET state = 'cancelled', answered_at = ? WHERE child_session_id = ? AND ${OPEN}`).run(now, child.id);
      this.db
        .prepare(`INSERT INTO child_questions (id, child_session_id, parent_session_id, card_id, task_ext_id, text, options, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'asked', ?)`)
        .run(id, child.id, parent.id, cardId, child.task_ext_id ?? null, text, options.length ? JSON.stringify(options) : null, now);
    })();
    if (hadEscalated) this.sessions.broadcast(cardId);
    const r = this.row(id);
    const sameTask = child.task_ext_id ? (this.db.prepare(`SELECT COUNT(*) AS n FROM child_questions WHERE parent_session_id = ? AND task_ext_id = ? AND ${OPEN}`).get(parent.id, child.task_ext_id) as { n: number }).n : 0;
    const task = child.task_ext_id && sameTask === 1 ? child.task_ext_id : id;
    const opts = options.length ? t(' Варианты: {list}.', { list: options.map((o, i) => `${i + 1}) ${o}`).join(' ') }) : '';
    const tab = child.agterm_tab_name ? oneLine(child.agterm_tab_name) : null;
    const who = tab ? t('{label}, вкладка "{tab}"', { label: this.label(r), tab }) : this.label(r);
    const msg = t(
      '[agents-control] {who} спрашивает: {text}{opts} Ответь сам, если знаешь из контекста задачи: {agc} child reply {task} "<ответ>". Решение за пользователем (вкус, риск, деньги, доступы) или не знаешь: {agc} child escalate {task}',
      { who, text: oneLine(text), opts, agc: this.opts.agcBin, task },
    );
    const origin: MessageOrigin = { kind: 'child', sessionId: child.id, task: child.task_ext_id ?? null, title: this.taskTitle(r), tab };
    if (parent.status === 'waiting') {
      this.escalateRow(r, t('родитель сам ждет ответа пользователя'), now);
      return this.toAsk(this.row(id));
    }
    const sent = this.sessions.canMessage(parent) ? await this.sessions.deliver(parent, msg, now, [], null, origin) : null;
    if (!sent?.delivered) {
      this.opts.log?.(`child question ${id}: parent not reachable${sent?.error ? `: ${sent.error}` : ''}, escalating`);
      this.escalateRow(r, t('родитель недоступен'), now);
    }
    return this.toAsk(this.row(id));
  }

  private openFor(parent: SessionRow, task: string): AskRow {
    const rows = this.db
      .prepare(`SELECT * FROM child_questions WHERE parent_session_id = ? AND (id = ? OR task_ext_id = ? OR child_session_id = ?) AND ${OPEN} ORDER BY created_at DESC`)
      .all(parent.id, task, task, task) as AskRow[];
    if (!rows.length) throw notFound(`no open question from ${task}`);
    if (rows.length > 1) throw conflict(`${task} has ${rows.length} open questions, pass the question id: ${rows.map((q) => q.id).join(', ')}`);
    return rows[0];
  }

  private callerRow(body: Record<string, unknown>): SessionRow {
    const row = this.sessions.resolveRow(callerInput(body));
    if (!row) throw notFound('no session for this caller');
    return row;
  }

  async reply(body: unknown, now = Date.now()): Promise<ChildAsk> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const task = str(body.task);
    const answer = str(body.answer);
    if (!task) throw badRequest('task is required');
    if (!answer) throw badRequest('answer is required');
    const r = this.openFor(this.callerRow(body), task);
    return this.deliverAnswer(r, answer, 'parent', now);
  }

  escalate(body: unknown, now = Date.now()): ChildAsk {
    if (!isObject(body)) throw badRequest('body must be an object');
    const task = str(body.task);
    if (!task) throw badRequest('task is required');
    const r = this.openFor(this.callerRow(body), task);
    if (r.state === 'escalated') return this.toAsk(r);
    this.escalateRow(r, str(body.note), now);
    return this.toAsk(this.row(r.id));
  }

  async answer(id: string, body: unknown, now = Date.now()): Promise<ChildAsk> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const r = this.row(id);
    if (r.state !== 'asked' && r.state !== 'escalated') throw conflict(`question is ${r.state}`);
    const options = r.options ? (JSON.parse(r.options) as string[]) : [];
    const pick = typeof body.pick === 'number' && Number.isInteger(body.pick) ? options[body.pick] : undefined;
    const answer = pick ?? str(body.answer);
    if (!answer) throw badRequest('answer is required');
    return this.deliverAnswer(r, answer, 'user', now);
  }

  private async deliverAnswer(r: AskRow, answer: string, by: 'parent' | 'user', now: number): Promise<ChildAsk> {
    const child = this.sessions.row(r.child_session_id);
    if (!child || !this.sessions.canMessage(child)) throw conflict('subtask session is not reachable in agterm');
    if (child.status === 'waiting') throw conflict('subtask is in a dialog right now, answer it in its tab first');
    const prev = this.claim(r.id, answer, by, now);
    const vars = { question: oneLine(r.text).slice(0, 200), answer };
    const text = by === 'parent' ? t('ответ родителя на твой вопрос "{question}": {answer}', vars) : t('ответ пользователя на твой вопрос "{question}": {answer}', vars);
    const parent = by === 'parent' ? this.sessions.row(r.parent_session_id) : null;
    const origin: MessageOrigin | null = parent
      ? { kind: 'parent', sessionId: parent.id, task: r.task_ext_id, title: parent.title ? oneLine(parent.title) || null : null, tab: parent.agterm_tab_name ? oneLine(parent.agterm_tab_name) : null }
      : null;
    const sent = await this.sessions.deliver(child, text, now, [], null, origin).catch((err: Error) => ({ delivered: false, error: err.message }));
    if (!sent.delivered) {
      this.db.prepare(`UPDATE child_questions SET state = ?, answer = NULL, answered_by = NULL, answered_at = NULL WHERE id = ? AND state = 'answered'`).run(prev, r.id);
      throw conflict(`answer was not delivered: ${sent.error ?? 'unknown error'}`);
    }
    if (prev === 'escalated') this.sessions.broadcast(r.card_id);
    return this.toAsk(this.row(r.id));
  }

  private claim(id: string, answer: string, by: 'parent' | 'user', now: number): AskRow['state'] {
    return this.db.transaction(() => {
      const cur = this.row(id);
      if (cur.state !== 'asked' && cur.state !== 'escalated') throw conflict(`question is ${cur.state}`);
      this.db.prepare(`UPDATE child_questions SET state = 'answered', answer = ?, answered_by = ?, answered_at = ? WHERE id = ?`).run(answer, by, now, id);
      return cur.state;
    })();
  }

  private escalateRow(r: AskRow, note: string | null, now: number): void {
    this.db.prepare(`UPDATE child_questions SET state = 'escalated', note = ?, escalated_at = ? WHERE id = ?`).run(note, now, r.id);
    this.sessions.broadcast(r.card_id);
  }

  tick(now = Date.now()): void {
    const closed = this.db
      .prepare(`SELECT q.id, q.card_id, q.state FROM child_questions q LEFT JOIN sessions s ON s.id = q.child_session_id WHERE q.${OPEN} AND (s.id IS NULL OR s.status = 'ended' OR ${PROMPTED_AFTER})`)
      .all() as { id: string; card_id: string; state: string }[];
    for (const q of closed) {
      this.db.prepare(`UPDATE child_questions SET state = 'cancelled', answered_at = ? WHERE id = ?`).run(now, q.id);
      if (q.state === 'escalated') this.sessions.broadcast(q.card_id);
    }
    const stale = this.db.prepare(`SELECT * FROM child_questions WHERE state = 'asked' AND created_at <= ?`).all(now - (this.opts.timeoutMs ?? CHILD_ASK_TIMEOUT_MS)) as AskRow[];
    for (const r of stale) this.escalateRow(r, t('родитель не ответил за 15 минут'), now);
  }

  childEnded(childId: string, now = Date.now()): void {
    const rows = this.db.prepare(`SELECT card_id, state FROM child_questions WHERE child_session_id = ? AND ${OPEN}`).all(childId) as { card_id: string; state: string }[];
    if (!rows.length) return;
    this.db.prepare(`UPDATE child_questions SET state = 'cancelled', answered_at = ? WHERE child_session_id = ? AND ${OPEN}`).run(now, childId);
    for (const r of rows) if (r.state === 'escalated') this.sessions.broadcast(r.card_id);
  }

  removeForCard(cardId: string): void {
    this.db.prepare('DELETE FROM child_questions WHERE card_id = ?').run(cardId);
  }
}
