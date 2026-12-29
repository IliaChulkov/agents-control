import { basename } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Cards, CardRow } from './cards.js';
import { LANGS, t } from '../../shared/i18n.js';
import { normalizePane, runAgterm, type AgtermSnapshot } from './agterm.js';
import { badRequest, conflict } from './errors.js';
import type { Sessions, SessionRow } from './sessions.js';
import type { DB } from './db.js';

const TYPE = 'agents-control.work.v1';
type Work = {
  type: typeof TYPE;
  id: string;
  agent: string;
  project: string;
  cwd: string;
  branch: string | null;
  status: string;
  task: string;
  file?: string;
};

function brief(text: string) {
  return text.replace(/https?:\/\/\S+|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)\S+|\b(?:\w+_)?(?:token|password|secret|api[_-]?key|bearer)["']?\s*[:= ]\s*\S+/gi, '[…]')
    .replace(/[\s\x00-\x1f]+/g, ' ').trim().slice(0, 160);
}

type Peer = { address?: string; pending?: number; row: SessionRow; work: Work };
type Notice = { id: string; body: string; from?: string };
type Delivery = { key: string; checkedAt: number; notices: Map<string, Notice> };
type MailCommand = (args: string[], body?: string) => Promise<{ messages?: Notice[]; remaining?: number; messageID?: string }>;

export function agtermMail(bin: string): MailCommand {
  return async (args, body) => {
    const result = await runAgterm(bin, ['msg', ...args, '--json'], body, 2500);
    if (result.code !== 0) throw new Error(t('Не удалось выполнить agterm msg {command}', { command: args[0] }));
    return JSON.parse(result.stdout).result;
  };
}

export class Mailbox {
  private snapshot?: AgtermSnapshot;
  private readonly notes = new Map<string, { text: string; turn: number | null; stop: number | null }>();
  private readonly sent = new Map<string, Delivery>();
  private readonly instance: string;
  private syncing = false;
  private pending = false;

  constructor(private db: DB, private sessions: Sessions, private cards: Cards, private codexHome: string, private command?: MailCommand, private log?: (message: string) => void) {
    this.instance = db.memory ? randomUUID() : createHash('sha256').update(db.name).digest('hex').slice(0, 24);
  }

  private peers(): Peer[] {
    if (this.command && !this.snapshot) return [];
    const rows = this.db.prepare(`SELECT s.*, p.path AS project_path, p.name AS project_name FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
      WHERE s.status != 'ended' AND s.agterm_session_id IS NOT NULL
      ORDER BY s.kind = 'claude' DESC, s.last_event_at DESC`).all() as CardRow[];
    const peers: Peer[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const tab = row.agterm_session_id;
      const side = normalizePane(row.agterm_pane) ?? 'left';
      const pane = this.snapshot?.panes.find((p) => p.sessionId === tab &&
        (row.agterm_pane_id && p.paneId ? p.paneId === row.agterm_pane_id : p.pane === side));
      if (pane) row.agterm_pane = pane.pane;
      if (!this.sessions.canMessage(row)) continue;
      const key = tab + ':' + (pane?.paneId ?? side);
      if (pane?.remote || (this.snapshot && !pane) || seen.has(key)) continue;
      seen.add(key);
      const note = this.notes.get(row.id);
      if (note && (note.turn !== row.last_prompt_at || (note.turn == null && (row.status === 'idle' || note.stop !== row.last_stop_at)))) this.notes.delete(row.id);
      const title = this.cards.titleOf(row);
      const task = this.notes.get(row.id)?.text || (['user', 'agent', 'summary'].includes(title.titleSource) ? title.title : basename(row.cwd));
      const edit = LANGS.map((lang) => t('правит {what}', { what: '' }, lang)).find((prefix) => row.step?.startsWith(prefix));
      peers.push({
        row,
        pending: pane?.pendingMessages,
        address: pane?.paneId ? tab + ':' + pane.paneId : undefined,
        work: {
          type: TYPE, id: row.id, agent: row.agent, project: row.project_path ?? row.cwd, cwd: row.cwd,
          branch: row.branch, status: row.status, task: brief(task),
          ...(edit && row.step ? { file: brief(row.step.slice(edit.length)) } : {}),
        },
      });
    }
    return peers;
  }

  async query(input: Record<string, unknown>) {
    const thread = typeof input.codexThreadId === 'string' && input.codexThreadId.trim();
    const owners = thread ? await this.sessions.codexRows(thread, this.codexHome, {}) : null;
    const peers = this.peers();
    const self = owners ? peers.find((p) => owners.length === 1 && owners[0].id === p.row.id) : peers.find(({ row, address }) => {
      if (row.agterm_session_id !== input.agtermSessionId) return false;
      if (address && input.paneId) return address === input.agtermSessionId + ':' + input.paneId;
      return (normalizePane(row.agterm_pane) ?? 'left') === (normalizePane(String(input.agtermPane ?? 'left')) ?? 'left');
    });
    if (input.task !== undefined) {
      if (!self) throw conflict(t('Текущая сессия agterm не определена'));
      if (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 160) throw badRequest(t('Опиши задачу в 1–160 символах'));
      this.notes.set(self.row.id, { text: brief(input.task), turn: self.row.last_prompt_at, stop: self.row.last_stop_at });
      if (this.snapshot) void this.sync(this.snapshot);
    }
    const visible = peers.filter((p) => p !== self && (input.all === true || p.work.status !== 'idle'));
    await this.loadBranches(visible);
    return visible.map((p) => p.work);
  }

  private async loadBranches(peers: Peer[]) {
    await Promise.all(peers.map(async ({ work }) => {
      work.branch = await this.cards.branches.get(work.cwd);
    }));
  }

  async sync(snapshot: AgtermSnapshot) {
    this.snapshot = snapshot;
    if (snapshot.partial) return;
    if (this.syncing) {
      this.pending = true;
      return;
    }
    this.syncing = true;
    try {
      do {
        this.pending = false;
        if (this.snapshot.partial) break;
        const peers = this.peers();
        for (const id of this.notes.keys()) if (!peers.some((p) => p.row.id === id)) this.notes.delete(id);
        if (this.command) await this.publish(peers, this.command);
      } while (this.pending);
    } catch (e) {
      this.log?.('[mailbox] ' + (e as Error).message);
    } finally {
      this.syncing = false;
    }
  }

  private async publish(peers: Peer[], command: MailCommand) {
    const active = peers.filter((p) => p.address && p.work.status !== 'idle').sort((a, b) => a.row.id.localeCompare(b.row.id));
    for (const addr of this.sent.keys()) if (!peers.some((p) => p.address === addr)) this.sent.delete(addr);
    await this.loadBranches(active);
    const notices = active.map((p) => ({ from: p.address!, body: JSON.stringify({ instance: this.instance, ...p.work }) }));
    for (const { address, row, pending } of peers) {
      if (this.snapshot?.partial) return;
      if (!address) continue;
      const desired = notices.filter((m) => m.from !== address);
      const key = JSON.stringify([row.id, row.transcript_path, desired]);
      const prev = this.sent.get(address);
      const emptied = pending === 0 && desired.length > 0 && (this.snapshot?.scanStartedAt ?? 0) > (prev?.checkedAt ?? 0);
      if (prev?.key === key && !emptied) continue;
      const state = prev ?? { key: '', checkedAt: 0, notices: new Map<string, Notice>() };
      this.sent.set(address, state);
      try {
        const { messages = [], remaining = 0 } = await command(['read', '--as', address]);
        if (!remaining) state.notices.clear();
        for (const msg of messages) {
          if (!msg.from || !msg.body.startsWith('{"instance":"' + this.instance + '","type":"' + TYPE + '",')) continue;
          state.notices.set(msg.id, msg);
        }
        const missing = new Map(desired.map((m) => [m.from, m.body]));
        const stale: string[] = [];
        for (const msg of state.notices.values()) {
          if (msg.from && missing.get(msg.from) === msg.body) missing.delete(msg.from);
          else stale.push(msg.id);
        }
        if (stale.length) {
          await command(['ack', ...stale, '--as', address]);
          for (const id of stale) state.notices.delete(id);
        }
        let room = 256 - messages.length - remaining + stale.length;
        for (const [from, body] of missing) {
          if (room-- <= 0) break;
          const { messageID } = await command(['send', '--stdin', '--as', from, '--to', address], body);
          if (messageID) state.notices.set(messageID, { id: messageID, from, body });
        }
        state.checkedAt = Date.now();
        state.key = room >= 0 ? key : '';
      } catch (err) {
        state.key = '';
        this.log?.('[mailbox] ' + (err as Error).message);
      }
    }
  }
}
