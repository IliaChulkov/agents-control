import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import type { AgentQuestion, AgentQuestionOption, MessageOrigin, SentMessage, Session, SessionKind, SessionStatus, Stage } from '../../shared/types.js';
import { AgentTabs, rememberAgentTab } from './agentTabs.js';
import { interactivePane, normalizePane, type Agterm, type AgtermPane, type AgtermSnapshot } from './agterm.js';
import type { Bus } from './bus.js';
import type { CardFeed } from './cards.js';
import { loadChatLog, type ChatLog } from './chat.js';
import { codexSideChatParent } from './codex.js';
import { codexThreadId, plainRollout } from './rollout.js';
import type { DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { isDir, shellCommand, shq } from './launch.js';
import { RECENT_ENDED_MS, type Projects } from './projects.js';
import { asRole, inferAutoStage, isStage } from './stage.js';
import { cleanTranscriptText, completedClaudeAnswer, contextUsage, lastAssistantText, type ContextUsage } from './transcript.js';
import { withImages } from './uploads.js';
import { parseDialog, parseSuggestion } from './dialogs.js';
import { isFolderTrust } from '../../shared/dialog.js';
import { kbTurnAbandoned, kbTurnDone } from '../../shared/kb.js';
import { t } from '../../shared/i18n.js';

const RESUME_MODEL = /^[\w.-]+(\[1m\])?$/;
const RESUME_GUARD_MS = 30_000;
const AGTERM_NUDGE_MS = 5000;
const CLAUDE_SCRATCHPAD = /\/claude-\d+\/(?:[^/]+\/)*scratchpad(?:\/|$)/;
const NO_AGENT = () => t('В этой вкладке агент не запущен, сообщение не отправлено. Возобнови сессию или открой вкладку.');
/** An empty session outside agterm (an IDE warmup that never sends SessionEnd) goes after this long without hooks. */
export const EMPTY_GRACE_MS = 10 * 60_000;

const LOCAL_COMMAND = /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat)>/;

/** Text of a transcript message, for telling a typed prompt from a local command like `/mcp`. */
function entryText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('');
}

/**
 * True when a Claude transcript holds a real exchange: a user or assistant message. Claude Code also writes
 * a transcript for a session where only a local command ran (`/mcp`, `/model`) and the user quit:
 * mode, permission-mode, system/local_command and cost-state lines. Such a session has nothing to read or resume.
 */
function hasExchange(path: string | null): boolean {
  if (!path) return false;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return false;
  }
  for (const line of text.split('\n')) {
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    let e: { type?: unknown; isMeta?: unknown; message?: { content?: unknown } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === 'assistant') return true;
    if (e.type !== 'user' || e.isMeta === true) continue;
    const content = e.message?.content;
    if (content === undefined) return true;
    if (!LOCAL_COMMAND.test(entryText(content))) return true;
  }
  return false;
}

export interface SessionRow {
  id: string;
  kind: SessionKind;
  agent: string;
  project_id: number | null;
  cwd: string;
  agterm_session_id: string | null;
  agterm_pane: string | null;
  agterm_pane_id: string | null;
  agterm_tab_name: string | null;
  agterm_status: string | null;
  transcript_path: string | null;
  title: string | null;
  status: SessionStatus;
  waiting_reason: string | null;
  last_message: string | null;
  last_message_at: number | null;
  unread: number;
  started_at: number;
  last_event_at: number;
  ended_at: number | null;
  parent_session_id: string | null;
  role: string | null;
  task_ext_id: string | null;
  issue_id: string | null;
  hidden: number;
  pinned_at: number | null;
  stage: Stage;
  stage_override: string | null;
  stage_source: string | null;
  stage_set_at: number | null;
  summary: string | null;
  summary_title: string | null;
  summary_emoji: string | null;
  agent_emoji: string | null;
  context_tokens: number | null;
  context_window: number | null;
  context_compacted_at: number | null;
  context_model: string | null;
  context_at: number | null;
  compacting_at: number | null;
  summary_source: string | null;
  summary_at: number | null;
  agent_title: string | null;
  session_title: string | null;
  seen_at: number | null;
  last_stop_at: number | null;
  branch: string | null;
  transcript_size_at_summary: number | null;
  last_prompt: string | null;
  last_prompt_at: number | null;
  step: string | null;
  step_at: number | null;
  last_question: string | null;
  user_title: string | null;
  kb_requested_at: number | null;
  kb_updated_at: number | null;
  edited_at: number | null;
  pipeline: string | null;
  loop_text: string | null;
  loop_count: number | null;
  /** SessionStart with source 'resume' outside agterm and without a prompt since (an IDE reopens old chats in the background). The card stays off the board. */
  quiet_resume_at: number | null;
}

type JoinedRow = SessionRow & { project_name: string | null; project_path: string | null; open_votes: number };

export interface HookContext {
  agtermSessionId: string | null;
  agtermPane: string | null;
  agtermPaneId: string | null;
  parentSessionId?: string | null;
  role?: string | null;
  taskExtId?: string | null;
  issueId?: string | null;
}

export type HookTrigger = 'stop' | 'waiting';

export interface ResolveInput {
  claudeSessionId?: string | null;
  agtermSessionId?: string | null;
  agtermPane?: string | null;
  cwd?: string | null;
}

export function callerInput(body: Record<string, unknown>): ResolveInput {
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return { claudeSessionId: s(body.claudeSessionId), agtermSessionId: s(body.agtermSessionId), agtermPane: s(body.agtermPane), cwd: s(body.callerCwd) };
}

type HookBody = Record<string, unknown>;

export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PreCompact', 'Notification', 'Stop', 'SessionEnd'] as const;
const MAX_TEXT = 20_000;
const MAX_PAYLOAD = 100_000;
const TOUCH_MS = 60_000;
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const LOOP_MIN = 5;
const LOOP_KEY_MAX = 400;

const SELECT = `SELECT s.*, p.name AS project_name, p.path AS project_path,
  (SELECT COUNT(*) FROM votes v WHERE v.session_id = s.id AND v.status = 'open') AS open_votes
  FROM sessions s LEFT JOIN projects p ON p.id = s.project_id`;

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length ? value : null;
}

const CONTEXT_EVENTS = new Set(['SessionStart', 'Stop', 'PreToolUse']);

export const CODEX_COMPACT_WAIT_MS = 120_000;

export function codexContextFields(row: SessionRow, turn: ChatLog['turn'], path = row.transcript_path): Partial<SessionRow> {
  const fields: Partial<SessionRow> = {};
  const switched = row.transcript_path != null && path !== row.transcript_path;
  if (switched || (turn.contextAt && turn.contextAt >= (row.context_at ?? 0))) {
    fields.context_at = turn.contextAt || null;
    fields.context_tokens = turn.contextTokens;
    fields.context_window = turn.contextWindow;
    fields.context_model = turn.contextModel;
    fields.context_compacted_at = turn.compactedAt || null;
  }
  if (row.compacting_at != null && (switched || Math.max(turn.compactedAt, turn.stopped) >= row.compacting_at)) fields.compacting_at = null;
  return fields;
}

export function contextFields(usage: ContextUsage, now: number): Partial<SessionRow> {
  return { context_tokens: usage.tokens, context_model: usage.model, context_at: now };
}

