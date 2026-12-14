import type { RemoteControlResult, TerminalDialog } from '../../shared/types.js';
import type { Agterm } from './agterm.js';
import type { DB } from './db.js';
import { badRequest, conflict } from './errors.js';
import type { SessionRow, Sessions } from './sessions.js';

const FOOTER = /Enter to confirm|Esc to cancel|Enter to select/i;
const RULE = /^[\s─━═-]{8,}$/;
const DASHED = /^[\s╌┄]{8,}$/;
const NUMBERED = /^\s*(?:❯\s*)?(\d+)\.\s+(.*)$/;
const TEXT_LINES = 25;
const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ESC = '\x1b';
const REMOTE_URL = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9]+/g;
const REMOTE_ECHO = /^❯\s*\/remote-control$/;
const REMOTE_STEP_MS = 300;
export const DIALOG_POLL_MS = 2000;
export const REMOTE_WAIT_MS = 6000;

function dedent(lines: string[]): string[] {
  const indent = Math.min(...lines.filter((l) => l.trim() && !DASHED.test(l)).map((l) => l.length - l.trimStart().length));
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
}

function trimBlank(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
}

export function parseDialog(screen: string): TerminalDialog | null {
  const lines = screen.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const tail = lines.slice(-80);
  let footer = -1;
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 4); i--) {
    if (FOOTER.test(tail[i])) {
      footer = i;
      break;
    }
  }
  if (footer < 0) return null;
  let end = footer - 1;
  while (end >= 0 && !tail[end].trim()) end--;
  let start = end;
  while (start > 0 && tail[start - 1].trim() && !RULE.test(tail[start - 1])) start--;
  const block = tail.slice(start, end + 1);
  if (!block.some((l) => l.trimStart().startsWith('❯'))) return null;

  let options: string[] = [];
  let selected = -1;
  let body: string[] = [];
  const marked = (l: string) => l.trimStart().startsWith('❯');
  let numbered = -1;
  block.forEach((l, i) => {
    if (NUMBERED.exec(l)?.[1] === '1') numbered = i;
  });
  if (numbered >= 0) {
    body = block.slice(0, numbered);
    const list = block.slice(numbered);
    if (list.filter(marked).length !== 1) return null;
    const width = Math.max(...tail.map((l) => l.length));
    let prev = '';
    for (const l of list) {
      const m = NUMBERED.exec(l);
      if (m && Number(m[1]) === options.length + 1) {
        if (marked(l)) selected = options.length;
        options.push(m[2].trim());
      } else if (m || marked(l)) {
        return null;
      } else {
        options[options.length - 1] += `${prev.length >= width - 1 && /\/\S*$/.test(prev) ? '' : ' '}${l.trim()}`;
      }
      prev = l;
    }
  } else {
    if (block.filter(marked).length !== 1) return null;
    options = block.map((l) => l.trim().replace(/^❯\s*/, ''));
    selected = block.findIndex(marked);
  }
  if (options.length < 2 || selected < 0) return null;

  let top = start - 1;
  const above: string[] = [];
  while (top >= 0 && !RULE.test(tail[top]) && above.length < TEXT_LINES) above.unshift(tail[top--]);
  const text = trimBlank(dedent(trimBlank([...above, ...body])))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return { text, options, selected, numbered: numbered >= 0 };
}

const BOX = /^─{3,}(?:.*─)?$/;
const PROMPT = /^❯[\s\u00a0]+(\S.*)$/;

export function parseSuggestion(screen: string): { text: string; column: number } | null {
  const lines = screen.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const tail = lines.slice(-30);
  let bottom = -1;
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 8); i--) {
    if (BOX.test(tail[i]) && tail[i].length >= 20) {
      bottom = i;
      break;
    }
  }
  if (bottom < 1) return null;
  let top = bottom - 1;
  while (top >= 0 && !(BOX.test(tail[top]) && tail[top].length >= 20)) top--;
  if (top < 0 || bottom - top < 2) return null;
  const box = tail.slice(top + 1, bottom);
  const m = PROMPT.exec(box[0]);
  if (!m) return null;
  const width = Math.max(...tail.map((l) => l.length));
  let text = m[1];
  let prev = box[0];
  for (const l of box.slice(1)) {
    if (!l.trim()) continue;
    text += `${prev.length >= width - 1 ? '' : ' '}${l.trim()}`;
    prev = l;
  }
  text = text.trim();
  if (!text || /^Try "/.test(text)) return null;
  return { text, column: box[0].length - box[0].slice(1).trimStart().length };
}

