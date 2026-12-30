import type { QueuedMessage, SentMessage } from '../../shared/types.js';
import { t } from '../../shared/i18n.js';
import type { DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { pipelineView } from './pipeline.js';
import { DeferInput, type SessionRow, type Sessions } from './sessions.js';
import type { Uploads } from './uploads.js';

export const MESSAGE_MAX = 8000;

type Entry = Omit<QueuedMessage, 'images'> & {
  images: string;
  position: number;
  after_stop: number;
  after_prompt: number | null;
  tab: string;
  thread: string | null;
};

const invalidControl = /[\x00-\x08\x0b-\x1f\x7f]/;
const localCommand = (text: string) => /^\/(?:help|rename|compact|clear|status|model|permissions|config|context|cost|usage|mcp|exit|quit)(?:\s|$)/i.test(text);
const checking = (row: SessionRow) => pipelineView(row)?.status === 'running';
const unavailable = () => conflict(t('Проверь сессию и повтори отправку вручную.'));
const changed = () => conflict(t('Очередь изменилась. Проверь сообщения.'));

export class MessageQueue {
  private readonly sending = new Set<string>();
  private readonly entries;

  constructor(
    private readonly db: DB,
    private readonly sessions: Sessions,
    private readonly uploads: Uploads | null,
    private readonly blocked: (row: SessionRow) => boolean,
  ) {
    this.entries = db.prepare<[string], Entry>('SELECT * FROM message_queue WHERE session_id = ? ORDER BY position');
    db.prepare("UPDATE message_queue SET state = 'failed', error = ? WHERE state = 'sending'")
      .run(t('Контроллер перезапустился во время отправки. Проверь чат перед повтором.'));
  }

  list(id: string): QueuedMessage[] {
    return this.entries.all(id).map(({ id, text, images, state, error }) => ({ id, text, images: JSON.parse(images), state, error }));
  }

  private recent(row: SessionRow): boolean {
    const messages = this.db.prepare('SELECT text FROM messages WHERE session_id = ? AND delivered = 1 AND created_at > ?')
      .pluck().all(row.id, Math.max(row.last_stop_at ?? 0, Date.now() - 10_000)) as string[];
    return messages.some((text) => !localCommand(text));
  }

  private advance(row: SessionRow, text: string) {
    if (localCommand(text)) return;
    const prompt = row.kind === 'claude' && row.status === 'idle' ? row.last_prompt_at ?? 0 : null;
    this.db.prepare('UPDATE message_queue SET after_stop = max(after_stop, ?), after_prompt = ? WHERE session_id = ?')
      .run(row.last_stop_at ?? 0, prompt, row.id);
  }

  private enqueue(row: SessionRow, text: string, images: string[]) {
    if (invalidControl.test(text)) throw badRequest('invalid control character');
    const entries = this.entries.all(row.id);
    this.db.prepare(`INSERT INTO message_queue (session_id, position, text, images, after_stop, after_prompt, tab, thread, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, (entries.at(-1)?.position ?? 0) + 1, text, JSON.stringify(images),
      entries[0]?.after_stop ?? row.last_stop_at ?? 0, entries[0]?.after_prompt ?? null, row.agterm_session_id, row.transcript_path, Date.now());
    this.sessions.broadcast(row.id);
    return { queued: true as const, queue: this.list(row.id) };
  }

  async compose(row: SessionRow, text: string, images: string[], now: boolean, send: (beforePaste?: () => void) => Promise<SentMessage>) {
    const id = row.id;
    const inFlight = this.sending.has(id);
    if (!now && row.status === 'waiting') throw changed();
    const auto = !now;
    if (auto && (row.status === 'active' || checking(row) || this.entries.get(id) || inFlight || this.recent(row))) {
      return this.enqueue(row, text, images);
    }
    if (inFlight) throw changed();
    this.sending.add(id);
    const fresh = () => {
      const current = this.sessions.row(id);
      if (!current || !this.sessions.canMessage(current) || current.agterm_session_id !== row.agterm_session_id ||
        current.agterm_pane !== row.agterm_pane || current.agent !== row.agent || (row.transcript_path && current.transcript_path !== row.transcript_path)) throw unavailable();
      return current;
    };
    try {
      const result = await send(auto ? () => {
        const current = fresh();
        if (current.status === 'waiting') throw unavailable();
        if (current.status === 'active' || checking(current)) throw new DeferInput();
      } : undefined);
      if (result.delivered) this.advance(row, text);
      return result;
    } catch (error) {
      if (error instanceof DeferInput) return this.enqueue(fresh(), text, images);
      throw error;
    } finally {
      this.sending.delete(id);
    }
  }

  async update(id: string, itemId: number, body: Record<string, unknown>) {
    const entries = this.entries.all(id);
    const index = entries.findIndex((item) => item.id === itemId);
    const item = entries[index];
    if (!item) throw notFound('queue item not found');
    if (item.state === 'sending') throw changed();
    const action = body.action;
    if (action === 'remove') {
      this.db.prepare('DELETE FROM message_queue WHERE id = ?').run(itemId);
    } else if (action === 'up' || action === 'down') {
      const other = entries[index + (action === 'up' ? -1 : 1)];
      if (!other || other.state === 'sending') throw changed();
      this.db.prepare('UPDATE message_queue SET position = CASE id WHEN ? THEN ? ELSE ? END WHERE id IN (?, ?)')
        .run(itemId, other.position, item.position, itemId, other.id);
    } else if (action === 'pause') {
      this.db.prepare("UPDATE message_queue SET state = 'paused' WHERE id = ?").run(itemId);
    } else if (action === 'save') {
      if (item.state !== 'paused' || body.original !== item.text) throw changed();
      const text = typeof body.text === 'string' ? body.text.trim() : null;
      if (text == null || (!text && !JSON.parse(item.images).length) || text.length > MESSAGE_MAX || invalidControl.test(text)) throw badRequest('invalid message');
      this.db.prepare('UPDATE message_queue SET text = ?, state = ? WHERE id = ?').run(text, item.error ? 'failed' : 'waiting', itemId);
    } else if (action === 'send') {
      const row = this.sessions.row(id);
      if (!row || !this.sessions.canMessage(row) || row.status === 'waiting' || this.blocked(row)) throw unavailable();
      if (this.sending.has(id) || item.state === 'paused') throw changed();
      await this.dispatch(row, item, true);
      return;
    } else throw badRequest('invalid queue action');
    this.sessions.broadcast(id);
  }

  private ready(row: SessionRow, item: Entry): boolean {
    const stop = row.last_stop_at;
    if (row.status !== 'idle' || !stop || stop <= item.after_stop || this.blocked(row) || !this.sessions.canMessage(row)) return false;
    if (row.agent === 'claude' && row.kind === 'agterm') return row.agterm_status === 'completed';
    if (item.after_prompt != null && (row.last_prompt_at ?? 0) <= item.after_prompt) return false;
    return stop === row.last_message_at && (row.last_prompt_at ?? 0) <= stop && !!row.last_message?.trim() && !checking(row);
  }

  async tick() {
    const ids = this.db.prepare('SELECT DISTINCT session_id FROM message_queue').pluck().all() as string[];
    await Promise.all(ids.map(async (id) => {
      if (this.sending.has(id)) return;
      const item = this.entries.get(id);
      if (!item || item.state !== 'waiting') return;
      const row = this.sessions.row(id);
      if (!row || !this.ready(row, item) || this.recent(row)) return;
      await this.sessions.refreshAgent();
      const fresh = this.sessions.row(id);
      if (!fresh || this.sending.has(id) || !this.ready(fresh, item) || this.recent(fresh)) return;
      const head = this.entries.get(id);
      if (!head || head.id !== item.id || head.state !== 'waiting' || !this.ready(fresh, head)) return;
      if (fresh.agent === 'codex' && (!head.thread || !this.sessions.handoffPane(fresh, true))) return;
      await this.dispatch(fresh, head, false);
    }));
  }

  private async dispatch(row: SessionRow, item: Entry, manual: boolean) {
    const id = row.id;
    const claimed = this.db.prepare("UPDATE message_queue SET state = 'sending' WHERE id = ? AND state = ?").run(item.id, item.state);
    if (!claimed.changes) return;
    this.sending.add(id);
    try {
      this.sessions.broadcast(id);
      const pane = this.sessions.handoffPane(row, true);
      if (!pane || (!manual && row.agterm_session_id !== item.tab)) throw unavailable();
      if (row.agent === 'codex' && (!row.transcript_path || (item.thread !== row.transcript_path && (!manual || item.thread)))) throw unavailable();
      const check = (compactAt?: number) => {
        const current = this.sessions.row(id);
        if (compactAt != null && current?.compacting_at === compactAt) current.compacting_at = null;
        const live = current && this.sessions.handoffPane(current, true);
        if (!current || !live || live.blocked || live.pane !== pane.pane || live.paneId !== pane.paneId ||
          current.agent !== row.agent || current.agterm_session_id !== row.agterm_session_id || current.transcript_path !== row.transcript_path ||
          current.status === 'waiting' || this.blocked(current) || this.sessions.duplicateOf(current.agterm_session_id, live.pane) ||
          (!manual && (!this.ready(current, item) || current.last_stop_at !== row.last_stop_at))) throw unavailable();
      };
      check();
      const images = this.uploads?.resolve(JSON.parse(item.images)) ?? [];
      const sent = await this.sessions.deliver({ ...row, agterm_pane: pane.pane, agterm_pane_id: pane.paneId }, item.text, Date.now(), images, null, null, check);
      if (!sent.delivered) throw new Error(sent.error || unavailable().message);
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM message_queue WHERE id = ?').run(item.id);
        this.advance(row, item.text);
      })();
    } catch (e) {
      this.db.prepare("UPDATE message_queue SET state = 'failed', error = ? WHERE id = ?").run((e as Error).message, item.id);
    } finally {
      this.sending.delete(id);
      this.sessions.broadcast(id);
    }
  }
}