function clip(text: string | null, max = MAX_TEXT): string | null {
  if (text == null) return null;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function titleFromPrompt(prompt: string): string | null {
  const line = prompt
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  return line.length > 80 ? line.slice(0, 80) : line;
}

export function questionText(toolName: string, input: unknown): string | null {
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (toolName === 'ExitPlanMode') return str(obj.plan);
  const questions = Array.isArray(obj.questions) ? obj.questions : [];
  const texts = questions
    .map((q) => (q && typeof q === 'object' ? str((q as Record<string, unknown>).question) : typeof q === 'string' ? q : null))
    .filter((t): t is string => t != null);
  if (texts.length) return texts.join('\n');
  return str(obj.question);
}

const PREVIEW_MAX = 20000;

export function parseQuestions(input: unknown): AgentQuestion[] {
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const list = Array.isArray(obj.questions) ? obj.questions : [];
  const out: AgentQuestion[] = [];
  for (const q of list) {
    if (!q || typeof q !== 'object') continue;
    const o = q as Record<string, unknown>;
    const question = str(o.question);
    const options = (Array.isArray(o.options) ? o.options : [])
      .map((opt) => {
        const v = (opt && typeof opt === 'object' ? opt : {}) as Record<string, unknown>;
        const label = str(v.label);
        if (!label) return null;
        const item: AgentQuestionOption = { label };
        const description = str(v.description);
        const preview = str(v.preview);
        if (description) item.description = description;
        if (preview) item.preview = preview.length > PREVIEW_MAX ? preview.slice(0, PREVIEW_MAX) : preview;
        return item;
      })
      .filter((x): x is AgentQuestionOption => x != null);
    if (!question || !options.length || options.length > 8) continue;
    const header = str(o.header);
    out.push({ question, ...(header ? { header } : {}), multiSelect: o.multiSelect === true, options });
  }
  return out;
}

function questionsJson(input: unknown): string | null {
  const questions = parseQuestions(input);
  return questions.length ? JSON.stringify(questions) : null;
}

function shortFile(value: unknown, cwd: string): string | null {
  const p = str(value);
  if (!p) return null;
  if (cwd && p.startsWith(cwd + '/')) return p.slice(cwd.length + 1);
  return p.replace(/^\/Users\/[^/]+/, '~');
}

function oneLine(value: unknown, max = 140): string | null {
  const s = str(value)?.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function stepText(toolName: string | null, input: unknown, cwd: string): string | null {
  if (!toolName) return null;
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  switch (toolName) {
    case 'Bash': {
      const what = oneLine(o.description) ?? oneLine(o.command);
      return what ? t('запускает: {what}', { what }) : t('запускает команду');
    }
    case 'Read': {
      const file = shortFile(o.file_path, cwd);
      return file ? t('читает {what}', { what: file }) : t('читает файл');
    }
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit': {
      const file = shortFile(o.file_path ?? o.notebook_path, cwd);
      return file ? t('правит {what}', { what: file }) : t('правит файл');
    }
    case 'Grep': {
      const pattern = oneLine(o.pattern, 80);
      return pattern ? t('ищет {what}', { what: pattern }) : t('ищет в коде');
    }
    case 'Glob': {
      const pattern = oneLine(o.pattern, 80);
      return pattern ? t('ищет файлы {what}', { what: pattern }) : t('ищет файлы');
    }
    case 'Task':
    case 'Agent': {
      const task = oneLine(o.description);
      return task ? t('сабагент: {what}', { what: task }) : t('сабагент: задача');
    }
    case 'Skill': {
      const skill = oneLine(o.skill ?? o.name, 60);
      return skill ? t('скилл {what}', { what: skill }) : t('скилл');
    }
    case 'WebFetch': {
      const url = oneLine(o.url);
      return url ? t('читает {what}', { what: url }) : t('читает страницу');
    }
    case 'WebSearch': {
      const query = oneLine(o.query);
      return query ? t('ищет в сети: {what}', { what: query }) : t('ищет в сети:');
    }
    case 'TodoWrite':
      return t('обновляет план');
  }
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(toolName);
  if (mcp) return `${mcp[1].replace(/^claude-in-|^plugin_/, '')}: ${mcp[2]}`;
  return toolName;
}

export function seenAt(row: Pick<SessionRow, 'last_stop_at'>, now: number): number {
  return Math.max(now, row.last_stop_at ?? 0);
}

export function stopAt(row: Pick<SessionRow, 'seen_at'>, now: number): number {
  return Math.max(now, (row.seen_at ?? 0) + 1);
}

function paneStatusOf(p: AgtermPane) {
  const turn = p.thread?.turn;
  const answered = turn && !turn.active && turn.stopped > 0 && turn.answerAt === turn.stopped;
  return p.status === 'blocked' && answered && (p.statusAt ?? 0) <= turn.stopped ? 'completed' : p.status;
}

export class DeferInput extends Error {}

export class Sessions {
  onTrigger: (id: string, trigger: HookTrigger) => void = () => undefined;
  onBroadcast: (id: string) => void = () => undefined;
  onChildEnded: (id: string) => void = () => undefined;
  private readonly agentTabs: AgentTabs;

  constructor(
    private readonly db: DB,
    private readonly bus: Bus,
    private readonly projects: Projects,
    private readonly agterm: Agterm,
    private readonly feed: CardFeed,
  ) {
    this.agentTabs = new AgentTabs(db, agterm);
  }

  rootOf(id: string): string {
    let cur = id;
    const seen = new Set([id]);
    for (let i = 0; i < 16; i++) {
      const parent = (this.db.prepare('SELECT parent_session_id FROM sessions WHERE id = ?').get(cur) as { parent_session_id: string | null } | undefined)?.parent_session_id;
      if (!parent || seen.has(parent)) return cur;
      seen.add(parent);
      cur = parent;
    }
    return cur;
  }

  touchCard(id: string | null | undefined): void {
    if (!id) return;
    this.feed.touch(id);
    const root = this.rootOf(id);
    if (root !== id) this.feed.touch(root);
  }

  row(id: string): SessionRow | null {
    return (this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined) ?? null;
  }

  private joined(id: string): JoinedRow | null {
    return (this.db.prepare(`${SELECT} WHERE s.id = ?`).get(id) as JoinedRow | undefined) ?? null;
  }

  private readonly reachable = new Map<string, string>();

  private tabOpen(row: Pick<SessionRow, 'agterm_session_id' | 'status'>): boolean {
    return row.agterm_session_id != null && row.status !== 'ended' && this.agterm.running && this.agterm.hasTab(row.agterm_session_id);
  }

  /**
   * The agent itself takes what is typed into the pane. A tab outlives its agent: the launch command ends in a shell,
   * so text typed there after the agent is gone would run as a shell command.
   */
  agentInPane(row: Pick<SessionRow, 'agterm_session_id'> & { agterm_pane?: string | null }): boolean {
    if (!row.agterm_session_id) return false;
    return this.agterm.agentInForeground?.(row.agterm_session_id, row.agterm_pane ?? null) ?? true;
  }

  canMessage(row: Pick<SessionRow, 'agterm_session_id' | 'status'> & { agterm_pane?: string | null }): boolean {
    return this.tabOpen(row) && this.agentInPane(row);
  }

  async refreshAgent() {
    await this.agterm.refresh?.();
  }

  async recoverQueueStops() {
    const rows = this.db.prepare(`SELECT s.* FROM sessions s WHERE s.kind = 'claude' AND s.status IN ('active', 'idle')
      AND s.transcript_path IS NOT NULL AND EXISTS (SELECT 1 FROM message_queue q WHERE q.session_id = s.id AND q.tab = s.agterm_session_id)`).all() as SessionRow[];
    for (const row of rows) {
      const answer = await completedClaudeAnswer(row.transcript_path!, row.id).catch(() => null);
      if (!answer || answer.at <= Math.max(row.last_prompt_at ?? 0, row.last_stop_at ?? 0)) continue;
      const current = this.row(row.id);
      if (!current || current.status !== row.status || current.last_event_at !== row.last_event_at || current.transcript_path !== row.transcript_path ||
        current.last_prompt_at !== row.last_prompt_at || current.last_stop_at !== row.last_stop_at) continue;
      this.update(row.id, { status: 'idle', last_stop_at: answer.at, last_message_at: answer.at, last_message: clip(answer.text),
        waiting_reason: null, step: null, step_at: null, unread: 1, last_event_at: Math.max(answer.at, row.last_event_at) });
      this.broadcast(row.id);
    }
  }

  handoffPane(row: SessionRow, requireThread = false) {
    const tab = row.agterm_session_id;
    if (!tab || !this.tabOpen(row)) return null;
    const side = normalizePane(row.agterm_pane) ?? 'left';
    const snapshot = this.agterm.current?.();
    const live = snapshot?.panes.find((p) => p.sessionId === tab &&
      (row.agterm_pane_id && p.paneId ? row.agterm_pane_id === p.paneId : side === p.pane));
    if (this.agterm.current && !live) return null;
    if (requireThread && live && row.agent === 'codex' && !live.thread) return null;
    if (live && (!interactivePane(live) || live.agent !== row.agent || (live.thread && live.thread.path !== row.transcript_path))) return null;
    const pane = live?.pane ?? side;
    const agent = this.agterm.paneForeground?.(tab, pane);
    if ((agent && agent !== row.agent) || !this.agentInPane({ agterm_session_id: tab, agterm_pane: pane })) return null;
    return { pane, paneId: live?.paneId ?? row.agterm_pane_id, blocked: (live ? paneStatusOf(live) : row.agterm_status) === 'blocked' };
  }

  canSuggestReply(row: SessionRow | null, stoppedAt: unknown): boolean {
    if (!row || row.agent !== 'codex' || row.status !== 'idle' || !this.canMessage(row)) return false;
    if (!row.last_stop_at || row.last_stop_at !== stoppedAt || row.last_message_at !== stoppedAt || !row.last_message?.trim()) return false;
    if ((row.last_prompt_at ?? 0) > row.last_stop_at) return false;
    return !this.db.prepare('SELECT 1 FROM messages WHERE session_id = ? AND delivered = 1 AND created_at >= ? LIMIT 1').get(row.id, row.last_stop_at);
  }

  ownsTab(row: Pick<SessionRow, 'id' | 'agterm_session_id' | 'status'>): boolean {
    if (row.status !== 'ended') return this.tabOpen(row);
    const tab = row.agterm_session_id;
    if (!tab || !this.agterm.running || !this.agterm.hasTab(tab)) return false;
    return !this.db.prepare(`SELECT 1 FROM sessions WHERE agterm_session_id = ? AND id != ? AND status != 'ended' LIMIT 1`).get(tab, row.id);
  }

  private reach(row: Pick<SessionRow, 'id' | 'agterm_session_id' | 'agterm_pane' | 'status'>): string {
    return `${this.canMessage(row)}:${this.ownsTab(row)}`;
  }

  refreshReachability(): void {
    const rows = this.db.prepare(`SELECT id, agterm_session_id, agterm_pane, status FROM sessions WHERE agterm_session_id IS NOT NULL`).all() as Pick<SessionRow, 'id' | 'agterm_session_id' | 'agterm_pane' | 'status'>[];
    for (const r of rows) {
      if (this.reachable.get(r.id) !== this.reach(r)) this.broadcast(r.id);
    }
  }

  private serialize(r: JoinedRow): Session {
    const canMessage = this.canMessage(r);
    this.reachable.set(r.id, this.reach(r));
    return {
      id: r.id,
      kind: r.kind,
      agent: r.agent,
      projectId: r.project_id,
      projectName: r.project_name,
      projectPath: r.project_path,
      cwd: r.cwd,
      title: r.title,
      agtermSessionId: r.agterm_session_id,
      agtermPane: r.agterm_pane,
      agtermTabName: r.agterm_tab_name,
      status: r.status,
      waitingReason: r.waiting_reason,
      lastMessage: r.last_message,
      unread: r.unread,
      canMessage,
      openVotes: r.open_votes,
      startedAt: r.started_at,
      lastEventAt: r.last_event_at,
      endedAt: r.ended_at,
    };
  }

  get(id: string): Session | null {
    const r = this.joined(id);
    return r ? this.serialize(r) : null;
  }

  require(id: string): Session {
    const s = this.get(id);
    if (!s) throw notFound('session not found');
    return s;
  }

  list(includeEnded: boolean, now = Date.now()): Session[] {
    const rows = includeEnded
      ? (this.db.prepare(`${SELECT} ORDER BY s.last_event_at DESC, s.rowid DESC`).all() as JoinedRow[])
      : (this.db
          .prepare(`${SELECT} WHERE s.status != 'ended' OR s.ended_at >= ? ORDER BY s.last_event_at DESC, s.rowid DESC`)
          .all(now - RECENT_ENDED_MS) as JoinedRow[]);
    return rows.map((r) => this.serialize(r));
  }

  broadcast(id: string): void {
    const s = this.get(id);
    if (s) this.bus.emit({ type: 'session.updated', session: s });
    this.touchCard(id);
    this.onBroadcast(id);
  }

  broadcastAll(): void {
    for (const r of this.db.prepare(`SELECT id FROM sessions WHERE status != 'ended'`).all() as { id: string }[]) this.broadcast(r.id);
  }

  update(id: string, fields: Partial<SessionRow>): void {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.db.prepare(`UPDATE sessions SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...fields, id });
  }

  private removeRow(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    this.reachable.delete(id);
    this.bus.emit({ type: 'session.removed', id });
    this.feed.gone(id);
  }

  ackAgterm(row: SessionRow): void {
    const tab = row.agterm_session_id;
    if (!tab || !this.agterm.markSeen || !this.agterm.running || !this.agterm.hasTab(tab)) return;
    this.agterm.markSeen(tab).catch(() => undefined);
  }

  markSeen(id: string): Session {
    const row = this.row(id);
    if (!row) throw notFound('session not found');
    this.ackAgterm(row);
    if (row.unread !== 0) {
      this.update(id, { unread: 0 });
      this.broadcast(id);
    }
    return this.require(id);
  }

  /** Forgets a row the caller already deleted (with its tasks, votes and children) inside its own transaction. */
  dropped(id: string): void {
    this.reachable.delete(id);
    this.repeats.delete(id);
    this.bus.emit({ type: 'session.removed', id });
    this.feed.gone(id);
  }

  remove(id: string): void {
    const row = this.row(id);
    if (!row) throw notFound('session not found');
    if (row.status !== 'ended') throw conflict('only ended sessions can be deleted');
    this.removeRow(id);
  }

  /**
   * A top-level Claude session nobody wrote to: no prompt, no answer, no transcript on disk and
   * nothing hangs on it. Claude started and quit, or `/resume` switched the tab to another session.
   * There is nothing to read or resume, so its card only clutters the board and the history.
   */
  private isEmpty(r: SessionRow): boolean {
    if (r.kind !== 'claude' || r.parent_session_id != null) return false;
    if (r.last_prompt != null || r.title != null || r.last_message != null || r.user_title != null || r.pinned_at != null || r.issue_id != null) return false;
    if (hasExchange(r.transcript_path)) return false;
    const used = this.db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM sessions WHERE parent_session_id = @id)
             OR EXISTS (SELECT 1 FROM tasks WHERE session_id = @id)
             OR EXISTS (SELECT 1 FROM votes WHERE session_id = @id)
             OR EXISTS (SELECT 1 FROM messages WHERE session_id = @id)
             OR EXISTS (SELECT 1 FROM message_queue WHERE session_id = @id)
             OR EXISTS (SELECT 1 FROM card_boards WHERE session_id = @id)
             OR EXISTS (SELECT 1 FROM agterm_dupes WHERE session_id = @id) AS used`,
      )
      .get({ id: r.id }) as { used: number };
    return !used.used;
  }

  private deleteEmpty(id: string): void {
    this.db.prepare('DELETE FROM events WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM home_column_cards WHERE card_id = ?').run(id);
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  /** Deletes the session if it is closed and empty (see isEmpty). Runs inside the caller's transaction, the caller announces the removal. */
  private dropIfEmpty(id: string): boolean {
    const r = this.row(id);
    if (!r || r.status !== 'ended' || !this.isEmpty(r)) return false;
    this.deleteEmpty(id);
    return true;
  }

  /** Sweeps empty sessions: closed ones and ones outside agterm without hooks for EMPTY_GRACE_MS. Returns their ids. */
  pruneEmpty(now = Date.now()): string[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM sessions WHERE kind = 'claude' AND parent_session_id IS NULL AND last_prompt IS NULL AND title IS NULL AND last_message IS NULL
           AND (status = 'ended' OR (agterm_session_id IS NULL AND last_event_at < ?))`,
      )
      .all(now - EMPTY_GRACE_MS) as SessionRow[];
    const gone: string[] = [];
    this.db.transaction(() => {
      for (const r of rows) {
        if (!this.isEmpty(r)) continue;
        this.deleteEmpty(r.id);
        gone.push(r.id);
      }
    })();
    for (const id of gone) this.dropped(id);
    return gone;
  }

  private addEvent(sessionId: string | null, type: string, payload: unknown, now: number): void {
    let json = payload == null ? null : JSON.stringify(payload);
    if (json && json.length > MAX_PAYLOAD) json = JSON.stringify({ truncated: true, size: json.length });
    this.db.prepare('INSERT INTO events (session_id, type, payload, created_at) VALUES (?, ?, ?, ?)').run(sessionId, type, json, now);
  }

  private readonly repeats = new Map<string, Map<string, number>>();

  /** Counts how many times this Bash command ran in the current turn of the session. */
  private repeated(id: string, input: unknown): { text: string; count: number } | null {
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const command = str(o.command)?.replace(/\s+/g, ' ').trim();
    if (!command) return null;
    const key = command.slice(0, LOOP_KEY_MAX);
    let seen = this.repeats.get(id);
    if (!seen) {
      seen = new Map();
      this.repeats.set(id, seen);
    }
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return { text: oneLine(o.description) ?? oneLine(command) ?? command, count };
  }

  // One claude session resumed in two agterm panes: both processes send hooks with the same session_id.
  // The card stays with the pane that has it while claude still runs there; the other pane gets a warning.
  private secondPane(row: SessionRow, ctx: HookContext): { tab: string; pane: string } | null {
    const tab = ctx.agtermSessionId;
    if (!tab || row.kind !== 'claude' || row.status === 'ended' || !row.agterm_session_id) return null;
    const pane = normalizePane(ctx.agtermPane) ?? 'left';
    const own = row.agterm_pane ?? 'left';
    if (row.agterm_session_id === tab && own === pane) return null;
    if (this.agterm.paneForeground?.(row.agterm_session_id, own) !== 'claude') return null;
    return { tab, pane };
  }

  private markDuplicate(id: string, at: { tab: string; pane: string }, ended: boolean, now: number): boolean {
    const prev = this.db.prepare('SELECT session_id FROM agterm_dupes WHERE agterm_session_id = ? AND pane = ?').get(at.tab, at.pane) as { session_id: string } | undefined;
    if (ended) {
      if (!prev) return false;
      this.db.prepare('DELETE FROM agterm_dupes WHERE agterm_session_id = ? AND pane = ?').run(at.tab, at.pane);
    } else {
      if (prev?.session_id === id) return false;
      this.db
        .prepare(
          `INSERT INTO agterm_dupes (agterm_session_id, pane, session_id, seen_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (agterm_session_id, pane) DO UPDATE SET session_id = excluded.session_id, seen_at = excluded.seen_at`,
        )
        .run(at.tab, at.pane, id, now);
      this.addEvent(id, 'agterm.duplicate', { agtermSessionId: at.tab, pane: at.pane }, now);
    }
    this.broadcast(id);
    const placeholder = `agterm:${at.tab}:${at.pane}`;
    if (this.row(placeholder)) this.broadcast(placeholder);
    return true;
  }

  // The tab that held the card closed or its claude exited, but the session still runs in a second pane:
  // the card moves there instead of ending, and the second pane's placeholder card goes away.
  private handOver(id: string, foreground: (tab: string, pane: string) => string | null, tabName: (tab: string) => string | null, now: number): { placeholder: string | null } | null {
    for (const d of this.duplicatesOf(id)) {
      const name = tabName(d.tab);
      if (name == null || foreground(d.tab, d.pane) !== 'claude') continue;
      const taken = this.db
        .prepare(`SELECT 1 FROM sessions WHERE kind = 'claude' AND status != 'ended' AND id != ? AND agterm_session_id = ? AND COALESCE(agterm_pane, 'left') = ?`)
        .get(id, d.tab, d.pane);
      if (taken) continue;
      this.update(id, {
        agterm_session_id: d.tab,
        agterm_pane: d.pane,
        agterm_pane_id: null,
        agterm_tab_name: name,
        agterm_status: null,
        status: 'idle',
        ended_at: null,
        waiting_reason: null,
      });
      this.db.prepare('DELETE FROM agterm_dupes WHERE session_id = ?').run(id);
      this.addEvent(id, 'agterm.handover', { agtermSessionId: d.tab, pane: d.pane }, now);
      const placeholder = `agterm:${d.tab}:${d.pane}`;
      const temporary = this.row(placeholder);
      if (!temporary) return { placeholder: null };
      this.adoptQueue(temporary, this.row(id)!, d.tab);
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(placeholder);
      return { placeholder };
    }
    return null;
  }

  duplicateOf(tab: string | null, pane: string | null): string | null {
    if (!tab) return null;
    const hit = this.db.prepare('SELECT session_id FROM agterm_dupes WHERE agterm_session_id = ? AND pane = ?').get(tab, pane ?? 'left') as { session_id: string } | undefined;
    return hit?.session_id ?? null;
  }

  duplicatesOf(id: string): { tab: string; pane: string }[] {
    return (this.db.prepare('SELECT agterm_session_id AS tab, pane FROM agterm_dupes WHERE session_id = ? ORDER BY seen_at').all(id) as { tab: string; pane: string }[]);
  }

  private nudgedAt = 0;

  /** A hook from a pane where the last list of tabs shows no agent: the agent has just started there, so the list is read again. */
  private nudgeAgterm(event: string, ctx: HookContext, now: number): void {
    const tab = ctx.agtermSessionId;
    if (event === 'SessionEnd' || !tab || !this.agterm.refresh || !this.agterm.hasTab(tab)) return;
    if (this.agterm.agentInForeground?.(tab, ctx.agtermPane ?? null) !== false || now - this.nudgedAt < AGTERM_NUDGE_MS) return;
    this.nudgedAt = now;
    void this.agterm.refresh().catch(() => undefined);
  }

  updateClaudeWindow(body: HookBody): void {
    const id = str(body.session_id);
    const size = body.context_window_size;
    if (!id || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return;
    const result = this.db.prepare("UPDATE sessions SET context_window = ? WHERE id = ? AND kind = 'claude' AND context_window IS NOT ?").run(size, id, size);
    if (result.changes) this.touchCard(id);
  }

  async handleHook(event: string, body: HookBody, ctx: HookContext, now = Date.now()): Promise<boolean> {
    if (!(HOOK_EVENTS as readonly string[]).includes(event)) return false;
    const id = str(body.session_id);
    if (!id) return false;
    this.nudgeAgterm(event, ctx, now);
    const toolName = str(body.tool_name);
    const questionTool = event === 'PreToolUse' && toolName != null && QUESTION_TOOLS.has(toolName);
    const light = event === 'PostToolUse' || (event === 'PreToolUse' && !questionTool);

    const existing = this.row(id);
    const second = existing ? this.secondPane(existing, ctx) : null;
    if (second) return this.markDuplicate(id, second, event === 'SessionEnd', now);
    if (event === 'SessionEnd' && !existing) return false;
    if (light && !existing) return false;
    if (event === 'PreCompact') {
      if (!existing) return false;
      this.update(id, { compacting_at: now, last_event_at: now });
      this.addEvent(id, event, { trigger: body.trigger ?? null }, now);
      this.broadcast(id);
      return true;
    }

    const parent = ctx.parentSessionId && ctx.parentSessionId !== id ? ctx.parentSessionId : null;
    const role = ctx.role ? ctx.role.trim().toLowerCase() || null : null;
    const taskExtId = ctx.taskExtId ? ctx.taskExtId.trim() || null : null;
    const lineage: Partial<SessionRow> = {};
    if (parent && existing?.parent_session_id !== parent) lineage.parent_session_id = parent;
    if (role && existing?.role !== role) lineage.role = role;
    if (taskExtId && existing?.task_ext_id !== taskExtId) lineage.task_ext_id = taskExtId;
    const issueId = ctx.issueId ? ctx.issueId.trim().toUpperCase() || null : null;
    if (issueId && existing?.issue_id !== issueId) lineage.issue_id = issueId;
    // An IDE thread view resumes an old session just to show it: no card until the first prompt.
    if (event === 'SessionStart' && !existing && str(body.source) === 'resume' && !ctx.agtermSessionId && !lineage.parent_session_id) return false;

    if (light && existing) {
      const fields: Partial<SessionRow> = { ...lineage };
      const stage = inferAutoStage(event, body, isStage(existing.stage) ? existing.stage : 'working');
      if (stage !== existing.stage) fields.stage = stage;
      if (event === 'PostToolUse' && (existing.status === 'waiting' || existing.status === 'ended')) {
        fields.status = 'active';
        fields.waiting_reason = null;
        fields.ended_at = null;
      }
      const material = Object.keys(fields).length > 0;
      const step = event === 'PostToolUse' ? clip(stepText(toolName, body.tool_input, existing.cwd), 200) : null;
      const stepChanged = step != null && step !== existing.step;
      if (stepChanged) {
        fields.step = step;
        fields.step_at = now;
      }
      if (event === 'PostToolUse' && toolName != null && EDIT_TOOLS.has(toolName)) {
        fields.edited_at = now;
        this.repeats.delete(id);
        if (existing.loop_count != null) {
          fields.loop_text = null;
          fields.loop_count = null;
        }
      }
      const repeat = event === 'PostToolUse' && toolName === 'Bash' ? this.repeated(id, body.tool_input) : null;
      if (repeat && repeat.count >= LOOP_MIN && repeat.count > (existing.loop_count ?? 0)) {
        fields.loop_text = repeat.text;
        fields.loop_count = repeat.count;
      }
      const marked = fields.edited_at != null || fields.loop_count != null;
      if (!material && !stepChanged && !marked && now - existing.last_event_at < TOUCH_MS) return false;
      fields.last_event_at = now;
      this.update(id, fields);
      if (existing.parent_session_id == null && lineage.parent_session_id) this.feed.gone(id);
      if (material) {
        this.addEvent(id, event, { tool_name: toolName, permission_mode: body.permission_mode ?? null }, now);
        this.broadcast(id);
      } else {
        this.touchCard(id);
      }
      return true;
    }

    const agtermSessionId = ctx.agtermSessionId;
    const agtermPane = agtermSessionId ? (normalizePane(ctx.agtermPane) ?? 'left') : null;
    const reportedCwd = str(body.cwd);
    const cwd = reportedCwd && !CLAUDE_SCRATCHPAD.test(reportedCwd) ? reportedCwd : existing?.cwd ?? '';
    const project = cwd ? await this.projects.resolve(cwd).catch(() => null) : null;
    const incomingTranscript = str(body.transcript_path);
    const keptTranscript = existing?.transcript_path && incomingTranscript && !existsSync(incomingTranscript) && existsSync(existing.transcript_path) ? existing.transcript_path : null;
    const transcriptPath = keptTranscript ?? incomingTranscript ?? existing?.transcript_path ?? null;

    let lastFromTranscript: string | null = null;
    if (event === 'Stop' && !str(body.last_assistant_message)) lastFromTranscript = await lastAssistantText(transcriptPath).catch(() => null);
    const usage = CONTEXT_EVENTS.has(event) ? await contextUsage(transcriptPath).catch(() => null) : null;

    const touched: string[] = [];
    const removed: string[] = [];
    let trigger: HookTrigger | null = null;

    this.db.transaction(() => {
      let row = this.row(id);
      const base: Partial<SessionRow> = {
        cwd,
        project_id: project?.id ?? row?.project_id ?? null,
        transcript_path: transcriptPath,
        last_event_at: now,
        ...lineage,
      };
      if (agtermSessionId) {
        base.agterm_session_id = agtermSessionId;
        base.agterm_pane = agtermPane;
        base.agterm_pane_id = ctx.agtermPaneId;
      }
      if (!row) {
        this.db
          .prepare(
            `INSERT INTO sessions (id, kind, agent, project_id, cwd, agterm_session_id, agterm_pane, agterm_pane_id, transcript_path, status, unread, started_at, last_event_at)
             VALUES (@id, 'claude', 'claude', @project_id, @cwd, @agterm_session_id, @agterm_pane, @agterm_pane_id, @transcript_path, 'idle', 0, @now, @now)`,
          )
          .run({
            id,
            project_id: base.project_id ?? null,
            cwd,
            agterm_session_id: agtermSessionId,
            agterm_pane: agtermPane,
            agterm_pane_id: ctx.agtermPaneId,
            transcript_path: transcriptPath,
            now,
          });
        row = this.row(id) as SessionRow;
      }
      if (agtermSessionId) {
        const tabName = this.agterm.tabName(agtermSessionId);
        if (tabName != null && tabName !== row.agterm_tab_name) base.agterm_tab_name = tabName;
      }

      const fields: Partial<SessionRow> = { ...base };
      if (row.status === 'ended' && event !== 'SessionEnd') fields.ended_at = null;
      const stage = inferAutoStage(event, body, isStage(row.stage) ? row.stage : 'working');
      if (stage !== row.stage) fields.stage = stage;

      switch (event) {
        case 'SessionStart': {
          const quiet = str(body.source) === 'resume' && !agtermSessionId && row.parent_session_id == null && !lineage.parent_session_id;
          fields.status = 'idle';
          if (quiet) fields.quiet_resume_at = now;
          else {
            fields.hidden = 0;
            if (row.quiet_resume_at != null) fields.quiet_resume_at = null;
          }
          fields.waiting_reason = null;
          fields.ended_at = null;
          if (str(body.source) === 'compact') fields.compacting_at = null;
          break;
        }
        case 'UserPromptSubmit': {
          if (row.quiet_resume_at != null) {
            fields.quiet_resume_at = null;
            fields.hidden = 0;
          }
          fields.status = 'active';
          fields.unread = 0;
          fields.waiting_reason = null;
          fields.seen_at = seenAt(row, now);
          if (row.stage_override != null || row.stage_source != null) {
            fields.stage_override = null;
            fields.stage_source = null;
            fields.stage_set_at = now;
          }
          const prompt = cleanTranscriptText(str(body.prompt) ?? '');
          if (prompt) {
            if (kbTurnAbandoned(row)) fields.kb_requested_at = null;
            fields.last_prompt = clip(prompt, 1000);
            fields.last_prompt_at = now;
            fields.step = null;
            fields.step_at = null;
          }
          this.repeats.delete(id);
          if (row.loop_count != null) {
            fields.loop_text = null;
            fields.loop_count = null;
          }
          if (row.compacting_at != null && !prompt?.trim().startsWith('/compact')) fields.compacting_at = null;
          if (!row.title && prompt) fields.title = titleFromPrompt(prompt);
          const sessionTitle = str(body.session_title);
          if (sessionTitle) fields.session_title = clip(sessionTitle.trim(), 200);
          break;
        }
        case 'PreToolUse':
          fields.status = 'waiting';
          fields.unread = row.unread + 1;
          fields.waiting_reason = toolName === 'ExitPlanMode' ? 'plan' : 'question';
          fields.last_message = clip(questionText(toolName as string, body.tool_input)) ?? row.last_message;
          fields.last_question = toolName === 'AskUserQuestion' ? questionsJson(body.tool_input) : null;
          break;
        case 'Notification': {
          const type = str(body.notification_type);
          const dialog = row.status === 'waiting' && (row.waiting_reason === 'question' || row.waiting_reason === 'plan') && !/ to use /i.test(str(body.message) ?? '');
          if (type === 'permission_prompt' && !dialog) {
            fields.status = 'waiting';
            fields.waiting_reason = 'permission';
            fields.unread = row.unread + 1;
            fields.last_message = clip(str(body.message)) ?? row.last_message;
          } else if (type === 'idle_prompt') {
            if (row.status !== 'waiting') fields.status = 'idle';
          }
          break;
        }
        case 'Stop': {
          fields.status = 'idle';
          fields.waiting_reason = null;
          fields.unread = row.unread + 1;
          fields.last_stop_at = stopAt(row, now);
          fields.step = null;
          fields.step_at = null;
          const answer = clip(str(body.last_assistant_message) ?? lastFromTranscript);
          if (answer) fields.last_message = answer;
          if (kbTurnDone(row, row.last_prompt_at)) fields.kb_updated_at = now;
          this.repeats.delete(id);
          if (row.loop_count != null) {
            fields.loop_text = null;
            fields.loop_count = null;
          }
          break;
        }
        case 'SessionEnd':
          fields.status = 'ended';
          fields.waiting_reason = null;
          fields.ended_at = now;
          fields.compacting_at = null;
          fields.step = null;
          fields.step_at = null;
          this.repeats.delete(id);
          if (row.loop_count != null) {
            fields.loop_text = null;
            fields.loop_count = null;
          }
          break;
      }
      if ('last_message' in fields && (event === 'Stop' || fields.last_message !== row.last_message)) fields.last_message_at = fields.last_stop_at ?? now;
      if (usage) Object.assign(fields, contextFields(usage, now));
      if (event === 'Stop') trigger = 'stop';
      else if (fields.status === 'waiting' && row.status !== 'waiting') trigger = 'waiting';
      this.update(id, fields);
      this.addEvent(id, event, body, now);
      touched.push(id);

      const isChild = (fields.parent_session_id ?? row.parent_session_id) != null;
      if (event === 'SessionStart' && agtermSessionId && !isChild) {
        const others = this.db
          .prepare(
            `SELECT id FROM sessions WHERE kind = 'claude' AND status != 'ended' AND parent_session_id IS NULL AND agterm_session_id = ? AND agterm_pane = ? AND id != ?`,
          )
          .all(agtermSessionId, agtermPane, id) as { id: string }[];
        for (const o of others) {
          this.update(o.id, { status: 'ended', ended_at: now, waiting_reason: null });
          if (this.dropIfEmpty(o.id)) removed.push(o.id);
          else touched.push(o.id);
        }
      }
      if (event === 'SessionEnd') {
        const moved = this.handOver(
          id,
          (tab, pane) => this.agterm.paneForeground?.(tab, pane) ?? null,
          (tab) => (this.agterm.hasTab(tab) ? (this.agterm.tabName(tab) ?? '') : null),
          now,
        );
        if (moved?.placeholder) removed.push(moved.placeholder);
        if (this.dropIfEmpty(id)) {
          removed.push(id);
          touched.splice(touched.indexOf(id), 1);
        }
      }
      if (agtermSessionId && event !== 'SessionEnd') {
        const dupe = this.agtermRow(agtermSessionId, agtermPane);
        if (dupe) {
          if (this.endCodex(dupe, now, true)) touched.push(dupe.id);
          else {
            if (dupe.agent === 'claude') this.adoptQueue(dupe, row, agtermSessionId, ctx.agtermPaneId);
            this.db.prepare('DELETE FROM sessions WHERE id = ?').run(dupe.id);
            removed.push(dupe.id);
          }
        }
      }
    })();

    for (const r of removed) {
      this.reachable.delete(r);
      this.repeats.delete(r);
      this.bus.emit({ type: 'session.removed', id: r });
      this.feed.gone(r);
    }
    if (existing && existing.parent_session_id == null && lineage.parent_session_id && !removed.includes(id)) this.feed.gone(id);
    for (const t of touched) this.broadcast(t);
    if (trigger) this.onTrigger(id, trigger);
    if (event === 'SessionEnd' && this.row(id)?.parent_session_id) this.onChildEnded(id);
    return true;
  }

  async resolve(input: ResolveInput): Promise<{ sessionId: string | null; projectId: number | null }> {
    const project = input.cwd ? await this.projects.resolve(input.cwd).catch(() => null) : null;
    const row = this.resolveRow(input);
    if (!row) return { sessionId: null, projectId: project?.id ?? null };
    const rootId = this.rootOf(row.id);
    const root = rootId === row.id ? row : this.row(rootId);
    return { sessionId: rootId, projectId: project?.id ?? root?.project_id ?? row.project_id ?? null };
  }

  tabRows(tab: string, paneName?: string | null, limit = -1): SessionRow[] {
    const pane = normalizePane(paneName);
    return this.db.prepare(`SELECT * FROM sessions WHERE status != 'ended' AND agterm_session_id = ? AND (? IS NULL OR agterm_pane = ?)
      ORDER BY kind = 'claude' DESC, last_event_at DESC LIMIT ?`).all(tab, pane, pane, limit) as SessionRow[];
  }

  cwdRows(cwd: string, limit = -1): SessionRow[] {
    return this.db.prepare(`SELECT * FROM sessions WHERE status != 'ended' AND cwd = ? ORDER BY last_event_at DESC LIMIT ?`).all(cwd, limit) as SessionRow[];
  }

  async codexRows(thread: string, codexHome: string, input: ResolveInput): Promise<SessionRow[]> {
    const find = (id: string) => {
      const rows = this.db.prepare("SELECT * FROM sessions WHERE agent = 'codex' AND status != 'ended' AND transcript_path IS NOT NULL").all() as SessionRow[];
      return rows.filter((row) => codexThreadId(row.transcript_path!) === id);
    };
    const direct = find(thread);
    if (direct.length) return direct;
    const parent = await codexSideChatParent(codexHome, thread);
    if (parent) {
      const owners = find(parent);
      if (owners.length) return owners;
    }
    await this.agterm.refresh?.().catch(() => undefined);
    const refreshed = find(parent ?? thread);
    if (refreshed.length || !input.agtermSessionId || !input.agtermPane) return refreshed;
    const tab = this.tabRows(input.agtermSessionId, input.agtermPane);
    return tab.length === 1 && tab[0].agent === 'codex' && !tab[0].transcript_path ? tab : [];
  }

  resolveRow(input: ResolveInput): SessionRow | null {
    let row = input.claudeSessionId ? this.row(input.claudeSessionId) : null;
    if (!row && input.agtermSessionId) row = this.tabRows(input.agtermSessionId, input.agtermPane, 1)[0] ?? null;
    if (!row && input.cwd) row = this.cwdRows(input.cwd, 1)[0] ?? null;
    return row;
  }

  async sendMessage(id: string, text: unknown, now = Date.now()): Promise<SentMessage> {
    const row = this.row(id);
    if (!row) throw notFound('session not found');
    if (typeof text !== 'string' || !text.trim()) throw badRequest('text is required');
    if (!this.canMessage(row)) throw conflict('session is not reachable in agterm');
    return this.deliver(row, text, now);
  }

  async deliver(
    row: SessionRow,
    text: string,
    now = Date.now(),
    images: { id: string; path: string }[] = [],
    keys: string[] | null = null,
    origin: MessageOrigin | null = null,
    beforeSend?: (compactAt?: number) => void,
    beforePaste?: () => void,
  ): Promise<SentMessage> {
    const compact = row.agent === 'codex' && text.trim() === '/compact' && !keys && !images.length;
    if (compact) {
      await this.agterm.refresh?.();
      const current = this.row(row.id);
      if (!current || current.agent !== 'codex' || !this.canMessage(current)) throw conflict(NO_AGENT());
      if (row.transcript_path && current.transcript_path !== row.transcript_path) throw conflict(NO_AGENT());
      row = current;
      now = Date.now();
      if (row.compacting_at != null && now - row.compacting_at < CODEX_COMPACT_WAIT_MS) throw conflict(t('Сжатие контекста уже запрошено'));
      if (row.status !== 'idle') throw conflict(t('Дождитесь завершения текущего шага Codex'));
    }
    const ids = images.map((i) => i.id);
    const info = this.db
      .prepare('INSERT INTO messages (session_id, text, images, delivered, created_at, origin) VALUES (?, ?, ?, 0, ?, ?)')
      .run(row.id, text, ids.length ? JSON.stringify(ids) : null, now, origin ? JSON.stringify(origin) : null);
    const messageId = Number(info.lastInsertRowid);
    let error: string | null = null;
    try {
      if (compact) this.update(row.id, { compacting_at: now });
      else if (!beforeSend && !(await this.agentReady(row))) throw new Error(NO_AGENT());
      if (keys) {
        if (!this.agterm.keys) throw new Error('agterm cannot type keys');
        await this.agterm.keys(row.agterm_session_id as string, row.agterm_pane, keys);
      } else {
        if (row.agent === 'claude' && row.kind === 'agterm' && isFolderTrust(parseDialog(await this.screen(row) ?? ''))) {
          throw new Error(t('Claude спрашивает о доверии к папке. Выбери ответ кнопкой в карточке.'));
        }
        const prompt = withImages(text, images.map((i) => i.path));
        // Codex can treat Enter after a burst of fast keystrokes as part of the paste.
        const codex = row.agent === 'codex';
        let checked = false;
        await this.agterm.send(row.agterm_session_id as string, row.agterm_pane, prompt, {
          bracketedPaste: codex,
          ...((beforePaste || beforeSend) && {
            paneId: row.agterm_pane_id ?? undefined,
            beforeInput: async (phase) => {
              if (!checked) beforePaste?.();
              checked = true;
              if (!beforeSend) return;
              await this.agterm.refresh?.();
              beforeSend(compact ? now : undefined);
              const screen = await this.screen(row, 80);
              if (screen == null || parseDialog(screen)) throw conflict(t('Проверь диалог в терминале получателя перед передачей.'));
              if (phase === 'paste' && !(await this.inputEmpty(row, screen))) throw conflict(t('В терминале получателя есть неотправленный текст.'));
              beforeSend(compact ? now : undefined);
            },
          }),
          ...(codex && !prompt.startsWith('/') ? { codexTranscript: () => this.row(row.id)?.transcript_path ?? null } : {}),
        });
      }
    } catch (err) {
      if (err instanceof DeferInput) {
        this.db.prepare('DELETE FROM messages WHERE id = ?').run(messageId);
        if (compact && this.row(row.id)?.compacting_at === now) this.update(row.id, { compacting_at: null });
        throw err;
      }
      error = (err as Error).message || 'send failed';
      if (compact && this.row(row.id)?.compacting_at === now) this.update(row.id, { compacting_at: null });
    }
    this.db.prepare('UPDATE messages SET delivered = ?, error = ? WHERE id = ?').run(error ? 0 : 1, error, messageId);
    const message: SentMessage = { id: messageId, sessionId: row.id, text, delivered: !error, error, createdAt: now, images: ids, origin };
    this.addEvent(row.id, 'message', { text, images: ids, delivered: !error, error }, now);
    this.bus.emit({ type: 'message.sent', message });
    return message;
  }

  /**
   * The last check before anything is typed into the pane of a session. The list of tabs is read again first:
   * the agent may have quit a second ago. Typing into a terminal on purpose (the card terminal, a resume line) does not come here.
   */
  private async agentReady(row: SessionRow): Promise<boolean> {
    await this.agterm.refresh?.().catch(() => undefined);
    return this.agentInPane(row);
  }

  /** Types keys into the tab without logging a message, like Esc to close a dialog. */
  async press(row: SessionRow, keys: string[]): Promise<void> {
    if (!this.agterm.keys) throw new Error('agterm cannot type keys');
    if (!(await this.agentReady(row))) throw new Error(NO_AGENT());
    await this.agterm.keys(row.agterm_session_id as string, row.agterm_pane, keys);
  }

  private readonly resuming = new Map<string, number>();

  private async checkCodexResume(id: string, tab: string): Promise<void> {
    const started = this.resuming.get(id);
    if (started == null) return;
    const pending = () => this.resuming.get(id) === started && Date.now() - started < RESUME_GUARD_MS;
    while (pending()) {
      await new Promise<void>((resolve) => setTimeout(resolve, 1500).unref());
      if (!pending()) return;
      await this.agterm.refresh?.().catch(() => undefined);
      const row = this.row(id);
      if (row?.status !== 'ended' || row.agterm_session_id !== tab || !this.agterm.hasTab(tab)) return;
      if (this.agterm.paneForeground?.(tab, 'left') !== 'codex') continue;
      const screen = (await this.screen(row))?.trim();
      if (!screen || !/^Update available\b/.test(screen) || !/\besc skip$/i.test(screen)) continue;
      if (!pending() || this.agterm.paneForeground(tab, 'left') !== 'codex') return;
      await this.agterm.keys?.(tab, 'left', ['\x1b']);
      setTimeout(() => void this.agterm.refresh?.().catch(() => undefined), 1500).unref();
      return;
    }
  }

  private codexResumeId(row: SessionRow): string | null {
    if (row.kind !== 'agterm' || row.agent !== 'codex' || row.parent_session_id || row.status !== 'ended') return null;
    if (row.agterm_session_id && this.agterm.hasTab(row.agterm_session_id) && this.agentInPane(row)) return null;
    return row.transcript_path && codexThreadId(row.transcript_path);
  }

  async resumable(row: SessionRow): Promise<boolean> {
    if (row.agent === 'codex') {
      if (!row.transcript_path || !this.codexResumeId(row)) return false;
      const path = plainRollout(row.transcript_path);
      const file = await stat(path).catch(() => null);
      if (file) return file.isFile() && file.size > 0;
      const archive = await stat(path + '.zst').catch(() => null);
      if (!archive?.isFile() || !archive.size) return false;
      const log = await loadChatLog(path).catch(() => null);
      return log?.hasCodexRecords ?? false;
    }
    if (row.kind !== 'claude' || row.agent !== 'claude' || !row.transcript_path) return false;
    return row.status === 'ended' || (row.agterm_session_id != null && !this.canMessage(row));
  }

  private claudeResumeLine(row: SessionRow): string {
    const env: [string, string][] = [];
    if (row.parent_session_id) env.push(['AGC_PARENT_SESSION', row.parent_session_id]);
    if (row.parent_session_id && row.role) env.push(['AGC_ROLE', row.role]);
    if (row.parent_session_id && row.task_ext_id) env.push(['AGC_TASK', row.task_ext_id]);
    const parts = [...env.map(([k, v]) => `${k}=${shq(v)}`), 'claude', '--resume', shq(row.id)];
    if (row.context_model && RESUME_MODEL.test(row.context_model)) parts.push('--model', shq(row.context_model));
    return parts.join(' ');
  }

  async resume(row: SessionRow, now?: number): Promise<{ agtermSessionId: string; reused: boolean }> {
    const codex = row.agent === 'codex';
    if (!codex && (row.kind !== 'claude' || row.agent !== 'claude')) throw conflict('unsupported session agent');
    if (!this.agterm.running) throw conflict('agterm is not running');
    // The resume line is typed into the shell of the tab on purpose. With a stale list of tabs it could land in a running agent instead.
    await this.agterm.refresh?.().catch(() => undefined);
    let threadId: string | null = null;
    if (codex) {
      const current = this.row(row.id);
      if (!current || current.transcript_path !== row.transcript_path) throw conflict('Codex session changed');
      if (!await this.resumable(current)) throw conflict('Codex session is running or its transcript is unavailable');
      const verified = this.row(row.id);
      if (!verified || verified.transcript_path !== current.transcript_path || verified.agterm_session_id !== current.agterm_session_id) {
        throw conflict('Codex session changed');
      }
      threadId = this.codexResumeId(verified);
      if (!threadId) throw conflict('Codex session changed');
      row = verified;
    }
    const tab = !codex && row.agterm_session_id && this.agterm.hasTab(row.agterm_session_id) ? row.agterm_session_id : null;
    const pane = row.agterm_pane ?? 'left';
    const fg = tab ? (this.agterm.paneForeground?.(tab, pane) ?? null) : null;
    if (tab && fg === 'claude' && row.status !== 'ended') throw conflict('session is already running in its agterm tab');
    if (!tab && row.status !== 'ended' && !row.agterm_session_id) throw conflict('session is still running outside agterm');
    now ??= Date.now();
    const last = this.resuming.get(row.id);
    if (last != null && now - last < RESUME_GUARD_MS) throw conflict('session is already being resumed');
    this.resuming.set(row.id, now);
    const line = threadId ? `codex resume ${shq(threadId)}` : this.claudeResumeLine(row);
    let target: string;
    let reused = false;
    try {
      if (tab && fg == null) {
        await this.agterm.send(tab, pane, line);
        target = tab;
        reused = true;
      } else {
        if (!this.agterm.createSession) throw conflict('agterm cannot create sessions');
        const cwd = [row.cwd, homedir()].find((d) => !!d && isDir(d)) as string;
        const name = (tab ? null : row.agterm_tab_name) || `${codex ? 'codex' : 'cc'} ${basename(cwd)}`;
        target = await this.agterm.createSession({ cwd, command: shellCommand(line), name, after: tab });
        rememberAgentTab(this.db, target);
        this.update(row.id, { agterm_session_id: target, agterm_pane: 'left', agterm_pane_id: null, agterm_tab_name: name });
        if (codex) void this.checkCodexResume(row.id, target).catch(() => undefined);
      }
    } catch (err) {
      this.resuming.delete(row.id);
      throw err;
    }
    this.addEvent(row.id, 'resume', { agtermSessionId: target, reused }, now);
    this.broadcast(row.id);
    return { agtermSessionId: target, reused };
  }

  async closeTab(row: SessionRow, now = Date.now()): Promise<{ closed: boolean; error: string | null }> {
    let error: string | null = null;
    try {
      if (!this.agterm.closeSession) throw new Error('agterm cannot close sessions');
      await this.agterm.closeSession(row.agterm_session_id as string);
    } catch (err) {
      error = (err as Error).message || 'close failed';
    }
    this.addEvent(row.id, 'close', { closed: !error, error }, now);
    return { closed: !error, error };
  }

  async focusTab(row: SessionRow): Promise<{ focused: boolean; error: string | null }> {
    try {
      if (!this.agterm.focusSession) throw new Error('agterm cannot focus sessions');
      await this.agterm.focusSession(row.agterm_session_id as string, row.agterm_pane);
      return { focused: true, error: null };
    } catch (err) {
      return { focused: false, error: (err as Error).message || 'focus failed' };
    }
  }

  async screen(row: SessionRow, lines?: number): Promise<string | null> {
    if (!this.agterm.screen || !row.agterm_session_id) return null;
    try {
      return await this.agterm.screen(row.agterm_session_id, row.agterm_pane, lines);
    } catch {
      return null;
    }
  }

  async inputEmpty(row: SessionRow, screen: string): Promise<boolean> {
    if (row.agent === 'codex') {
      const line = screen.split('\n').findLast((s) => /^\s*›(?:\s|$)/.test(s));
      if (!line || !line.replace(/^\s*›/, '').trim()) return true;
      return (await this.cursor(row)) === line.indexOf('›') + 2;
    }
    const draft = parseSuggestion(screen);
    return !draft || (await this.cursor(row)) === draft.column;
  }

  async cursor(row: SessionRow): Promise<number | null> {
    if (!this.agterm.cursor || !row.agterm_session_id) return null;
    try {
      return await this.agterm.cursor(row.agterm_session_id, row.agterm_pane);
    } catch {
      return null;
    }
  }

  async interrupt(row: SessionRow, now = Date.now()): Promise<{ delivered: boolean; error: string | null }> {
    let error: string | null = null;
    try {
      await this.agterm.interrupt(row.agterm_session_id as string, row.agterm_pane);
    } catch (err) {
      error = (err as Error).message || 'interrupt failed';
    }
    this.addEvent(row.id, 'stop', { delivered: !error, error }, now);
    return { delivered: !error, error };
  }

  private adoptQueue(from: SessionRow, to: SessionRow, tab: string, paneId?: string | null) {
    if (from.agent !== to.agent || from.agterm_session_id !== tab || (from.agterm_pane_id && paneId && from.agterm_pane_id !== paneId)) return;
    const entries = this.db.prepare('SELECT id FROM message_queue WHERE session_id = ? AND tab = ? AND thread IS NULL ORDER BY position')
      .all(from.id, tab) as { id: number }[];
    if (!entries.length) return;
    const tail = this.db.prepare('SELECT position, after_stop, after_prompt FROM message_queue WHERE session_id = ? ORDER BY position DESC LIMIT 1')
      .get(to.id) as { position: number; after_stop: number; after_prompt: number | null } | undefined;
    const move = this.db.prepare('UPDATE message_queue SET session_id = ?, position = ?, thread = ?, after_stop = ?, after_prompt = ? WHERE id = ?');
    entries.forEach(({ id }, index) => move.run(to.id, (tail?.position ?? 0) + index + 1, to.transcript_path,
      tail?.after_stop ?? to.last_stop_at ?? 0, tail?.after_prompt ?? null, id));
  }

  private agtermRow(tab: string, pane: string | null): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM sessions WHERE kind = 'agterm' AND status != 'ended' AND agterm_session_id = ? AND agterm_pane = ?")
      .get(tab, pane ?? 'left') as SessionRow | undefined;
  }

  private endCodex(row: SessionRow, now: number, tabOpen: boolean, turn?: ChatLog['turn']): boolean {
    if (row.agent !== 'codex' || !row.transcript_path || row.parent_session_id) return false;
    const final = turn && turn.answerAt > (row.last_message_at ?? 0) && turn.answerAt === turn.stopped;
    this.update(row.id, {
      ...(turn && codexContextFields(row, turn)),
      status: 'ended', ended_at: now, waiting_reason: null, unread: 0, compacting_at: null,
      agterm_session_id: null, agterm_status: null,
      ...(final && {
        last_message: clip(turn.answer), last_message_at: turn.answerAt, last_stop_at: turn.stopped,
        last_event_at: Math.max(row.last_event_at, turn.stopped), step: null, step_at: null,
      }),
    });
    this.addEvent(row.id, tabOpen ? 'agterm.detached' : 'agterm.closed', { agtermSessionId: row.agterm_session_id }, now);
    return true;
  }

  registerAgtermChild(input: { agtermSessionId: string; pane: string; parentSessionId: string; role: string | null; taskExtId: string | null }, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO agterm_children (agterm_session_id, pane, parent_session_id, role, task_ext_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (agterm_session_id, pane) DO UPDATE SET parent_session_id = excluded.parent_session_id, role = excluded.role, task_ext_id = excluded.task_ext_id, created_at = excluded.created_at`,
      )
      .run(input.agtermSessionId, input.pane, input.parentSessionId, input.role, input.taskExtId, now);
    const row = this.agtermRow(input.agtermSessionId, input.pane);
    if (row && row.parent_session_id !== input.parentSessionId) {
      const id = row.id;
      this.update(id, { parent_session_id: input.parentSessionId, role: input.role, task_ext_id: input.taskExtId });
      if (row.parent_session_id == null) this.feed.gone(id);
      this.broadcast(id);
    }
  }

  async syncAgterm(snapshot: AgtermSnapshot, now = Date.now()): Promise<void> {
    const paneKey = (s: string, p: string | null) => `${s}:${p ?? 'left'}`;
    const unconfirmed = (tab: string) => snapshot.partial && !snapshot.tabs.has(tab) && !snapshot.closedTabs?.has(tab);
    const handed: string[] = [];
    const handedPlaceholders: string[] = [];
    this.db.transaction(() => {
      const owners = new Set((this.db.prepare('SELECT DISTINCT session_id FROM agterm_dupes').all() as { session_id: string }[]).map((d) => d.session_id));
      for (const id of owners) {
        const owner = this.row(id);
        if (!owner || owner.kind !== 'claude') continue;
        if (owner.status !== 'ended' && owner.agterm_session_id && (snapshot.tabs.has(owner.agterm_session_id) || unconfirmed(owner.agterm_session_id))) continue;
        const moved = this.handOver(
          id,
          (tab, pane) => snapshot.tabs.get(tab)?.foreground?.[pane === 'right' ? 'right' : 'left'] ?? null,
          (tab) => snapshot.tabs.get(tab)?.name ?? null,
          now,
        );
        if (!moved) continue;
        handed.push(id);
        if (moved.placeholder) handedPlaceholders.push(moved.placeholder);
      }
    })();
    const claudeRows = this.db.prepare(`SELECT * FROM sessions WHERE kind = 'claude' AND status != 'ended' AND agterm_session_id IS NOT NULL`).all() as SessionRow[];
    const agtermRows = this.db.prepare(`SELECT * FROM sessions WHERE kind = 'agterm' AND status != 'ended'`).all() as SessionRow[];
    const byPane = new Map(agtermRows.map((r) => [paneKey(r.agterm_session_id!, r.agterm_pane), r]));
    const existing = new Map(agtermRows.map((r) => [r.id, r]));
    const claimed = new Set(claudeRows.map((r) => paneKey(r.agterm_session_id as string, r.agterm_pane)));
    const panes = new Map(snapshot.panes.map((p) => [paneKey(p.sessionId, p.pane), p]));
    const projectFor = new Map<string, number | null>();
    for (const [key, p] of panes) {
      if (claimed.has(key) || projectFor.has(p.cwd)) continue;
      projectFor.set(p.cwd, p.cwd ? ((await this.projects.resolve(p.cwd).catch(() => null))?.id ?? null) : null);
    }
    const closing = new Map<string, ChatLog['turn']>();
    for (const row of agtermRows) {
      if (row.agent !== 'codex' || row.parent_session_id || !row.transcript_path || unconfirmed(row.agterm_session_id!)) continue;
      const key = paneKey(row.agterm_session_id!, row.agterm_pane);
      const pane = panes.get(key);
      if (!claimed.has(key) && pane?.agent === 'codex' && (!pane.thread || pane.thread.path === row.transcript_path)) continue;
      const log = await loadChatLog(row.transcript_path).catch(() => null);
      if (log) closing.set(row.id, log.turn);
    }
    const registered = new Map(
      (this.db.prepare('SELECT * FROM agterm_children').all() as { agterm_session_id: string; pane: string; parent_session_id: string; role: string | null; task_ext_id: string | null; created_at: number }[]).map(
        (r) => [paneKey(r.agterm_session_id, r.pane), r],
      ),
    );
    const wanted = new Map<string, AgtermPane>();
    for (const p of snapshot.panes) {
      const key = paneKey(p.sessionId, p.pane);
      if (claimed.has(key)) continue;
      const current = byPane.get(key);
      if (p.agent === 'codex' && !p.thread && !current) {
        const pending = this.db.prepare("SELECT id FROM sessions WHERE agent = 'codex' AND status = 'ended' AND agterm_session_id = ? AND agterm_pane = ?")
          .get(p.sessionId, p.pane) as { id: string } | undefined;
        const started = pending && this.resuming.get(pending.id);
        if (started != null && now - started < RESUME_GUARD_MS) continue;
      }
      let id = current?.id;
      if (p.thread && p.thread.path !== current?.transcript_path && !registered.has(key)) {
        const saved = this.db.prepare("SELECT * FROM sessions WHERE agent = 'codex' AND status = 'ended' AND transcript_path IN (?, ?) AND parent_session_id IS NULL")
          .get(p.thread.path, p.thread.path + '.zst') as SessionRow | undefined;
        if (saved && !wanted.has(saved.id)) {
          existing.set(saved.id, saved);
          id = saved.id;
        } else if (current?.transcript_path) id = undefined;
      }
      if (current && (current.agent !== p.agent || (current.agterm_pane_id && p.paneId && current.agterm_pane_id !== p.paneId))) id = undefined;
      if (!id) {
        const base = `agterm:${key}`;
        id = this.row(base) ? `${base}:${randomUUID()}` : base;
      }
      wanted.set(id, p);
    }
    const touched = new Set<string>(handed);
    const summarize = new Map<string, HookTrigger>();
    const removed: string[] = [...handedPlaceholders];
    const demoted: string[] = [];
    this.db.transaction(() => {
      for (const [key, reg] of registered) {
        if (reg.created_at < snapshot.scanStartedAt && !unconfirmed(reg.agterm_session_id) && !snapshot.tabs.has(reg.agterm_session_id)) {
          this.db.prepare('DELETE FROM agterm_children WHERE agterm_session_id = ? AND pane = ?').run(reg.agterm_session_id, reg.pane);
          registered.delete(key);
        }
      }
      const live = new Set(claudeRows.map((r) => r.id));
      for (const d of this.db.prepare('SELECT * FROM agterm_dupes').all() as { agterm_session_id: string; pane: string; session_id: string }[]) {
        if (unconfirmed(d.agterm_session_id)) continue;
        if (snapshot.tabs.has(d.agterm_session_id) && !claimed.has(paneKey(d.agterm_session_id, d.pane)) && live.has(d.session_id)) continue;
        this.db.prepare('DELETE FROM agterm_dupes WHERE agterm_session_id = ? AND pane = ?').run(d.agterm_session_id, d.pane);
        if (live.has(d.session_id)) touched.add(d.session_id);
        const placeholder = `agterm:${d.agterm_session_id}:${d.pane}`;
        if (wanted.has(placeholder)) touched.add(placeholder);
      }
      for (const r of claudeRows) {
        if (unconfirmed(r.agterm_session_id!)) continue;
        const tab = snapshot.tabs.get(r.agterm_session_id as string);
        if (!tab) {
          this.update(r.id, { status: 'ended', ended_at: now, waiting_reason: null });
          if (this.dropIfEmpty(r.id)) {
            removed.push(r.id);
            continue;
          }
          this.addEvent(r.id, 'agterm.closed', { agtermSessionId: r.agterm_session_id }, now);
          touched.add(r.id);
          continue;
        }
        const fields: Partial<SessionRow> = {};
        if (tab.name !== r.agterm_tab_name) fields.agterm_tab_name = tab.name;
        const astatus = panes.get(paneKey(r.agterm_session_id as string, r.agterm_pane))?.status ?? 'idle';
        if (astatus !== r.agterm_status) {
          fields.agterm_status = astatus;
          if (r.agterm_status === 'completed' && astatus === 'idle') {
            fields.seen_at = seenAt(r, now);
            this.addEvent(r.id, 'agterm.seen', { pane: r.agterm_pane }, now);
          }
        }
        if (Object.keys(fields).length) {
          this.update(r.id, fields);
          if (fields.agterm_tab_name !== undefined || fields.seen_at !== undefined) touched.add(r.id);
        }
      }
      for (const r of agtermRows) {
        if (!wanted.has(r.id)) {
          if (unconfirmed(r.agterm_session_id!)) continue;
          if (!snapshot.tabs.has(r.agterm_session_id!) && registered.has(paneKey(r.agterm_session_id!, r.agterm_pane))) continue;
          if (this.endCodex(r, now, snapshot.tabs.has(r.agterm_session_id!), closing.get(r.id))) {
            touched.add(r.id);
            summarize.set(r.id, 'stop');
            continue;
          }
          if (r.agent === 'codex' && !r.transcript_path) {
            const replacement = [...wanted].find(([, p]) => p.sessionId === r.agterm_session_id && p.pane === r.agterm_pane && p.thread);
            const saved = replacement && existing.get(replacement[0]);
            if (saved && replacement) this.adoptQueue(r, saved, replacement[1].sessionId, replacement[1].paneId);
          }
          this.db.prepare('DELETE FROM sessions WHERE id = ?').run(r.id);
          removed.push(r.id);
        }
      }
      for (const [id, p] of wanted) {
        let prev = existing.get(id);
        const turn = p.thread?.turn;
        const paneStatus = paneStatusOf(p);
        const busy = turn?.started || turn?.stopped ? turn.active : paneStatus === 'active';
        const status: SessionStatus = paneStatus === 'blocked' ? 'waiting' : busy ? 'active' : 'idle';
        const waitingReason = paneStatus === 'blocked' ? 'blocked' : null;
        const projectId = projectFor.get(p.cwd) ?? null;
        if (!prev) {
          this.db
            .prepare(
              `INSERT INTO sessions (id, kind, agent, project_id, cwd, agterm_session_id, agterm_pane, agterm_tab_name, agterm_status, title, status, waiting_reason, unread, started_at, last_event_at)
               VALUES (@id, 'agterm', @agent, @project_id, @cwd, @sid, @pane, @tab, @astatus, NULL, @status, @wr, @unread, @now, @now)`,
            )
            .run({
              id,
              agent: p.agent,
              project_id: projectId,
              cwd: p.cwd,
              sid: p.sessionId,
              pane: p.pane,
              tab: p.tabName,
              astatus: paneStatus,
              status,
              wr: waitingReason,
              unread: paneStatus === 'completed' || paneStatus === 'blocked' ? 1 : 0,
              now,
            });
          if (paneStatus === 'completed') this.update(id, { last_stop_at: now });
          const reg = registered.get(paneKey(p.sessionId, p.pane));
          if (reg) this.update(id, { parent_session_id: reg.parent_session_id, role: reg.role, task_ext_id: reg.task_ext_id });
          touched.add(id);
          prev = this.row(id)!;
        }
        const fields: Partial<SessionRow> = {};
        if (prev.status === 'ended') {
          this.resuming.delete(id);
          Object.assign(fields, { agterm_session_id: p.sessionId, agterm_pane: p.pane, ended_at: null, hidden: 0, last_event_at: now });
        }
        const reg = registered.get(paneKey(p.sessionId, p.pane));
        if (reg && prev.parent_session_id !== reg.parent_session_id) {
          fields.parent_session_id = reg.parent_session_id;
          fields.role = reg.role;
          fields.task_ext_id = reg.task_ext_id;
          if (prev.parent_session_id == null) demoted.push(id);
        }
        if (p.paneId && prev.agterm_pane_id !== p.paneId) fields.agterm_pane_id = p.paneId;
        if (prev.agent !== p.agent) fields.agent = p.agent;
        if (prev.cwd !== p.cwd) fields.cwd = p.cwd;
        if (prev.project_id !== projectId) fields.project_id = projectId;
        if (prev.agterm_tab_name !== p.tabName) fields.agterm_tab_name = p.tabName;
        if (prev.agterm_status !== paneStatus) {
          fields.agterm_status = paneStatus;
          fields.status = status;
          fields.waiting_reason = waitingReason;
          fields.last_event_at = now;
          if (paneStatus === 'completed' || paneStatus === 'blocked') fields.unread = 1;
          if (paneStatus === 'active') fields.unread = 0;
          if (paneStatus === 'completed') fields.last_stop_at = stopAt(prev, now);
          if (paneStatus === 'completed' && prev.agterm_status === 'active' && kbTurnDone(prev, prev.last_event_at)) fields.kb_updated_at = now;
          if (prev.agterm_status === 'completed' && paneStatus === 'idle') fields.seen_at = seenAt(prev, now);
          this.addEvent(id, `agterm.${paneStatus}`, { pane: p.pane, agent: p.agent }, now);
        }
        if (prev.agent === 'codex' && prev.compacting_at != null && now - prev.compacting_at >= CODEX_COMPACT_WAIT_MS) {
          fields.compacting_at = null;
        }
        if (p.thread && turn) {
          if (!prev.transcript_path) {
            this.db.prepare(`UPDATE message_queue SET thread = ?, after_stop = max(after_stop, created_at - 1)
              WHERE session_id = ? AND tab = ? AND thread IS NULL`).run(p.thread.path, id, p.sessionId);
          }
          const details: Partial<SessionRow> = {
            ...codexContextFields(prev, turn, p.thread.path),
            transcript_path: p.thread.path,
            session_title: p.thread.name ?? prev.session_title,
            title: titleFromPrompt(turn.firstPrompt),
            last_prompt: clip(turn.prompt || null),
            last_prompt_at: turn.promptAt || null,
            last_message: clip(turn.answer || null),
            last_message_at: turn.answerAt || null,
            step: busy ? clip(turn.progress || null, 300) : null,
            step_at: busy ? turn.progressAt || null : null,
            last_stop_at: turn.stopped || null,
            stage: turn.stage,
            status,
            waiting_reason: waitingReason,
          };
          if (turn.promptAt && turn.promptAt !== prev.last_prompt_at && prev.stage_source === 'summary') {
            Object.assign(details, { stage_override: null, stage_source: null, stage_set_at: now });
          }
          if (turn.stopped && turn.stopped !== prev.last_stop_at) summarize.set(id, 'stop');
          if (status === 'waiting' && prev.status !== 'waiting') summarize.set(id, 'waiting');
          if (busy && prev.status !== 'active') details.unread = 0;
          if (turn.stopped && (prev.last_stop_at !== turn.stopped || (paneStatus === 'completed' && fields.unread !== undefined))) {
            details.unread = !busy && (prev.seen_at ?? 0) < turn.stopped ? 1 : 0;
          }
          const at = Math.max(turn.started, turn.promptAt, turn.stopped, turn.progressAt);
          if (at > prev.last_event_at) details.last_event_at = at;
          for (const [key, value] of Object.entries(details)) {
            if (prev[key as keyof SessionRow] !== value || key in fields) Object.assign(fields, { [key]: value });
          }
        }
        if (Object.keys(fields).length) {
          this.update(id, fields);
          touched.add(id);
        }
      }
    })();
    for (const r of removed) {
      this.reachable.delete(r);
      this.bus.emit({ type: 'session.removed', id: r });
      this.feed.gone(r);
    }
    for (const d of demoted) this.feed.gone(d);
    for (const t of touched) this.broadcast(t);
    for (const [id, trigger] of summarize) this.onTrigger(id, trigger);
    this.refreshReachability();
    await this.agentTabs.sync(snapshot, now);
  }
}
