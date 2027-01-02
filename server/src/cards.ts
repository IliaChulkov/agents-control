import { skillPrefix } from '../../shared/slash.js';
import { createHash } from 'node:crypto';
import type { HandoffTarget, QueuedMessage } from '../../shared/types.js';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { AgentQuestion, BoardGit, Card, CardChild, CardDetail, CardDiff, DiffCommits, ReviewSent, ReviewState, ReviewThread, CardLastMessage, CardMessageKind, CardTask, OpenDirTarget, OpenResult, RemoteControlResult, SentMessage, Stage, VoteSummary } from '../../shared/types.js';
import { answerKeys, answerSummary, parseAnswers } from './answers.js';
import type { ChildAsks } from './childask.js';
import type { Shots } from './shots.js';
import type { Terminals } from './terminals.js';
import type { Artifacts } from './artifacts.js';
import type { Bus } from './bus.js';
import type { Dialogs } from './dialogs.js';
import { cardDiff, diffCommits, fenceOf, hasChanges, locate, parseReview, reviewPrompt, type DiffOpts, type DiffTarget } from './diff.js';
import { cardFile, type FileBlob, type FileQuery } from './diffFile.js';
import { pipelineView, type Pipeline } from './pipeline.js';
import type { DB } from './db.js';
import { badRequest, conflict, HttpError, notFound } from './errors.js';
import { newLinesOf, parseQuestion, questionPrompt, replyText, Reviews, takeSnapshot, toLines, userReplyPrompt, type FileLines, type SnapshotFiles } from './reviews.js';
import type { Home } from './home.js';
import { execGitBlob, parseWorktrees, type BlobReader, type GitRunner } from './git.js';
import { loadChatLog } from './chat.js';
import { callerInput, CODEX_COMPACT_WAIT_MS, codexContextFields, contextFields, seenAt, type ResolveInput, type SessionRow, type Sessions } from './sessions.js';
import { contextUsage, touchedFiles, type TouchedFile } from './transcript.js';
import { normalizeEmoji } from './emoji.js';
import { openWith } from './openfile.js';
import { parseOrigin } from './origins.js';
import type { Uploads } from './uploads.js';
import { activityOf, asRole, effectiveStage, isLiveChild, isStage } from './stage.js';
import { ISSUE_ID, issueFromBranch, issueFromText } from './youtrack.js';
import { PrCache, noPr } from './pr.js';
import { titleIssue } from '../../shared/issue.js';
import type { Tasks } from './tasks.js';
import type { VoteRow, Votes } from './votes.js';
import { t } from '../../shared/i18n.js';
import { MessageQueue, MESSAGE_MAX } from './messageQueue.js';
import { onDefaultBoard } from '../../shared/board.js';

const SCREEN_LINES = 30;
const COMPACT_STALE_MS = 15 * 60_000;

function isCompacting(r: SessionRow, now: number) {
  return r.compacting_at != null && now - r.compacting_at < (r.agent === 'codex' ? CODEX_COMPACT_WAIT_MS : COMPACT_STALE_MS);
}

export const CARD_DEBOUNCE_MS = 200;
const BRANCH_CACHE_MS = 30_000;
const ACTIVE_TASK_STATES = new Set(['in_progress', 'review', 'fixing', 'testing']);
const TITLE_MAX = 200;
const TOUCHED_DIRS = 40;
const KNOWN_REPOS = 30;
const KNOWN_CWDS = 300;
const SUMMARY_MAX = 1000;
const NOTE_MAX = 2000;
const SENT_LIMIT = 5;
// Claude Code changed the footer case over versions: "Enter to select" -> "enter to select", and dropped "Chat about this".
const DIALOG_MARK = /enter to select|chat about this/i;
const ESC = '\x1b';
export const QUESTION_CLOSE_MS = 3000;
const QUESTION_POLL_MS = 150;

// The question is read from the buffer tail, not the visible screen: a tab scrolled up or a dialog taller than the tab hides it.
export const QUESTION_TAIL_LINES = 80;
// The footer closes the dialog. Only the last lines count, so a footer of a closed dialog in the scrollback does not.
const FOOTER_LINES = 3;

const flat = (s: string) => s.replace(/[\s│]+/g, ' ').trim();

function questionOpen(screen: string | null, questions: AgentQuestion[]): boolean {
  if (screen == null) return false;
  const bottom = screen.split('\n').filter((l) => l.trim()).slice(-FOOTER_LINES).join('\n');
  return DIALOG_MARK.test(bottom) && flat(screen).includes(flat(questions[0].question).slice(0, 25));
}
const ASK_MAX = 180;
const ACTIONS: Record<string, string> = { review: 'ag-review', test: 'ag-test' };
const ACTION_AGENTS = ['claude', 'codex', 'both'];
const ACTION_SCOPES = ['raw', 'branch', 'commit'];
const REVIEW_SCOPES = ['auto', ...ACTION_SCOPES];

function lastMessageOf(row: SessionRow): CardLastMessage | null {
  const text = row.last_message?.trim();
  if (!text) return null;
  const reason = row.status === 'waiting' ? row.waiting_reason : null;
  const kind: CardMessageKind = reason === 'plan' || reason === 'permission' || reason === 'question' ? reason : 'answer';
  const questions = kind === 'question' ? questionsOf(row) : null;
  return questions ? { text, at: row.last_message_at ?? null, kind, questions } : { text, at: row.last_message_at ?? null, kind };
}

function questionsOf(row: SessionRow): AgentQuestion[] | null {
  if (!row.last_question) return null;
  try {
    const list = JSON.parse(row.last_question) as AgentQuestion[];
    return Array.isArray(list) && list.length ? list : null;
  } catch {
    return null;
  }
}

