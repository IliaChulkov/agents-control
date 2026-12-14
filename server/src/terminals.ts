import { homedir } from 'node:os';
import { basename } from 'node:path';
import type { Card, CardTerminal } from '../../shared/types.js';
import type { AgtermSnapshot, Agterm } from './agterm.js';
import type { DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { isDir } from './launch.js';
import type { Sessions } from './sessions.js';

export const TERMINAL_INPUT_MAX = 4000;
const FRESH_MS = 10_000;
const SETTLE_MS = 3000;

interface TerminalRow {
  card_id: string;
  agterm_session_id: string;
  cwd: string;
  agent_tab: string | null;
  created_at: number;
}

export class Terminals {
  private readonly closing = new Set<string>();
  private readonly opening = new Map<string, Promise<CardTerminal>>();
  private readonly settling = new Set<string>();

  constructor(
    private readonly db: DB,
    private readonly sessions: Sessions,
    private readonly agterm: Agterm,
    private readonly opts: { settleMs?: number; log?: (msg: string) => void } = {},
  ) {}

  onCard(card: Card): void {
    if (card.activity === 'ended') this.scheduleSettle(card.id);
  }

  onRemoved(id: string): void {
    this.scheduleSettle(id);
  }

  private scheduleSettle(cardId: string): void {
    if (this.settling.has(cardId) || !this.row(cardId)) return;
    this.settling.add(cardId);
    const timer = setTimeout(() => {
      this.settling.delete(cardId);
      void this.settle(cardId);
    }, this.opts.settleMs ?? SETTLE_MS);
    timer.unref?.();
  }

  private successor(t: TerminalRow): string | null {
    if (!t.agent_tab || !this.agterm.hasTab(t.agent_tab)) return null;
    const next = this.db
      .prepare(`SELECT id FROM sessions WHERE agterm_session_id = ? AND status != 'ended' AND parent_session_id IS NULL AND id != ? ORDER BY last_event_at DESC LIMIT 1`)
      .get(t.agent_tab, t.card_id) as { id: string } | undefined;
    return next && !this.row(next.id) ? next.id : null;
  }

  async settle(cardId: string): Promise<void> {
    const t = this.row(cardId);
    if (!t) return;
    const card = this.sessions.row(cardId);
    if (card && card.status !== 'ended') return;
    const next = this.successor(t);
    if (!next) return this.closeQuietly(cardId);
    this.db.prepare('UPDATE terminals SET card_id = ? WHERE card_id = ?').run(next, cardId);
    if (card) this.sessions.broadcast(cardId);
    this.sessions.broadcast(next);
  }

  private row(cardId: string): TerminalRow | null {
    return (this.db.prepare('SELECT * FROM terminals WHERE card_id = ?').get(cardId) as TerminalRow | undefined) ?? null;
  }

  private card(cardId: string) {
    const row = this.sessions.row(cardId);
    if (!row) throw notFound('card not found');
    return row;
  }

  private fresh(t: TerminalRow, now = Date.now()): boolean {
    return now - t.created_at < FRESH_MS;
  }

  private alive(t: TerminalRow): boolean {
    return this.agterm.running && (this.agterm.hasTab(t.agterm_session_id) || this.fresh(t));
  }

  private live(cardId: string): TerminalRow {
    const t = this.row(cardId);
    if (!t || !this.alive(t)) throw conflict('terminal is not open');
    return t;
  }

  forCard(cardId: string): CardTerminal | null {
    const t = this.row(cardId);
    if (!t) return null;
    return { cwd: t.cwd, createdAt: t.created_at, alive: this.alive(t) };
  }

  open(cardId: string): Promise<CardTerminal> {
    const inflight = this.opening.get(cardId);
    if (inflight) return inflight;
    const p = this.create(cardId).finally(() => this.opening.delete(cardId));
    this.opening.set(cardId, p);
    return p;
  }

  private async create(cardId: string): Promise<CardTerminal> {
    const card = this.card(cardId);
    if (card.status === 'ended') throw conflict('session is ended');
    const existing = this.row(cardId);
    if (existing && this.alive(existing)) return this.forCard(cardId) as CardTerminal;
    if (!this.agterm.running || !this.agterm.createSession) throw conflict('agterm is not running');
    const cwd = [card.cwd, homedir()].find((d) => !!d && isDir(d)) as string;
    const after = card.agterm_session_id && this.agterm.hasTab(card.agterm_session_id) ? card.agterm_session_id : null;
    const id = await this.agterm.createSession({ cwd, name: `term ${basename(cwd)}`.slice(0, 40), after });
    const now = this.sessions.row(cardId);
    if (!now || now.status === 'ended') {
      await this.agterm.closeSession?.(id).catch(() => undefined);
      throw conflict('session ended while the terminal was opening');
    }
    this.db
      .prepare(
        'INSERT INTO terminals (card_id, agterm_session_id, cwd, agent_tab, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(card_id) DO UPDATE SET agterm_session_id = excluded.agterm_session_id, cwd = excluded.cwd, agent_tab = excluded.agent_tab, created_at = excluded.created_at',
      )
      .run(cardId, id, cwd, now.agterm_session_id, Date.now());
    await this.agterm.refresh?.().catch(() => undefined);
    this.sessions.broadcast(cardId);
    return this.forCard(cardId) as CardTerminal;
  }

  async close(cardId: string): Promise<void> {
    const t = this.row(cardId);
    if (!t) return;
    if (this.agterm.running) {
      if (!this.agterm.closeSession) throw conflict('agterm cannot close sessions');
      try {
        await this.agterm.closeSession(t.agterm_session_id);
      } catch (err) {
        if (this.agterm.hasTab(t.agterm_session_id)) throw err;
      }
    }
    this.db.prepare('DELETE FROM terminals WHERE card_id = ?').run(cardId);
    if (this.sessions.row(cardId)) this.sessions.broadcast(cardId);
  }

  async closeQuietly(cardId: string): Promise<void> {
    if (this.closing.has(cardId) || !this.row(cardId)) return;
    this.closing.add(cardId);
    try {
      await this.close(cardId);
    } catch (err) {
      this.opts.log?.(`[terminal] close failed: ${(err as Error).message}`);
    } finally {
      this.closing.delete(cardId);
    }
  }

  async screen(cardId: string): Promise<{ text: string }> {
    const t = this.live(cardId);
    if (!this.agterm.screen) throw conflict('agterm cannot read the screen');
    const lines = (await this.agterm.screen(t.agterm_session_id, null)).split('\n').map((l) => l.trimEnd());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return { text: lines.join('\n') };
  }

  async run(cardId: string, body: unknown): Promise<void> {
    const text = body != null && typeof body === 'object' && typeof (body as { text?: unknown }).text === 'string' ? (body as { text: string }).text : null;
    if (text == null || !text.trim()) throw badRequest('text is required');
    if (text.length > TERMINAL_INPUT_MAX) throw badRequest(`text is longer than ${TERMINAL_INPUT_MAX}`);
    const t = this.live(cardId);
    await this.agterm.send(t.agterm_session_id, null, text);
  }

  async interrupt(cardId: string): Promise<void> {
    const t = this.live(cardId);
    if (!this.agterm.keys) throw conflict('agterm cannot send keys');
    await this.agterm.keys(t.agterm_session_id, null, ['\x03']);
  }

  async focus(cardId: string): Promise<void> {
    const t = this.live(cardId);
    if (!this.agterm.focusSession) throw conflict('agterm cannot focus sessions');
    await this.agterm.focusSession(t.agterm_session_id, null);
  }

  sync(snapshot: AgtermSnapshot): void {
    const rows = this.db.prepare('SELECT * FROM terminals').all() as TerminalRow[];
    for (const t of rows) {
      if (snapshot.tabs.has(t.agterm_session_id) || this.fresh(t)) continue;
      this.db.prepare('DELETE FROM terminals WHERE card_id = ?').run(t.card_id);
      if (this.sessions.row(t.card_id)) this.sessions.broadcast(t.card_id);
    }
  }
}