export function parseRemote(screen: string): { panel: boolean; active: boolean; url: string | null } {
  const lines = screen.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const url = (text: string) => text.match(REMOTE_URL)?.at(-1) ?? null;
  const tail = lines.slice(-20);
  if (tail.some((l) => l.includes('Disconnect this session')) && tail.some((l) => /Esc to close/.test(l))) return { panel: true, active: true, url: url(tail.join('\n')) };
  let echo = -1;
  lines.forEach((l, i) => {
    if (REMOTE_ECHO.test(l.trim())) echo = i;
  });
  const after = echo >= 0 ? lines.slice(echo + 1).join('\n') : '';
  const active = after.includes('/remote-control is active');
  return { panel: false, active, url: active ? url(after) : null };
}

export function dialogKeys(dialog: TerminalDialog, option: number): string[] {
  if (dialog.numbered) return [String(option + 1)];
  const moves = option - dialog.selected;
  return [...Array<string>(Math.abs(moves)).fill(moves > 0 ? DOWN : UP), '\r'];
}

export class Dialogs {
  private readonly open = new Map<string, TerminalDialog>();
  private readonly suggestions = new Map<string, string>();
  private readonly turns = new Map<string, { turn: number; text: string | null; strikes: number; locked: boolean }>();
  private timer: NodeJS.Timeout | null = null;
  private polling: Promise<void> | null = null;
  private readonly choosing = new Set<string>();
  remoteWaitMs = REMOTE_WAIT_MS;

  constructor(
    private readonly db: DB,
    private readonly sessions: Sessions,
    private readonly agterm: Agterm,
  ) {}

  get(id: string): TerminalDialog | null {
    return this.open.get(id) ?? null;
  }

  suggestion(id: string): string | null {
    return this.suggestions.get(id) ?? null;
  }

  start(ms = DIALOG_POLL_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.poll(), ms);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private candidates(): SessionRow[] {
    return this.db
      .prepare(
        `SELECT * FROM sessions WHERE status != 'ended' AND agterm_session_id IS NOT NULL AND agent = 'claude'
         AND ((kind = 'agterm') OR (kind = 'claude' AND status = 'waiting' AND waiting_reason = 'permission'))`,
      )
      .all() as SessionRow[];
  }

  private idle(): SessionRow[] {
    return this.db
      .prepare(`SELECT * FROM sessions WHERE status = 'idle' AND agterm_session_id IS NOT NULL AND agent = 'claude' AND kind IN ('claude', 'agterm')`)
      .all() as SessionRow[];
  }

  poll(): Promise<void> {
    if (!this.polling) this.polling = this.run().finally(() => (this.polling = null));
    return this.polling;
  }

  private async run(): Promise<void> {
    if (!this.agterm.screen || !this.agterm.running) return;
    const dialogRows = new Map(this.candidates().map((r) => [r.id, r]));
    const idleRows = new Map(this.idle().map((r) => [r.id, r]));
    const seen = new Set<string>();
    const hinted = new Set<string>();
    for (const id of [...this.turns.keys()]) if (!idleRows.has(id)) this.turns.delete(id);
    for (const row of new Map([...dialogRows, ...idleRows]).values()) {
      if (this.choosing.has(row.id)) {
        seen.add(row.id);
        continue;
      }
      const screen = await this.sessions.screen(row);
      const dialog = screen == null ? null : parseDialog(screen);
      if (dialog) seen.add(row.id);
      this.apply(row, dialog);
      if (!dialog && screen != null && idleRows.has(row.id) && (await this.hinted(row, screen))) hinted.add(row.id);
    }
    for (const id of [...this.open.keys()]) {
      if (seen.has(id)) continue;
      const row = this.sessions.row(id);
      if (row) this.apply(row, null);
      else this.open.delete(id);
    }
    for (const id of [...this.suggestions.keys()]) if (!hinted.has(id)) this.suggest(id, null);
  }

  private async hinted(row: SessionRow, screen: string): Promise<boolean> {
    const turn = row.last_stop_at ?? 0;
    let state = this.turns.get(row.id);
    if (!state || state.turn !== turn) {
      state = { turn, text: null, strikes: 0, locked: false };
      this.turns.set(row.id, state);
    }
    if (state.locked) return false;
    const hint = parseSuggestion(screen);
    if (!hint) return false;
    const cursor = await this.sessions.cursor(row);
    if (cursor == null) return state.text === hint.text;
    if (cursor !== hint.column) {
      state.strikes += 1;
      if (state.strikes >= 2) state.locked = true;
      return !state.locked && state.text === hint.text;
    }
    state.strikes = 0;
    state.text = hint.text;
    this.suggest(row.id, hint.text);
    return true;
  }