export function askLine(text: string | null): string | null {
  const line = (text ?? '')
    .split('\n')
    .map((l) => l.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, '').replace(/[*`]+/g, '').replace(/\s+/g, ' ').trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  return line.length > ASK_MAX ? `${line.slice(0, ASK_MAX)}…` : line;
}

function codexPreview(row: SessionRow): string | null {
  const promptIsNewer = (row.last_prompt_at ?? 0) > (row.last_message_at ?? 0);
  const text = row.step ?? (promptIsNewer ? row.last_prompt : row.last_message) ?? row.last_prompt;
  if (!text) return t('Переписка пока недоступна');
  return askLine(text.replace(/!?\[([^\]\n]+)\]\([^)\n]+\)/g, '$1').replace(/^#{1,6}\s+(.+?)\n+/, '$1. '));
}

export const COMMIT_MESSAGE_MAX = 2000;

function textField(body: unknown, key: string, max: number): string {
  const raw = isObject(body) ? body[key] : undefined;
  if (raw != null && typeof raw !== 'string') throw badRequest(`${key} must be a string`);
  const text = (raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (text.length > max) throw badRequest(`${key} is longer than ${max}`);
  return text;
}

export function commitPrompt(body: unknown): string {
  const message = textField(body, 'message', COMMIT_MESSAGE_MAX);
  const push = isObject(body) ? body.push : undefined;
  if (push != null && typeof push !== 'boolean') throw badRequest('push must be a boolean');
  const tail = push ? t('После коммита сделай push.') : t('Без push.');
  if (!message) return `${t('Закоммить текущие изменения. Сообщение коммита составь сам в стиле истории репо.')} ${tail}`;
  return `${t('Закоммить текущие изменения с этим сообщением коммита, слово в слово.')} ${tail}

${message}`;
}

/** Text of the knowledge base request: the prompt of the form, else `kb.prompt` of config.json. */
export function kbPrompt(body: unknown, configured: string): string {
  return textField(body, 'prompt', MESSAGE_MAX) || configured;
}

export function actionCommand(body: unknown, agent?: string): string {
  if (!isObject(body)) throw badRequest('body must be an object');
  const action = body.action;
  if (typeof action !== 'string' || !(action in ACTIONS)) throw badRequest('action must be review or test');
  const agents = body.agents;
  if (typeof agents !== 'string' || !ACTION_AGENTS.includes(agents)) throw badRequest('agents must be claude, codex or both');
  const scopes = action === 'review' ? REVIEW_SCOPES : ACTION_SCOPES;
  const scope = body.scope ?? scopes[0];
  if (typeof scope !== 'string' || !scopes.includes(scope)) throw badRequest(`scope must be one of ${scopes.join(', ')}`);
  const ios = body.ios ?? false;
  if (typeof ios !== 'boolean') throw badRequest('ios must be a boolean');
  if (ios && action !== 'test') throw badRequest('ios is only for test');
  if (ios && agents === 'codex') throw badRequest('ios is not supported with codex');
  if (body.note != null && typeof body.note !== 'string') throw badRequest('note must be a string');
  const note = typeof body.note === 'string' ? body.note.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) : '';
  const parts = [skillPrefix(agent) + ACTIONS[action], `--${agents}`, `--${scope}`];
  if (ios) parts.push('--ios');
  if (note) parts.push(note);
  return parts.join(' ');
}

type BuildResult = { card: Card } | { child: true } | null;

export class CardFeed {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly known = new Set<string>();
  private build: (id: string) => BuildResult = () => null;
  onCard: ((card: Card) => void) | null = null;
  onRemoved: ((id: string) => void) | null = null;

  constructor(
    private readonly bus: Bus,
    private readonly delayMs = CARD_DEBOUNCE_MS,
  ) {}

  setBuilder(fn: (id: string) => BuildResult): void {
    this.build = fn;
  }

  touch(id: string): void {
    if (this.timers.has(id)) return;
    const timer = setTimeout(() => {
      this.timers.delete(id);
      this.emit(id);
    }, this.delayMs);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  flush(): void {
    for (const [id, timer] of [...this.timers]) {
      clearTimeout(timer);
      this.timers.delete(id);
      this.emit(id);
    }
  }

  gone(id: string): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
    this.known.delete(id);
    this.bus.emit({ type: 'card.removed', id });
    this.onRemoved?.(id);
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private emit(id: string): void {
    let result: BuildResult;
    try {
      result = this.build(id);
    } catch {
      return;
    }
    if (result && 'card' in result) {
      this.known.add(id);
      this.bus.emit({ type: 'card.updated', card: result.card });
      this.onCard?.(result.card);
      return;
    }
    if (!this.known.has(id)) return;
    this.known.delete(id);
    this.bus.emit({ type: 'card.removed', id });
    this.onRemoved?.(id);
  }
}

export class BranchCache {
  private readonly cache = new Map<string, { at: number; value: Promise<string | null> }>();

  constructor(private readonly git: GitRunner) {}

  get(cwd: string, now = Date.now()): Promise<string | null> {
    if (!cwd) return Promise.resolve(null);
    const hit = this.cache.get(cwd);
    if (hit && now - hit.at < BRANCH_CACHE_MS) return hit.value;
    const value = this.git(['branch', '--show-current'], cwd)
      .then((r) => (r.code === 0 ? r.stdout.trim() || null : null))
      .catch(() => null);
    this.cache.set(cwd, { at: now, value });
    return value;
  }

  fresh(cwd: string, now = Date.now()): boolean {
    const hit = this.cache.get(cwd);
    return !!hit && now - hit.at < BRANCH_CACHE_MS;
  }
}

export type CardRow = SessionRow & { project_name: string | null; project_path: string | null };

interface TaskSnapshot {
  children: SessionRow[];
  live: SessionRow[];
  taskList: CardTask[];
}

function canCompleteFromMerge(task: CardTask): boolean {
  return !!task.branch && !task.liveChildren && (task.state === 'review' || task.state === 'testing') && task.agReview !== false && task.browser !== false;
}

function completedByMerge(task: CardTask, branches?: BoardGit['branches']): boolean {
  const mergedAt = task.branch && branches?.[task.branch]?.mergedAt;
  return !!mergedAt && mergedAt >= task.updatedAt && canCompleteFromMerge(task);
}

function taskCounts(tasks: CardTask[], branches?: BoardGit['branches']): Card['tasks'] {
  let done = 0;
  let active = 0;
  for (const task of tasks) {
    if (task.state === 'done' || completedByMerge(task, branches)) done++;
    else if (ACTIVE_TASK_STATES.has(task.state) || task.liveChildren) active++;
  }
  return { total: tasks.length, done, active };
}

const CARD_SELECT = `SELECT s.*, p.name AS project_name, p.path AS project_path FROM sessions s LEFT JOIN projects p ON p.id = s.project_id`;
const DESCENDANTS = `WITH RECURSIVE d(id) AS (
    SELECT id FROM sessions WHERE parent_session_id = @root
    UNION SELECT s.id FROM sessions s JOIN d ON s.parent_session_id = d.id
  )
  SELECT s.* FROM sessions s JOIN d ON d.id = s.id WHERE s.id != @root ORDER BY s.last_event_at DESC`;

function trimmed(value: unknown, max: number, field: string): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
  const t = value.trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max) : t;
}

function optStr(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export type DirOpener = (target: OpenDirTarget, dir: string) => Promise<void>;

export function isIdea(app: string): boolean {
  return /^intellij idea\b/i.test(app.trim());
}

/** Short name of the editor for buttons. Null when there is no editor: the interface then says the folder opens in Finder. */
export function editorLabel(app: string | null): string | null {
  if (!app) return null;
  if (isIdea(app)) return 'IDEA';
  const name = app.trim().toLowerCase();
  return name === 'visual studio code' ? 'VS Code' : name === 'pycharm ce' ? 'PyCharm' : app;
}

export function openDirArgs(editor: string | null, target: OpenDirTarget, dir: string): string[] {
  if (target === 'winc') return ['-a', 'Winc', dir];
  return target === 'code' && editor ? ['-a', editor, dir] : [dir];
}

export const appOpener = (editor: string | null): DirOpener => (target, dir) => openWith(openDirArgs(editor, target, dir));

export interface CardsOptions {
  db: DB;
  sessions: Sessions;
  tasks: Tasks;
  votes: Votes;
  feed: CardFeed;
  git: GitRunner;
  blob?: BlobReader;
  uploads?: Uploads;
  opener?: DirOpener;
  editor?: string | null;
  kiloChat?: boolean;
  dialogs?: Dialogs;
  prs?: PrCache;
  ytBase?: () => Promise<string>;
}

const ASK_REASONS = new Set(['question', 'plan', 'permission', 'blocked', 'answered']);

function parseIds(value: string | null): string[] {
  if (!value) return [];
  try {
    const list = JSON.parse(value) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export class Cards {
  private readonly db: DB;
  private readonly sessions: Sessions;
  private readonly tasks: Tasks;
  private readonly votes: Votes;
  private readonly feed: CardFeed;
  private readonly mergedBranches = new Map<string, { at: number; branches: BoardGit['branches'] }>();
  private readonly uploads: Uploads | null;
  private readonly opener: DirOpener;
  readonly editor: string | null;
  readonly branches: BranchCache;
  private readonly kiloChat: boolean;
  private readonly dialogs: Dialogs | null;
  private readonly git: GitRunner;
  private readonly blob: BlobReader;
  onRenamed: ((id: string, title: string) => void) | null = null;
  private readonly prs: PrCache;
  private readonly ytBase: () => Promise<string>;
  pipeline: Pipeline | null = null;
  home: Home | null = null;
  shots: Shots | null = null;
  terminals: Terminals | null = null;
  artifacts: Artifacts | null = null;
  childAsks: ChildAsks | null = null;
  readonly reviews: Reviews;
  readonly queue: MessageQueue;

  constructor(opts: CardsOptions) {
    this.db = opts.db;
    this.sessions = opts.sessions;
    this.tasks = opts.tasks;
    this.votes = opts.votes;
    this.feed = opts.feed;
    this.uploads = opts.uploads ?? null;
    this.kiloChat = opts.kiloChat === true;
    this.dialogs = opts.dialogs ?? null;
    this.editor = opts.editor?.trim() || null;
    this.opener = opts.opener ?? appOpener(this.editor);
    this.git = opts.git;
    this.blob = opts.blob ?? execGitBlob();
    this.prs = opts.prs ?? new PrCache(noPr);
    this.ytBase = opts.ytBase ?? (async () => '');
    this.branches = new BranchCache(opts.git);
    this.reviews = new Reviews(opts.db, opts.git);
    this.queue = new MessageQueue(this.db, this.sessions, this.uploads, (row) => !!this.dialogs?.get(row.id) || isCompacting(row, Date.now()));
    this.feed.setBuilder((id) => this.buildForFeed(id));
  }

  private cardRow(id: string): CardRow | null {
    return (this.db.prepare(`${CARD_SELECT} WHERE s.id = ?`).get(id) as CardRow | undefined) ?? null;
  }

  private descendants(id: string): SessionRow[] {
    return this.db.prepare(DESCENDANTS).all({ root: id }) as SessionRow[];
  }

  private buildForFeed(id: string): BuildResult {
    const row = this.cardRow(id);
    if (!row) return null;
    if (row.parent_session_id != null) return { child: true };
    this.refreshBranch(row);
    const now = Date.now();
    const snapshot = this.snapshot(row, now);
    const card = this.serialize(row, now, snapshot);
    if (snapshot.taskList.some(canCompleteFromMerge)) void this.refreshProgress(row, snapshot, now);
    return { card };
  }

  private refreshBranch(row: SessionRow): void {
    if (!row.cwd || this.branches.fresh(row.cwd)) return;
    void this.branches.get(row.cwd).then((branch) => {
      const current = this.sessions.row(row.id);
      if (!current || current.branch === branch) return;
      this.sessions.update(row.id, { branch });
      this.feed.touch(row.id);
    });
  }

  private async syncBranches(rows: SessionRow[]): Promise<void> {
    const cwds = [...new Set(rows.map((r) => r.cwd).filter((c) => c))];
    const values = new Map(await Promise.all(cwds.map(async (c) => [c, await this.branches.get(c)] as const)));
    for (const r of rows) {
      if (!r.cwd) continue;
      const branch = values.get(r.cwd) ?? null;
      if (branch !== r.branch) {
        this.sessions.update(r.id, { branch });
        r.branch = branch;
      }
    }
  }

  titleOf(r: CardRow): Pick<Card, 'title' | 'titleSource'> {
    if (r.user_title) return { title: r.user_title, titleSource: 'user' };
    if (r.agent_title) return { title: r.agent_title, titleSource: 'agent' };
    if (r.parent_session_id && r.task_ext_id) {
      const task = this.db.prepare('SELECT title FROM tasks WHERE session_id = ? AND ext_id = ?').get(r.parent_session_id, r.task_ext_id) as { title: string } | undefined;
      if (task) return { title: `${r.task_ext_id} ${task.title}`, titleSource: 'agent' };
    }
    if (r.summary_title) return { title: r.summary_title, titleSource: 'summary' };
    if (r.session_title) return { title: r.session_title, titleSource: 'session' };
    if (r.title) return { title: r.title, titleSource: 'prompt' };
    if (r.agent === 'codex' && (!r.agterm_tab_name || r.agterm_tab_name === basename(r.cwd) || r.agterm_tab_name === `codex ${basename(r.cwd)}`)) {
      return { title: t('Сессия Codex'), titleSource: 'none' };
    }
    if (r.agterm_tab_name) return { title: r.agterm_tab_name, titleSource: 'tab' };
    return { title: r.project_name ?? (r.cwd ? basename(r.cwd) : r.agent), titleSource: 'none' };
  }

  /**
   * Issue of the card: AGC_ISSUE or `agc card --issue`, then the branch. With YouTrack configured (`youtrack.query` and `youtrack.agile`)
   * also the first issue id in the title when the card sits in a column of the project board whose name contains "YouTrack"
   * (put there by hand, else by its folder). Without YouTrack the column name means nothing.
   */
  issueOf(r: CardRow, title: string): string | null {
    const known = r.issue_id ?? issueFromBranch(r.branch);
    if (known || r.parent_session_id) return known;
    const col = this.home?.columnOf({ id: r.id, projectPath: r.project_path, cwd: r.cwd });
    if (!col || !this.home?.isYtColumn(col)) return null;
    return issueFromText(title, r.user_title, r.agent_title, r.session_title, r.summary_title, r.agterm_tab_name, r.title, r.summary);
  }

  private snapshot(row: CardRow, now: number): TaskSnapshot {
    const children = this.descendants(row.id);
    const live = children.filter((c) => isLiveChild(c, now));
    const liveByTask = new Map<string, number>();
    for (const c of live) if (c.task_ext_id) liveByTask.set(c.task_ext_id, (liveByTask.get(c.task_ext_id) ?? 0) + 1);
    const taskList = this.tasks.cardTasks(row.id).map((task) => ({ ...task, liveChildren: liveByTask.get(task.extId) ?? 0 }));
    return { children, live, taskList };
  }

  serialize(r: CardRow, now = Date.now(), { children, live, taskList } = this.snapshot(r, now)): Card {
    const { stage, source } = effectiveStage(r, live);
    const { openVotes, pendingVotes } = this.votes.inbox(r.id, r.last_prompt_at);
    const lastEventAt = Math.max(r.last_event_at, ...children.map((c) => c.last_event_at));
    const pipeline = pipelineView({ pipeline: r.pipeline, last_event_at: lastEventAt }, now);
    const dialog = this.dialogs?.get(r.id) ?? null;
    const childAsk = r.status !== 'ended' ? (this.childAsks?.escalatedFor(r.id) ?? null) : null;
    const state = activityOf(r, { stage, hasPendingVote: Object.keys(pendingVotes).length > 0, liveChildren: live, childAsk: childAsk != null });
    const checking = pipeline?.status === 'running' && state.attention === 'answered';
    const shown = checking ? { activity: 'running' as const, attention: null } : state;
    const { activity, attention } = dialog && shown.activity !== 'ended' && shown.activity !== 'attention' ? { activity: 'attention' as const, attention: 'permission' as const } : shown;
    const roles = [...new Set(live.map((c) => asRole(c.role)).filter((x) => x != null))];
    const canMessage = this.sessions.canMessage(r);
    const compacting = isCompacting(r, now);
    const title = this.titleOf(r);
    const preview = r.agent === 'codex' && !r.summary ? codexPreview(r) : null;
    return {
      id: r.id,
      agent: r.agent,
      projectId: r.project_id,
      projectName: r.project_name,
      projectPath: r.project_path,
      cwd: r.cwd,
      branch: r.branch,
      issueId: this.issueOf(r, title.title),
      agtermSessionId: r.agterm_session_id,
      agtermTabName: r.agterm_tab_name,
      ...title,
      emoji: r.agent_emoji ?? r.summary_emoji ?? null,
      summary: r.summary ?? preview,
      summarySource: r.summary_source === 'agent' || r.summary_source === 'summary' ? r.summary_source : null,
      summaryAt: r.summary_at,
      stage,
      stageSource: source,
      activity,
      busy: r.status === 'active',
      queue: r.agent === 'claude' || r.agent === 'codex' ? this.queue.list(r.id) : undefined,
      waitingForInput: r.status === 'waiting',
      attention,
      dialog,
      suggestion: this.dialogs?.suggestion(r.id) ?? null,
      tasks: taskCounts(taskList, this.mergedBranches.get(r.id)?.branches),
      openVotes,
      pendingVotes,
      activeChildren: live.length,
      childRoles: roles,
      hidden: (r.hidden === 1 && activity === 'ended') || (r.quiet_resume_at != null && r.pinned_at == null),
      pinnedAt: r.pinned_at ?? null,
      canMessage,
      canCompact: canMessage && !compacting && (r.agent !== 'codex' || r.status === 'idle'),
      tabOpen: this.sessions.ownsTab(r),
      contextTokens: r.context_tokens ?? null,
      contextWindow: r.context_window ?? (r.kind === 'claude' && r.context_tokens != null ? 1_000_000 : null),
      contextCompactedAt: r.context_compacted_at,
      contextModel: r.context_model ?? null,
      contextCompacted: r.context_at != null && r.context_tokens == null,
      compacting,
      prompt: r.last_prompt ?? null,
      promptAt: r.last_prompt_at ?? null,
      kbRequestedAt: this.home?.kbPrompt ? (r.kb_requested_at ?? null) : null,
      kbUpdatedAt: this.home?.kbPrompt ? (r.kb_updated_at ?? null) : null,
      step: r.status === 'active' && !preview ? (r.step ?? null) : null,
      stepAt: r.status === 'active' ? (r.step_at ?? null) : null,
      ask: childAsk && attention === 'question' && r.status !== 'waiting' && !live.some((c) => c.status === 'waiting') ? childAsk.text.replace(/\s+/g, ' ').slice(0, 300) : attention && ASK_REASONS.has(attention) ? askLine(r.last_message) : null,
      childAsk,
      pipeline,
      loop: r.status === 'active' && r.loop_text && r.loop_count ? { text: r.loop_text, count: r.loop_count } : null,
      stoppedAt: r.last_stop_at ?? null,
      startedAt: r.started_at,
      lastEventAt,
      endedAt: r.ended_at,
    };
  }

  requireRow(id: string, allowChild = false): CardRow {
    const row = this.cardRow(id);
    if (!row || (row.parent_session_id != null && !allowChild)) throw notFound('card not found');
    return row;
  }

  card(id: string, allowChild = false): Card {
    return this.serialize(this.requireRow(id, allowChild));
  }

  async refreshContext(row: CardRow, now = Date.now()): Promise<void> {
    if (!row.transcript_path) return;
    if (row.agent === 'codex') {
      const log = await loadChatLog(row.transcript_path).catch(() => null);
      const current = this.sessions.row(row.id);
      if (!log || !current || current.transcript_path !== row.transcript_path) return;
      const fields = codexContextFields(current, log.turn);
      Object.assign(row, fields);
      if (Object.entries(fields).some(([key, value]) => current[key as keyof SessionRow] !== value)) {
        this.sessions.update(row.id, fields);
        this.sessions.broadcast(row.id);
      }
      return;
    }
    if (row.kind !== 'claude') return;
    const usage = await contextUsage(row.transcript_path).catch(() => null);
    if (!usage) return;
    if (usage.tokens === row.context_tokens && usage.model === row.context_model && row.context_at != null) return;
    const fields = contextFields(usage, now);
    this.sessions.update(row.id, fields);
    Object.assign(row, fields);
    this.sessions.broadcast(row.id);
  }

  async list(all: boolean, now = Date.now()): Promise<Card[]> {
    const rows = this.db.prepare(`${CARD_SELECT} WHERE s.parent_session_id IS NULL`).all() as CardRow[];
    await this.syncBranches(rows);
    const visible: Card[] = [];
    const pending: Promise<void>[] = [];
    for (const row of rows) {
      const snapshot = this.snapshot(row, now);
      const card = this.serialize(row, now, snapshot);
      if (!all && !onDefaultBoard(card, now)) continue;
      visible.push(card);
      if (snapshot.taskList.some(canCompleteFromMerge)) pending.push(this.refreshProgress(row, snapshot, now, card));
    }
    await Promise.all(pending);
    const rank = (c: Card) => (c.activity === 'attention' ? 0 : c.activity === 'running' ? 1 : 2);
    return visible.sort((a, b) => rank(a) - rank(b) || b.lastEventAt - a.lastEventAt || a.id.localeCompare(b.id));
  }

  // An agterm pane card is replaced by the claude session that starts in that pane; old links resolve to it.
  successorOf(id: string): string | null {
    const m = /^agterm:(.+):([^:]+)$/.exec(id);
    if (!m || this.cardRow(id)) return null;
    const hit = this.db
      .prepare(
        `SELECT id FROM sessions WHERE kind = 'claude' AND agterm_session_id = ? AND COALESCE(agterm_pane, 'left') = ?
         ORDER BY status != 'ended' DESC, last_event_at DESC LIMIT 1`,
      )
      .get(m[1], m[2]) as { id: string } | undefined;
    return hit?.id ?? null;
  }

  private async taskGit(row: CardRow, { children, taskList }: TaskSnapshot, now: number, fetch: boolean) {
    const stored = this.tasks.cardBoard(row.id, row.project_id);
    const board = stored?.board ?? null;
    const repo = stored?.repo || row.project_path || row.cwd || null;
    const branches = taskList.map((t) => t.branch).filter((b): b is string => !!b);
    const childRepos = new Set<string>();
    if (branches.length) {
      for (const child of children) {
        if (child.project_id == null || child.project_id === row.project_id) continue;
        const project = this.db.prepare('SELECT path FROM projects WHERE id = ?').get(child.project_id) as { path: string } | undefined;
        if (project && project.path !== repo) childRepos.add(project.path);
      }
    }
    const base = board?.base ?? (await this.tasks.baseFor(repo, now));
    const session = { cwd: row.cwd || repo || '', since: row.started_at, childRepos: [...childRepos], inferTarget: !board };
    const git = repo ? this.tasks.gitFor(repo, board?.targetBranch ?? null, base, branches, now, session, fetch) : null;
    return { board, repo, base, git };
  }

  private rememberMerges(id: string, tasks: CardTask[], git: BoardGit | null, now: number) {
    const previous = this.mergedBranches.get(id);
    if (previous && previous.at > now) return;
    if (git && tasks.some((task) => completedByMerge(task, git.branches))) {
      this.mergedBranches.set(id, { at: now, branches: git.branches });
    } else {
      this.mergedBranches.delete(id);
    }
    if (tasks.some((task) => completedByMerge(task, previous?.branches) !== completedByMerge(task, git?.branches))) this.feed.touch(id);
  }

  private async refreshProgress(row: CardRow, snapshot: TaskSnapshot, now: number, card?: Card) {
    const source = await this.taskGit(row, snapshot, now, false);
    const git = await source.git;
    this.rememberMerges(row.id, snapshot.taskList, git, now);
    if (card) card.tasks = taskCounts(snapshot.taskList, git?.branches);
  }

  async detail(id: string, now = Date.now()): Promise<CardDetail> {
    const successor = this.successorOf(id);
    if (successor) return this.detail(successor, now);
    const row = this.requireRow(id, true);
    await this.refreshContext(row, now);
    await this.syncBranches([row]);
    const snapshot = this.snapshot(row, now);
    const { children, taskList } = snapshot;
    const card = this.serialize(row, now, snapshot);
    const childList: CardChild[] = children.slice(0, 100).map((c) => ({
      id: c.id,
      role: asRole(c.role),
      taskExtId: c.task_ext_id,
      status: c.status,
      agent: c.agent,
      agtermTabName: c.agterm_tab_name,
      canMessage: this.sessions.canMessage(c),
      lastEventAt: c.last_event_at,
    }));
    const votes: VoteSummary[] = this.votes.listForSession(id);
    const { board, repo, base, git: gitResult } = await this.taskGit(row, snapshot, now, true);
    const [git, pr, ytBase] = await Promise.all([
      gitResult,
      this.prs.get(row.cwd || repo, card.branch, base.replace(/^origin\//, ''), card.issueId ?? titleIssue(card.title)?.id ?? null, now),
      this.ytBase(),
    ]);
    this.rememberMerges(id, taskList, git, now);
    for (const task of taskList) if (completedByMerge(task, git?.branches)) task.state = 'done';
    card.tasks = taskCounts(taskList);
    const parent = row.parent_session_id ? this.cardRow(row.parent_session_id) : null;
    const ownerId = row.kind === 'agterm' ? this.sessions.duplicateOf(row.agterm_session_id, row.agterm_pane) : null;
    const owner = ownerId ? this.cardRow(ownerId) : null;
    const duplicates = row.kind === 'claude' ? this.sessions.duplicatesOf(id) : [];
    return {
      ...card,
      ...(row.agent === 'codex' && row.transcript_path ? { chatThread: basename(row.transcript_path) } : {}),
      chat: ((row.kind === 'claude' || row.agent === 'codex') && !!row.transcript_path) || (this.kiloChat && row.agent === 'kilo'),
      resumable: await this.sessions.resumable(row),
      parentId: row.parent_session_id,
      parentTitle: parent ? this.titleOf(parent).title : null,
      duplicateOf: owner && owner.status !== 'ended' ? { id: owner.id, title: this.titleOf(owner).title, agtermTabName: owner.agterm_tab_name } : null,
      duplicates: duplicates.map((d) => {
        const pane = this.cardRow(`agterm:${d.tab}:${d.pane}`);
        return { id: pane?.id ?? `agterm:${d.tab}:${d.pane}`, title: pane ? this.titleOf(pane).title : d.tab, agtermTabName: pane?.agterm_tab_name ?? null };
      }),
      lastMessage: lastMessageOf(row), sent: this.sentMessages(id), taskList, votes, children: childList, board, git, shots: this.shots?.forCard(id) ?? [], artifacts: this.artifacts?.forCard(id) ?? [], ytBase, pr, terminal: this.terminals?.forCard(id) ?? null };
  }

  seen(id: string, votes?: Record<string, unknown>, now = Date.now()): Card {
    const row = this.requireRow(id, true);
    if (votes) this.votes.markSeen(id, votes);
    this.sessions.update(id, { seen_at: seenAt(row, now), unread: 0 });
    this.sessions.ackAgterm(row);
    this.sessions.broadcast(id);
    return this.card(id, true);
  }

  rename(id: string, body: unknown): Card {
    const row = this.requireRow(id);
    const raw = isObject(body) ? body.title : undefined;
    if (raw !== null && typeof raw !== 'string') throw badRequest('title must be a string or null');
    const title = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    if (title.length > TITLE_MAX) throw badRequest(`title is longer than ${TITLE_MAX}`);
    this.sessions.update(id, { user_title: title || null });
    this.sessions.broadcast(id);
    if (title && title !== row.user_title) this.onRenamed?.(id, title);
    return this.card(id);
  }

  /**
   * Deletes a card for good: closes its agterm tab and the tabs of its live child agents first
   * (the agents end), then removes the session, its child sessions, subtasks, votes, board, sent
   * messages and events. Transcripts on disk stay. A session that lives outside agterm comes back
   * as a new card with its next hook.
   */
  async remove(id: string): Promise<{ removed: string[] }> {
    this.requireRow(id);
    const ids = this.family(id);
    for (const r of this.openTabs(ids)) {
      const res = await this.sessions.closeTab(r);
      if (!res.closed) throw conflict(`agterm tab did not close: ${res.error}`);
    }
    for (const sid of ids) {
      const r = this.cardRow(sid);
      const dir = r ? r.cwd || r.project_path : null;
      if (r && dir && existsSync(dir)) await this.worktreeRoot(r).then((top) => this.reviews.dropRefs(sid, top)).catch(() => undefined);
    }
    const projects = new Set<number>();
    const votes: VoteRow[] = [];
    this.db.transaction(() => {
      for (const sid of ids) {
        for (const t of this.db.prepare('SELECT DISTINCT project_id FROM tasks WHERE session_id = ?').all(sid) as { project_id: number }[]) projects.add(t.project_id);
        this.db.prepare('DELETE FROM tasks WHERE session_id = ?').run(sid);
        votes.push(...this.votes.removeForSession(sid));
        this.db.prepare('DELETE FROM card_boards WHERE session_id = ?').run(sid);
        this.db.prepare('DELETE FROM messages WHERE session_id = ?').run(sid);
        this.db.prepare('DELETE FROM events WHERE session_id = ?').run(sid);
        this.db.prepare('DELETE FROM agterm_children WHERE parent_session_id = ?').run(sid);
        this.childAsks?.removeForCard(sid);
        this.reviews.removeCard(sid);
        this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
      }
    })();
    for (const sid of ids) this.mergedBranches.delete(sid);
    this.shots?.removeForCards(ids);
    this.artifacts?.removeForCards(ids);
    for (const sid of ids) this.sessions.dropped(sid);
    for (const v of votes) this.votes.removed(v);
    for (const p of projects) this.tasks.changed(p, null);
    return { removed: ids };
  }

  hide(id: string, body: unknown): Card {
    const row = this.requireRow(id);
    const hidden = isObject(body) ? body.hidden : undefined;
    if (typeof hidden !== 'boolean') throw badRequest('hidden must be a boolean');
    if (hidden && this.serialize(row).activity !== 'ended') throw conflict('only a closed session can be hidden');
    this.sessions.update(id, hidden ? { hidden: 1 } : { hidden: 0, quiet_resume_at: null });
    this.sessions.broadcast(id);
    return this.card(id);
  }

  pin(id: string, body: unknown, now = Date.now()): Card {
    const row = this.requireRow(id);
    const pinned = isObject(body) ? body.pinned : undefined;
    if (typeof pinned !== 'boolean') throw badRequest('pinned must be a boolean');
    if (pinned === (row.pinned_at != null)) return this.card(id);
    this.sessions.update(id, { pinned_at: pinned ? now : null });
    this.sessions.broadcast(id);
    return this.card(id);
  }

  async patchSelf(body: unknown, now = Date.now()): Promise<Card> {
    if (!isObject(body)) throw badRequest('body must be an object');
    const input: ResolveInput = {
      claudeSessionId: optStr(body.claudeSessionId),
      agtermSessionId: optStr(body.agtermSessionId),
      agtermPane: optStr(body.agtermPane),
      cwd: optStr(body.cwd),
    };
    const { sessionId } = await this.sessions.resolve(input);
    const row = sessionId ? this.cardRow(sessionId) : null;
    if (!row || row.parent_session_id != null) throw conflict('no card for this session');
    const fields: Partial<SessionRow> = {};
    if ('title' in body) fields.agent_title = trimmed(body.title, TITLE_MAX, 'title');
    if ('issue' in body) {
      // The agent binds its card to an issue (agc card --issue): the card shows on the YouTrack board, the title starts with the id.
      const issue = trimmed(body.issue, 40, 'issue')?.toUpperCase() ?? null;
      if (issue && !ISSUE_ID.test(issue)) throw badRequest('issue must look like PROJ-123');
      fields.issue_id = issue;
      const title = 'title' in body ? fields.agent_title : this.titleOf(row).title;
      if (issue && titleIssue(title ?? '', issue)?.start !== 0) fields.agent_title = (title ? `${issue} ${title}` : issue).slice(0, TITLE_MAX);
    }
    if ('emoji' in body) {
      const raw = trimmed(body.emoji, 64, 'emoji');
      const emoji = raw ? normalizeEmoji(raw) : null;
      if (raw && !emoji) throw badRequest('emoji must be a single emoji');
      fields.agent_emoji = emoji;
    }
    if ('summary' in body) {
      const summary = trimmed(body.summary, SUMMARY_MAX, 'summary');
      fields.summary = summary;
      fields.summary_source = summary ? 'agent' : null;
      fields.summary_at = now;
    }
    if ('stage' in body && body.stage != null) {
      const stage = body.stage;
      if (stage === 'auto') {
        fields.stage_override = null;
        fields.stage_source = null;
        fields.stage_set_at = now;
      } else if (isStage(stage)) {
        fields.stage_override = stage as Stage;
        fields.stage_source = 'agent';
        fields.stage_set_at = now;
      } else {
        throw badRequest('stage must be one of planning, working, testing, review, done, auto');
      }
    }
    if (Object.keys(fields).length) {
      this.sessions.update(row.id, fields);
      this.sessions.broadcast(row.id);
    }
    return this.card(row.id);
  }

  sentMessages(id: string, limit = SENT_LIMIT): SentMessage[] {
    const rows = this.db
      .prepare('SELECT id, session_id, text, images, delivered, error, created_at, origin FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?')
      .all(id, limit) as { id: number; session_id: string; text: string; images: string | null; delivered: number; error: string | null; created_at: number; origin: string | null }[];
    return rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      text: r.text,
      delivered: r.delivered === 1,
      error: r.error,
      createdAt: r.created_at,
      images: parseIds(r.images),
      origin: parseOrigin(r.origin),
    }));
  }

  private recipients(id: string) {
    const source = this.requireRow(id, true);
    const rows = this.db.prepare(`${CARD_SELECT} WHERE s.status != 'ended' AND s.agterm_session_id IS NOT NULL
      ORDER BY s.kind = 'claude' DESC, s.last_event_at DESC`).all() as CardRow[];
    const side = this.sessions.handoffPane(source)?.pane ?? source.agterm_pane ?? 'left';
    const owner = this.sessions.duplicateOf(source.agterm_session_id, side) ?? id;
    const seen = new Set([source.agterm_session_id + ':' + side]);
    const targets: { row: CardRow; target: HandoffTarget }[] = [];
    for (const row of rows) {
      if (row.id === id || row.id === owner || (source.transcript_path && source.transcript_path === row.transcript_path)) continue;
      const live = this.sessions.handoffPane(row);
      if (!live || this.sessions.duplicateOf(row.agterm_session_id, live.pane)) continue;
      const address = row.agterm_session_id + ':' + live.pane;
      if (seen.has(address)) continue;
      seen.add(address);
      row.agterm_pane = live.pane;
      row.agterm_pane_id = live.paneId;
      const key = createHash('sha256').update(JSON.stringify([row.id, address, live.paneId, row.started_at, row.transcript_path, row.agent])).digest('hex');
      const target: HandoffTarget = {
        id: row.id, key, title: this.titleOf(row).title, project: row.project_name || basename(row.cwd),
        tab: row.agterm_tab_name, pane: live.pane, role: row.parent_session_id ? asRole(row.role) ?? 'worker' : null,
        agent: row.agent, busy: row.status === 'active',
        blocked: live.blocked || row.status === 'waiting' || !!this.dialogs?.get(row.id) || isCompacting(row, Date.now()),
      };
      targets.push({ row, target });
    }
    return targets;
  }

  handoffTargets(id: string): HandoffTarget[] {
    return this.recipients(id).map(({ target }) => target);
  }

  async handoff(id: string, body: unknown): Promise<SentMessage> {
    const key = textField(body, 'key', 64);
    const task = textField(body, 'task', 5000);
    const note = textField(body, 'note', NOTE_MAX);
    if (!key || !task) throw badRequest('key and task are required');
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(task + note)) throw badRequest('invalid control character');
    const recipient = () => {
      const match = this.recipients(id).find(({ target }) => target.key === key);
      if (!match || match.target.blocked) throw conflict(t('Сессия изменилась или временно недоступна. Выбери получателя заново.'));
      return match.row;
    };
    const row = recipient();
    const text = [
      t('Выполни только это отдельное поручение. Основная задача остаётся в исходной сессии.'),
      task,
      note && t('Уточнение пользователя: {note}', { note }),
    ].filter(Boolean).join('\n\n');
    const sent = await this.sessions.deliver(row, text, Date.now(), [], null, {
      kind: 'handoff', sessionId: id, title: null, tab: null, task: null,
    }, recipient);
    this.sessions.broadcast(row.id);
    return sent;
  }

  private readonly sendingSuggestions = new Set<string>();

  async message(id: string, body: unknown): Promise<SentMessage | { queued: true; queue: QueuedMessage[] }> {
    const row = this.requireRow(id, true);
    const raw = isObject(body) ? body.text : undefined;
    if (raw != null && typeof raw !== 'string') throw badRequest('text must be a string');
    const text = (raw ?? '').trim();
    const images = this.uploads?.resolve(isObject(body) ? body.images : undefined) ?? [];
    if (!text && !images.length) throw badRequest('text is required');
    if (text.length > MESSAGE_MAX) throw badRequest(`text is longer than ${MESSAGE_MAX}`);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    let key: string | null = null;
    if (isObject(body) && 'suggestionFor' in body) {
      key = `${id}:${row.last_stop_at}`;
      if (this.sendingSuggestions.has(key) || !this.sessions.canSuggestReply(row, body.suggestionFor)) throw conflict('suggestion is no longer current');
      this.sendingSuggestions.add(key);
    }
    const send = async (beforePaste?: () => void) => {
      if (!key) await this.closeQuestion(row);
      const sent = await this.sessions.deliver(row, text, Date.now(), images, null, null, undefined, beforePaste);
      this.sessions.broadcast(id);
      return sent;
    };
    try {
      const mode = isObject(body) ? body.mode : undefined;
      if (!key && (mode === 'auto' || mode === 'now') && (row.agent === 'codex' || row.agent === 'claude')) {
        return await this.queue.compose(row, text, images.map((image) => image.id), mode === 'now', send);
      }
      return await send();
    } finally {
      if (key) this.sendingSuggestions.delete(key);
    }
  }

  /**
   * A plain message typed into an open AskUserQuestion dialog is lost: the dialog eats the keys.
   * Esc closes the dialog, Claude Code stops the turn and waits, then the message goes in as the next prompt.
   */
  private async closeQuestion(row: SessionRow): Promise<void> {
    const questions = row.status === 'waiting' && row.waiting_reason === 'question' ? questionsOf(row) : null;
    if (!questions || !questionOpen(await this.sessions.screen(row, QUESTION_TAIL_LINES), questions)) return;
    if (this.answering.has(row.id)) throw conflict('answer is already being sent');
    this.answering.add(row.id);
    try {
      await this.sessions.press(row, [ESC]);
      const until = Date.now() + QUESTION_CLOSE_MS;
      while (questionOpen(await this.sessions.screen(row, QUESTION_TAIL_LINES), questions)) {
        if (Date.now() >= until) throw conflict('question dialog did not close in the agterm tab');
        await new Promise((r) => setTimeout(r, QUESTION_POLL_MS));
      }
      this.sessions.update(row.id, { last_question: null });
    } finally {
      this.answering.delete(row.id);
    }
  }

  async answer(id: string, body: unknown): Promise<SentMessage> {
    const row = this.requireRow(id, true);
    if (!isObject(body)) throw badRequest('body must be an object');
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const questions = row.status === 'waiting' && row.waiting_reason === 'question' ? questionsOf(row) : null;
    if (!questions || (body.at ?? null) !== (row.last_message_at ?? null)) throw conflict('agent is no longer waiting for this question');
    const answers = parseAnswers(questions, body.answers);
    const screen = await this.sessions.screen(row, QUESTION_TAIL_LINES);
    if (!questionOpen(screen, questions)) throw conflict('question dialog is not open in the agterm tab');
    if (this.answering.has(id)) throw conflict('answer is already being sent');
    this.answering.add(id);
    try {
      const summary = answerSummary(questions, answers);
      const sent = await this.sessions.deliver(row, t('Ответ: {summary}', { summary }), Date.now(), [], answerKeys(questions, answers));
      if (sent.delivered) this.sessions.update(id, { last_question: null, last_prompt: t('Ответ на вопрос: {summary}', { summary }), last_prompt_at: Date.now(), step: null, step_at: null });
      this.sessions.broadcast(id);
      return sent;
    } finally {
      this.answering.delete(id);
    }
  }

  private readonly answering = new Set<string>();

  async compact(id: string): Promise<SentMessage> {
    const row = this.requireRow(id, true);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const sent = await this.sessions.deliver(row, '/compact');
    if (row.agent !== 'codex' && sent.delivered) this.sessions.update(id, { compacting_at: Date.now() });
    this.sessions.broadcast(id);
    return sent;
  }

  async releaseNote(id: string): Promise<SentMessage> {
    const row = this.requireRow(id, true);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const sent = await this.sessions.deliver(row, skillPrefix(row.agent) + 'release-note');
    this.sessions.broadcast(id);
    return sent;
  }

  async remoteControl(id: string): Promise<RemoteControlResult> {
    const row = this.requireRow(id, true);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    let res: RemoteControlResult;
    if (this.dialogs) res = await this.dialogs.remoteControl(row);
    else {
      const sent = await this.sessions.deliver(row, '/remote-control');
      res = { delivered: sent.delivered, error: sent.error, already: false, url: null };
    }
    this.sessions.broadcast(id);
    return res;
  }

  async stop(id: string): Promise<{ delivered: boolean; error: string | null }> {
    const row = this.requireRow(id, true);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const res = await this.sessions.interrupt(row);
    if (res.delivered) this.pipeline?.cancel(this.sessions.rootOf(id));
    this.sessions.broadcast(id);
    return res;
  }

  private cardCwd(row: CardRow): string {
    const dir = row.cwd || row.project_path;
    if (!dir || !existsSync(dir)) throw conflict('session folder not found');
    return dir;
  }

  async worktreeRoot(row: CardRow): Promise<string | null> {
    if (!row.cwd) return null;
    const r = await this.git(['rev-parse', '--show-toplevel'], row.cwd).catch(() => null);
    return (r?.code === 0 && r.stdout.trim()) || row.cwd;
  }

  private async diffBase(id: string, row: CardRow, cwd: string): Promise<string | null> {
    const board = this.tasks.cardBoard(this.sessions.rootOf(id), row.project_id)?.board;
    const target = board?.targetBranch ?? null;
    const branch = row.parent_session_id && target ? await this.git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd).then((r) => (r.code === 0 ? r.stdout.trim() : null)).catch(() => null) : null;
    return branch && branch !== target ? target : target ? (board?.base ?? null) : null;
  }

  private async projectEdits(row: CardRow) {
    const repo = row.project_path;
    if (!repo || !row.cwd || !row.transcript_path || row.cwd === repo) return null;
    const top = gitTop(row.cwd);
    if (!top || top === repo || gitCommonDir(top) !== join(repo, '.git')) return null;
    const files = await touchedFiles(row.transcript_path, Infinity).catch(() => []);
    const paths = files.flatMap(({ file, edited }) => {
      if (!edited || file.startsWith(top + '/') || !file.startsWith(repo + '/') || resolve(file) !== file || file.includes('\0')) return [];
      const path = relative(repo, file);
      return path && path !== '.git' && !path.startsWith('.git/') ? [path] : [];
    });
    return paths.length ? { repo, paths } : null;
  }

  private async projectTarget(row: CardRow, paths: (string | null | undefined)[] = []): Promise<DiffTarget> {
    const edits = await this.projectEdits(row);
    if (!edits || paths.some((p) => p != null && !edits.paths.includes(p))) throw notFound('file not edited by this session in the main checkout');
    const target = await locate(this.git, edits.repo, { scope: 'work' });
    return { ...target, scope: 'project', paths: edits.paths };
  }

  async diff(id: string, q: Pick<DiffOpts, 'scope' | 'from' | 'to'> & { since?: string | null }): Promise<CardDiff> {
    const row = this.requireRow(id, true);
    const cwd = this.cardCwd(row);
    const round = this.sinceRound(q.since);
    const project = q.scope === 'project';
    const since = round != null ? this.reviews.sinceRev(id, round, project) : null;
    const base = await this.diffBase(id, row, cwd);
    const local = project ? null : await cardDiff(this.git, cwd, { ...q, base, since });
    if (local && round != null) return { ...local, since: round };
    const edits = await this.projectEdits(row);
    if (!edits) {
      if (local) return local;
      throw notFound('no project edits for this session');
    }
    if (local && (q.scope || local.files.length)) {
      return (await hasChanges(this.git, edits.repo, edits.paths)) ? { ...local, scopes: [...local.scopes, 'project'] } : local;
    }
    const other = await cardDiff(this.git, edits.repo, { scope: 'work', paths: edits.paths, since });
    if (local && !other.files.length) return local;
    const scopes = local?.scopes ?? (await locate(this.git, cwd, { ...q, scope: 'work', base })).scopes;
    return { ...other, scope: 'project', scopes: [...scopes, 'project'], ...(round != null ? { since: round } : {}) };
  }

  async diffCommits(id: string): Promise<DiffCommits> {
    const row = this.requireRow(id, true);
    const cwd = this.cardCwd(row);
    return diffCommits(this.git, cwd, { base: await this.diffBase(id, row, cwd) });
  }

  async diffTarget(id: string, q: Pick<DiffOpts, 'scope' | 'from' | 'to'>): Promise<DiffTarget> {
    const row = this.requireRow(id, true);
    if (q.scope === 'project') {
      const target = await this.projectTarget(row);
      const diff = await cardDiff(this.git, target.cwd, { scope: 'work', paths: target.paths });
      if (!diff.files.length) throw conflict('no changes in the main checkout');
      return { ...target, paths: diff.files.map((f) => f.path) };
    }
    const cwd = this.cardCwd(row);
    return locate(this.git, cwd, { ...q, base: await this.diffBase(id, row, cwd) });
  }

  private sinceRound(raw: unknown): number | null {
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw badRequest('since must be a review round number');
    return n;
  }

  private withSince(id: string, target: DiffTarget, round: number | null): DiffTarget {
    return round == null ? target : { ...target, scope: target.paths ? 'project' : 'work', against: this.reviews.sinceRev(id, round, !!target.paths), newRev: null, range: null };
  }

  async diffFile(id: string, q: FileQuery): Promise<FileBlob> {
    const row = this.requireRow(id, true);
    const cwd = this.cardCwd(row);
    const round = this.sinceRound(q.since);
    const target = q.scope === 'project'
      ? await this.projectTarget(row, [q.path, q.oldPath])
      : await locate(this.git, cwd, { base: await this.diffBase(id, row, cwd), ...(round == null ? { scope: q.scope, from: q.from, to: q.to } : {}) });
    return cardFile(this.git, this.blob, this.withSince(id, target, round), q);
  }

  private filesOf(target: Pick<DiffTarget, 'cwd' | 'against' | 'newRev'>): SnapshotFiles {
    return {
      side: (side, path) =>
        cardFile(this.git, this.blob, target, { path, rev: side }).then(
          (f): FileLines => toLines(f.data),
          (err: unknown): FileLines => (err instanceof HttpError && err.status === 404 ? null : undefined),
        ),
    };
  }

  private async reviewTarget(id: string, row: CardRow, body: unknown, paths: string[]): Promise<DiffTarget | null> {
    const b = isObject(body) ? body : {};
    if (b.scope === 'project') return this.withSince(id, await this.projectTarget(row, paths), this.sinceRound(b.since));
    const dir = row.cwd || row.project_path;
    if (!dir || !existsSync(dir)) return null;
    const range = isObject(b.range) ? b.range : {};
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    const base = await this.diffBase(id, row, dir).catch(() => null);
    const round = (() => {
      try {
        return this.sinceRound(b.since);
      } catch {
        return null;
      }
    })();
    const target = await (round != null ? locate(this.git, dir, { base }) : locate(this.git, dir, { scope: str(b.scope), from: str(range.from), to: str(range.to), base })).catch(() => locate(this.git, dir, { base }).catch(() => null));
    if (!target || round == null) return target;
    try {
      return this.withSince(id, target, round);
    } catch {
      return target;
    }
  }

  async review(id: string, body: unknown): Promise<ReviewSent> {
    const row = this.requireRow(id, true);
    const text = reviewPrompt(body);
    const { comments, note } = parseReview(body);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const target = comments.length || (isObject(body) && body.scope === 'project') ? await this.reviewTarget(id, row, body, comments.map((c) => c.path)) : null;
    const prepared = comments.length ? await this.reviews.prepare(row.id, target?.cwd ?? null, comments, target ? this.filesOf(target) : null, target?.paths) : null;
    const sent = await this.sessions.deliver(row, this.reviewMessage(row, text, !!target?.paths));
    const round = prepared && sent.delivered ? await this.reviews.commit(prepared, note) : null;
    this.sessions.broadcast(id);
    return round != null ? { ...sent, round } : sent;
  }

  private reviewMessage(row: CardRow, text: string, project: boolean): string {
    return project && row.project_path ? t('Рабочая папка для этого диффа: {dir}', { dir: row.project_path }) + '\n\n' + text : text;
  }

  async reviewState(id: string, project = false): Promise<ReviewState> {
    const row = this.requireRow(id, true);
    const top = project ? row.project_path : row.cwd && existsSync(row.cwd) ? await this.worktreeRoot(row) : null;
    const files = top ? this.filesOf({ cwd: top, against: 'HEAD', newRev: null }) : null;
    return this.reviews.state(row.id, files ? (path) => files.side('new', path) : null, project);
  }

  async reviewQuestion(id: string, body: unknown): Promise<ReviewSent> {
    const row = this.requireRow(id, true);
    const q = parseQuestion(body);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const n = this.reviews.nextQuestion(row.id);
    const ref = `q${n}`;
    const target = await this.reviewTarget(id, row, body, [q.path]);
    const file = target ? await this.filesOf(target).side('new', q.path) : null;
    const snapshot = file ? takeSnapshot(file, q.from, q.to) : { start: q.from, before: [], lines: newLinesOf(q.code), after: [], eof: false };
    const sent = await this.sessions.deliver(row, this.reviewMessage(row, questionPrompt(ref, q, fenceOf(q.code)), !!target?.paths));
    const thread = sent.delivered ? await this.reviews.addQuestion(row.id, q, snapshot, n, Date.now(), !!target?.paths) : undefined;
    this.sessions.broadcast(id);
    return thread ? { ...sent, thread } : sent;
  }

  async reviewUserReply(id: string, threadId: number, body: unknown): Promise<ReviewSent> {
    const row = this.requireRow(id, true);
    const text = replyText(body);
    const t = this.reviews.rawThread(row.id, threadId);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const sent = await this.sessions.deliver(row, this.reviewMessage(row, userReplyPrompt(t, t.round, this.reviews.latestRound(row.id), text), !!t.project_checkout));
    const thread = sent.delivered ? this.reviews.addReply(row.id, threadId, 'user', text) : undefined;
    this.sessions.broadcast(id);
    return thread ? { ...sent, thread } : sent;
  }

  reviewClose(id: string, threadId: number, body: unknown): ReviewThread {
    const row = this.requireRow(id, true);
    const closed = !isObject(body) || body.closed !== false;
    const thread = this.reviews.close(row.id, threadId, closed);
    this.sessions.broadcast(id);
    return thread;
  }

  reviewCloseRound(id: string, n: number): number {
    const row = this.requireRow(id, true);
    this.reviews.closeRound(row.id, n);
    this.sessions.broadcast(id);
    return n;
  }

  reviewAgentReply(body: unknown): ReviewThread {
    if (!isObject(body)) throw badRequest('body must be an object');
    const text = replyText(body);
    const ref = typeof body.ref === 'string' ? body.ref : typeof body.ref === 'number' ? String(body.ref) : '';
    if (!ref) throw badRequest('ref is required: the number of the comment, like 3, or of the question, like q2');
    const round = body.round == null ? null : Number(body.round);
    if (round != null && (!Number.isInteger(round) || round < 1)) throw badRequest('round must be a positive whole number');
    const row = this.sessions.resolveRow(callerInput(body));
    if (!row) throw notFound('no card for this session');
    const ids = [...new Set([row.id, this.sessions.rootOf(row.id)])];
    const t = this.reviews.find(ids, ref, round);
    const thread = this.reviews.addReply(t.card_id, t.id, 'agent', text);
    this.sessions.broadcast(t.card_id);
    return thread;
  }

  async screen(id: string): Promise<{ text: string }> {
    const row = this.requireRow(id, true);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const lines = ((await this.sessions.screen(row)) ?? '').split('\n').map((l) => l.trimEnd());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return { text: lines.slice(-SCREEN_LINES).join('\n') };
  }

  async focusTab(id: string): Promise<{ focused: boolean; error: string | null }> {
    const row = this.requireRow(id, true);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    return this.sessions.focusTab(row);
  }

  async openDir(id: string, body: unknown): Promise<OpenResult> {
    const row = this.requireRow(id, true);
    const target = body && typeof body === 'object' ? (body as Record<string, unknown>).app : undefined;
    if (target !== 'finder' && target !== 'code' && target !== 'winc') throw badRequest('app must be finder, code or winc');
    const dir = await this.projectDir(id, row);
    if (!dir) throw conflict('project directory not found');
    try {
      await this.opener(target, dir);
      return { opened: true, dir, error: null };
    } catch (err) {
      return { opened: false, dir, error: (err as Error).message || 'open failed' };
    }
  }

  /**
   * Folder of the card's work. The agents of the card edited files in another repo (a session of
   * a docs repo works in a worktree of a code repo): that repo, its worktree of the card issue if there is one.
   * Else the worktree of the card issue among the repos the agents edited or read, then the git
   * worktree the session runs in; for a session in the main checkout, an existing worktree of the
   * board target branch or of a subtask branch; else the repo.
   */
  private async projectDir(id: string, row: CardRow): Promise<string | null> {
    const repo = row.project_path && existsSync(row.project_path) ? row.project_path : null;
    const cwd = row.cwd && existsSync(row.cwd) ? row.cwd : null;
    const out = async (args: string[], dir: string) => {
      const r = await this.git(args, dir).catch(() => null);
      return r?.code === 0 ? r.stdout.trim() : null;
    };
    const top = cwd ? await out(['rev-parse', '--show-toplevel'], cwd) : null;
    const touched = await this.touchedTops(id, out);
    const own = (t: string) => t === top || t === repo;
    const edited = touched.filter((t) => t.edited && !own(t.top)).map((t) => t.top);
    const title = this.titleOf(row).title;
    const issue = this.issueOf(row, title) ?? titleIssue(title, row.issue_id)?.id ?? null;
    if (issue) {
      const tops = [...new Set([...edited, ...touched.map((t) => t.top), ...(top ? [top] : []), ...this.knownRepos()])];
      const repos = new Set<string>();
      for (const t of tops) {
        const key = gitCommonDir(t) ?? t;
        if (repos.has(key)) continue;
        repos.add(key);
        const tree = await this.issueTree(t, issue, out);
        if (tree) return tree;
      }
    }
    if (edited.length) return edited[0];
    if (top && top !== repo && existsSync(top)) return top;
    if (repo) {
      const rootId = this.sessions.rootOf(id);
      const board = this.tasks.cardBoard(rootId, row.project_id)?.board;
      const wanted = [board?.targetBranch, ...this.tasks.cardTasks(rootId).map((t) => t.branch)].filter((b): b is string => !!b);
      if (wanted.length) {
        const trees = parseWorktrees((await out(['worktree', 'list', '--porcelain'], repo)) ?? '').filter((t) => t.path !== repo && existsSync(t.path));
        for (const b of wanted) {
          const tree = trees.find((t) => t.branch === b);
          if (tree) return tree.path;
        }
      }
    }
    return repo ?? cwd;
  }

  /**
   * One checkout of each git repo the sessions on the board ran in, the latest first. A child agent
   * that works in a worktree of another repo may send no hooks: the card of such a session finds
   * the worktree of its issue through the sessions of that repo seen before.
   */
  private knownRepos(): string[] {
    const rows = this.db.prepare('SELECT cwd FROM sessions WHERE cwd IS NOT NULL AND cwd != \'\' GROUP BY cwd ORDER BY MAX(last_event_at) DESC LIMIT ?').all(KNOWN_CWDS) as { cwd: string }[];
    const seen = new Map<string, string>();
    for (const { cwd } of rows) {
      if (seen.size >= KNOWN_REPOS) break;
      const top = gitTop(cwd);
      const key = top && gitCommonDir(top);
      if (top && key && !seen.has(key)) seen.set(key, top);
    }
    return [...seen.values()];
  }

  /** Git roots of the files the agents of the card wrote or read, the latest touch first. */
  private async touchedTops(id: string, out: (args: string[], dir: string) => Promise<string | null>): Promise<{ top: string; edited: boolean }[]> {
    const files: TouchedFile[] = [];
    for (const sid of this.family(this.sessions.rootOf(id))) {
      const path = this.sessions.row(sid)?.transcript_path;
      if (path) files.push(...(await touchedFiles(path)));
    }
    files.sort((a, b) => b.at - a.at);
    const byDir = new Map<string, string | null>();
    const tops = new Map<string, boolean>();
    for (const f of files) {
      let dir = dirname(f.file);
      while (dir !== '/' && !existsSync(dir)) dir = dirname(dir);
      if (dir === '/') continue;
      if (!byDir.has(dir)) {
        if (byDir.size >= TOUCHED_DIRS) continue;
        byDir.set(dir, await out(['rev-parse', '--show-toplevel'], dir));
      }
      const t = byDir.get(dir);
      if (t && existsSync(t)) tops.set(t, (tops.get(t) ?? false) || f.edited);
    }
    return [...tops].map(([top, edited]) => ({ top, edited }));
  }

  /**
   * Worktree of the repo of `top` that names the issue: in its folder and branch, then in its folder,
   * then in its branch (two worktrees may sit on one branch). `top` itself wins a tie.
   */
  private async issueTree(top: string, issue: string, out: (args: string[], dir: string) => Promise<string | null>): Promise<string | null> {
    const id = issue.toUpperCase();
    const score = (branch: string | null, path: string) => (issueFromBranch(basename(path)) === id ? 2 : 0) + (issueFromBranch(branch) === id ? 1 : 0);
    const trees = parseWorktrees((await out(['worktree', 'list', '--porcelain'], top)) ?? '').filter((t) => existsSync(t.path));
    if (!trees.some((t) => t.path === top)) trees.unshift({ path: top, branch: await out(['rev-parse', '--abbrev-ref', 'HEAD'], top), head: null });
    trees.sort((a, b) => Number(b.path === top) - Number(a.path === top));
    let best: { path: string; score: number } | null = null;
    for (const t of trees) {
      const n = score(t.branch, t.path);
      if (n > (best?.score ?? 0)) best = { path: t.path, score: n };
    }
    return best?.path ?? null;
  }

  async closeTab(id: string): Promise<{ closed: boolean; error: string | null }> {
    const row = this.requireRow(id, true);
    if (!this.sessions.ownsTab(row)) throw conflict('card is not reachable in agterm');
    const res = await this.sessions.closeTab(row);
    if (res.closed) {
      for (const r of this.openTabs(this.family(id))) if (r.agterm_session_id !== row.agterm_session_id) await this.sessions.closeTab(r);
    }
    this.sessions.broadcast(id);
    return res;
  }

  private family(id: string): string[] {
    const ids = [id];
    for (let i = 0; i < ids.length; i++) {
      const kids = this.db.prepare('SELECT id FROM sessions WHERE parent_session_id = ?').all(ids[i]) as { id: string }[];
      for (const k of kids) if (!ids.includes(k.id)) ids.push(k.id);
    }
    return ids;
  }

  private openTabs(ids: string[]): SessionRow[] {
    const tabs = new Map<string, SessionRow>();
    for (const sid of ids) {
      const r = this.sessions.row(sid);
      if (r?.agterm_session_id && this.sessions.ownsTab(r) && !tabs.has(r.agterm_session_id)) tabs.set(r.agterm_session_id, r);
    }
    return [...tabs.values()];
  }

  async action(id: string, body: unknown): Promise<SentMessage> {
    const row = this.requireRow(id, true);
    const text = actionCommand(body, row.agent);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const sent = await this.sessions.deliver(row, text);
    this.sessions.broadcast(id);
    return sent;
  }

  async commit(id: string, body: unknown): Promise<SentMessage> {
    const row = this.requireRow(id, true);
    const text = commitPrompt(body);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    const sent = await this.sessions.deliver(row, text);
    this.sessions.broadcast(id);
    return sent;
  }

  async kb(id: string, body: unknown, now = Date.now()): Promise<SentMessage> {
    const configured = this.home?.kbPrompt;
    if (!configured) throw conflict('the knowledge base button is off: set kb.prompt in config.json');
    const row = this.requireRow(id, true);
    const text = kbPrompt(body, configured);
    if (!this.sessions.canMessage(row)) throw conflict('card is not reachable in agterm');
    this.sessions.update(row.id, { kb_requested_at: now });
    const sent = await this.sessions.deliver(row, text, now);
    if (!sent.delivered) this.sessions.update(row.id, { kb_requested_at: row.kb_requested_at ?? null });
    this.sessions.broadcast(id);
    return sent;
  }

  async resume(id: string): Promise<{ agtermSessionId: string; reused: boolean }> {
    const row = this.requireRow(id, true);
    if (!row.transcript_path) throw conflict('session has no transcript to resume');
    return this.sessions.resume(row);
  }

  voteTasks(voteId: string, body: unknown, now = Date.now()): CardTask[] {
    const vote = this.votes.require(voteId);
    if (vote.status !== 'answered' || !vote.answer) throw conflict('vote is not answered');
    if (!vote.sessionId) throw conflict('vote has no card');
    const cardId = this.sessions.rootOf(vote.sessionId);
    const row = this.cardRow(cardId);
    if (!row) throw conflict('vote has no card');
    const decision = isObject(body) && typeof body.decision === 'string' && body.decision ? body.decision : 'approve';
    const group = vote.answer[decision];
    const rows = Array.isArray(group) ? group : [];
    const titles = new Map(vote.config.items.map((it) => [String(it.id), it.title]));
    const items = rows
      .filter(isObject)
      .filter((r) => r.id != null && r.id !== '')
      .map((r) => ({
        extId: String(r.id),
        title: (typeof r.title === 'string' && r.title) || titles.get(String(r.id)) || String(r.id),
        note: typeof r.comment === 'string' && r.comment.trim() ? r.comment.trim() : null,
      }));
    const projectId = row.project_id ?? vote.projectId;
    if (projectId == null) throw conflict('card has no project');
    const tasks = this.tasks.upsertMany(cardId, projectId, items, now);
    const live = this.descendants(cardId).filter((c) => isLiveChild(c, now));
    return tasks.map((t) => ({ ...t, liveChildren: live.filter((c) => c.task_ext_id === t.extId).length }));
  }
}

/** Folder with `.git` at or above `dir`, found without git. */
function gitTop(dir: string): string | null {
  for (let d = dir; d && d !== '/'; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
  }
  return null;
}

/** Common git dir of the checkout at `top`: the same for the main checkout and all its worktrees. */
function gitCommonDir(top: string): string | null {
  const dotGit = join(top, '.git');
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!m) return null;
    const gitdir = resolve(top, m[1].trim());
    const at = gitdir.indexOf('/.git/worktrees/');
    return at >= 0 ? gitdir.slice(0, at + 5) : gitdir;
  } catch {
    return null;
  }
}