  private suggest(id: string, text: string | null): void {
    if ((this.suggestions.get(id) ?? null) === text) return;
    if (text) this.suggestions.set(id, text);
    else this.suggestions.delete(id);
    if (this.sessions.row(id)) this.sessions.broadcast(id);
  }

  private apply(row: SessionRow, dialog: TerminalDialog | null): void {
    const prev = this.open.get(row.id) ?? null;
    const lost = row.kind === 'agterm' && dialog != null && row.status !== 'waiting';
    if (JSON.stringify(prev) === JSON.stringify(dialog) && !lost) return;
    if (dialog) this.open.set(row.id, dialog);
    else this.open.delete(row.id);
    if (row.kind === 'agterm') {
      if (dialog && (!prev || lost)) {
        this.sessions.update(row.id, {
          status: 'waiting',
          waiting_reason: 'permission',
          unread: Math.max(1, row.unread),
          last_message: dialog.text.split('\n').find((l) => l.trim())?.trim() ?? null,
          last_event_at: Date.now(),
        });
      }
    }
    if (!dialog && prev) {
      const fresh = this.sessions.row(row.id);
      if (fresh?.status === 'waiting' && fresh.waiting_reason === 'permission') this.sessions.update(row.id, { status: fresh.kind === 'claude' ? 'active' : 'idle', waiting_reason: null, last_event_at: Date.now() });
    }
    this.sessions.broadcast(row.id);
  }

  async remoteControl(row: SessionRow): Promise<RemoteControlResult> {
    if (this.choosing.has(row.id)) throw conflict('answer is already being sent');
    this.choosing.add(row.id);
    try {
      const before = await this.sessions.screen(row);
      const open = before == null ? null : parseRemote(before);
      if (open?.panel) return { ...(await this.close(row)), already: true, url: open.url };
      const sent = await this.sessions.deliver(row, '/remote-control');
      if (!sent.delivered) return { delivered: false, error: sent.error, already: false, url: null };
      const until = Date.now() + this.remoteWaitMs;
      while (Date.now() < until) {
        const screen = await this.sessions.screen(row);
        if (screen == null) break;
        const state = parseRemote(screen);
        if (state.panel) return { ...(await this.close(row)), already: true, url: state.url };
        if (state.active) return { delivered: true, error: null, already: false, url: state.url };
        await new Promise((r) => setTimeout(r, REMOTE_STEP_MS));
      }
      return { delivered: true, error: null, already: false, url: null };
    } finally {
      this.choosing.delete(row.id);
    }
  }

  private async close(row: SessionRow): Promise<{ delivered: boolean; error: string | null }> {
    let error: string | null = null;
    try {
      if (!this.agterm.keys) throw new Error('agterm cannot type keys');
      await this.agterm.keys(row.agterm_session_id as string, row.agterm_pane, [ESC]);
    } catch (err) {
      error = (err as Error).message || 'send failed';
    }
    if (!error && this.open.has(row.id)) this.apply(row, null);
    return { delivered: !error, error };
  }

  async choose(row: SessionRow, body: unknown): Promise<{ delivered: boolean; error: string | null }> {
    const b = body != null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    if (!b || !Number.isInteger(b.option) || typeof b.text !== 'string') throw badRequest('option and text are required');
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    if (!this.agterm.keys) throw conflict('agterm cannot type keys');
    if (this.choosing.has(row.id)) throw conflict('answer is already being sent');
    const screen = await this.sessions.screen(row);
    const dialog = screen == null ? null : parseDialog(screen);
    if (!dialog || dialog.text !== b.text) throw conflict('dialog is not open in the agterm tab');
    const option = b.option as number;
    if (option < 0 || option >= dialog.options.length) throw badRequest('option is out of range');
    this.choosing.add(row.id);
    let error: string | null = null;
    try {
      await this.agterm.keys(row.agterm_session_id as string, row.agterm_pane, dialogKeys(dialog, option));
    } catch (err) {
      error = (err as Error).message || 'send failed';
    } finally {
      this.choosing.delete(row.id);
    }
    if (!error) this.apply(row, null);
    return { delivered: !error, error };
  }
}
