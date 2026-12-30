export type SessionStatus = 'active' | 'waiting' | 'idle' | 'ended';
export type SessionKind = 'claude' | 'agterm';

export interface Project {
  id: number;
  path: string;
  name: string;
}

export interface ProjectSummary extends Project {
  sessions: number;
  liveSessions: number;
  unread: number;
  hasBoard: boolean;
  openVotes: number;
}

export interface Session {
  id: string;
  kind: SessionKind;
  agent: string;
  projectId: number | null;
  projectName: string | null;
  projectPath: string | null;
  cwd: string;
  title: string | null;
  agtermSessionId: string | null;
  agtermPane: string | null;
  agtermTabName: string | null;
  status: SessionStatus;
  waitingReason: string | null;
  lastMessage: string | null;
  unread: number;
  canMessage: boolean;
  openVotes: number;
  startedAt: number;
  lastEventAt: number;
  endedAt: number | null;
}

export interface TranscriptEntry {
  role: 'user' | 'assistant';
  text: string;
  ts: string | null;
}

export interface MessageOrigin {
  kind: 'child' | 'parent' | 'handoff';
  sessionId: string;
  task: string | null;
  title: string | null;
  tab: string | null;
}

export interface QueuedMessage {
  id: number;
  text: string;
  images: string[];
  state: 'waiting' | 'paused' | 'sending' | 'failed';
  error: string | null;
}

export type QueueAction = 'up' | 'down' | 'pause' | 'save' | 'remove' | 'send';

export interface SentMessage {
  id: number;
  sessionId: string;
  text: string;
  delivered: boolean;
  error: string | null;
  createdAt: number;
  images: string[];
  origin?: MessageOrigin | null;
}

export interface RemoteControlResult {
  delivered: boolean;
  error: string | null;
  already: boolean;
  url: string | null;
}

export interface UploadResult {
  id: string;
  size: number;
  mime: string;
}

export interface StopResult {
  delivered: boolean;
  error: string | null;
}

export interface FocusResult {
  focused: boolean;
  error: string | null;
}

export type OpenDirTarget = 'finder' | 'code' | 'winc';

export interface OpenResult {
  opened: boolean;
  dir: string;
  error: string | null;
}

export interface SlashCommand {
  name: string;
  description: string;
  source: 'skill' | 'command' | 'plugin' | 'builtin';
  origin: string | null;
  hint?: string;
  args?: SlashArg[];
}

export interface SlashArg {
  flag: string;
  usage: string;
  description: string;
  group?: number;
}

export interface OpenFileResult {
  opened: boolean;
  path: string;
  line: number | null;
  error: string | null;
}

export interface CloseResult {
  closed: boolean;
  error: string | null;
}

export type TaskState = 'todo' | 'in_progress' | 'review' | 'fixing' | 'testing' | 'waiting' | 'blocked' | 'done';
export type CheckValue = boolean | string | null;
export type ListItem = string | { id?: string; title: string };

export interface Task {
  id: number;
  projectId: number;
  extId: string;
  title: string;
  state: TaskState;
  branch: string | null;
  browser: CheckValue;
  browserNote: string | null;
  agReview: CheckValue;
  reviewNote: string | null;
  agent: string | null;
  note: string | null;
  sessionId: string | null;
  autoclose: boolean;
  position: number;
  updatedAt: number;
}

export interface TaskBoard {
  projectId: number;
  title: string;
  targetBranch: string | null;
  base: string;
  later: ListItem[];
  rejected: ListItem[];
  notes: string[];
  updatedAt: number;
}

export interface BranchInfo {
  exists: boolean;
  head?: string;
  merged?: boolean;
  mergedAt?: number;
  mergedInto?: string;
  repo?: string;
}

export interface BoardGit {
  repo: string;
  currentBranch: string | null;
  targetHead: string | null;
  targetCount: number | null;
  pushState: string | null;
  log: { hash: string; subject: string; at: number; url?: string }[];
  logScope: 'target' | 'session' | null;
  logBranch: string | null;
  branches: Record<string, BranchInfo>;
  worktrees: { path: string; branch: string | null; head: string | null }[];
  behind: { base: string; count: number } | null;
}

export interface BoardResponse {
  project: Project;
  board: TaskBoard | null;
  tasks: Task[];
  git: BoardGit | null;
}

export interface VoteOption {
  key: string;
  label: string;
  body?: string;
}

export interface VoteTag {
  text: string;
  tone?: 'critical' | 'high' | 'med' | 'low' | 'muted' | 'ok';
}

export interface VoteItem {
  id: string;
  title: string;
  body?: string;
  section?: string;
  group?: string;
  tags?: (string | VoteTag)[];
  done?: boolean;
  options?: VoteOption[];
  placeholder?: string;
}

export interface VoteConfig {
  title: string;
  source?: string;
  intro?: string;
  storage_key?: string;
  decisions?: VoteOption[];
  comment_placeholder?: string;
  items: VoteItem[];
}

export interface VoteAnswerRow {
  id: string;
  title: string;
  comment?: string;
}

export type VoteAnswer = {
  title: string;
  source?: string;
  exported_at: string;
  counts: Record<string, number>;
  comment_only: VoteAnswerRow[];
} & Record<string, unknown>;

export type VoteStatus = 'open' | 'answered' | 'closed';

export interface VoteSummary {
  id: string;
  title: string;
  status: VoteStatus;
  sessionId: string | null;
  projectId: number | null;
  projectName: string | null;
  items: number;
  createdAt: number;
  answeredAt: number | null;
}

export interface Vote extends VoteSummary {
  config: VoteConfig;
  answer: VoteAnswer | null;
}

export type StreamEvent =
  | { type: 'hello'; serverTime: number }
  | { type: 'session.updated'; session: Session }
  | { type: 'session.removed'; id: string }
  | { type: 'task.updated'; projectId: number }
  | { type: 'vote.updated'; vote: VoteSummary }
  | { type: 'vote.removed'; id: string; sessionId: string | null }
  | { type: 'backlog.updated'; items: BacklogItem[] }
  | { type: 'message.sent'; message: SentMessage }
  | { type: 'card.updated'; card: Card }
  | { type: 'card.removed'; id: string }
  | { type: 'home.updated'; home: HomeBoard };

export interface HomeColumn {
  id: number;
  name: string;
  position: number;
  cwd: string | null;
  paths: string[];
  match: string[];
  hidden: boolean;
  fallback: boolean;
  pipeline: PipelineKind[];
}

export type PipelineKind = 'review' | 'test';
export type PipelineStepState = 'pending' | 'running' | 'ok' | 'fail' | 'done' | 'skipped';

export interface CardPipeline {
  status: 'running' | 'done' | 'cancelled';
  steps: { kind: PipelineKind; state: PipelineStepState }[];
  startedAt: number;
  finishedAt: number | null;
}

export interface HomeBoard {
  title: string;
  start: boolean;
  columns: HomeColumn[];
  allHidden: boolean;
  artifactsEnabled: boolean;
  cards: Record<string, number>;
  checks: Record<PipelineKind, string>;
  tickets: Record<string, string>;
  /** Columns whose sessions are asked to update the knowledge base before the tab closes. Empty when `kbPrompt` is null. */
  kbColumns: string[];
  /** Prompt of the "update the knowledge base" button (`kb.prompt` in config.json). Null: the feature is off. */
  kbPrompt: string | null;
  /** True when the `youtrack` block of config.json is filled in: the YouTrack board link and shortcut are shown. */
  youtrack: boolean;
}

export type LaunchAgent = 'claude' | 'codex' | 'kilo';

export interface LaunchModel {
  id: string;
  label: string;
}

export interface LaunchAgentOptions {
  models: LaunchModel[];
  efforts: string[];
  /** Model the forms preselect. Null with `cliDefault`: the agent starts with no model and no effort flags. */
  model: string | null;
  /** Effort the forms preselect next to a model picked by hand. */
  effort: string | null;
  /** The agent can start with the defaults of its own CLI: the forms show the "CLI default" choice. */
  cliDefault: boolean;
}

export interface YtColumn {
  name: string;
  states: string[];
  resolved: boolean;
}

export interface YtIssue {
  id: string;
  summary: string;
  state: string | null;
  priority: string | null;
  project: string | null;
  url: string;
  updated: number | null;
  description?: string | null;
}

export interface YtBoard {
  configured: boolean;
  columns: YtColumn[];
  issues: YtIssue[];
  fetchedAt: number | null;
}

export interface LaunchOptions {
  dirs: string[];
  defaults: { cwd: string; agent: LaunchAgent; model: string | null; effort: string | null };
  agents: Record<LaunchAgent, LaunchAgentOptions>;
  agterm: boolean;
  pickRoots: string[];
  templates: LaunchTemplate[];
}

export interface LaunchTemplate {
  id: number;
  columnId: number | null;
  name: string;
  prompt: string;
  agent: LaunchAgent | null;
  model: string | null;
  effort: string | null;
  worktree: boolean;
  autoRun: boolean;
}

export interface LaunchTemplateRequest {
  name: string;
  prompt?: string;
  agent?: LaunchAgent | null;
  model?: string | null;
  effort?: string | null;
  worktree?: boolean;
  columnId?: number | null;
  autoRun?: boolean;
}

export interface LaunchPickResult {
  path: string | null;
}

export interface LaunchRequest {
  cwd: string;
  agent: LaunchAgent;
  /** No model: claude and codex start with the defaults of their own CLI. Kilo needs one. */
  model?: string;
  effort?: string;
  name?: string;
  prompt?: string;
  images?: string[];
  columnId?: number;
  worktree?: boolean;
  branch?: string;
  autoRun?: boolean;
}

export interface LaunchResult {
  agtermSessionId: string;
  routedFrom?: string;
  cwd: string;
  agent: LaunchAgent;
  model: string | null;
  effort: string | null;
  name: string;
  command: string;
  worktree?: { path: string; branch: string };
}

export interface SubtaskBrief {
  context: string;
  source: 'summary' | 'fallback';
  cachedAt: number | null;
}

export interface SubtaskRequest {
  title: string;
  task?: string;
  context?: string;
  agent: LaunchAgent;
  model?: string;
  effort?: string;
  autoclose?: boolean;
  review?: boolean;
  images?: string[];
  kind?: 'task' | 'question';
  autoRun?: boolean;
}

export interface SubtaskResult {
  task: CardTask;
  launch: LaunchResult;
}

export type Stage = 'planning' | 'working' | 'testing' | 'review' | 'done';
export type Activity = 'attention' | 'running' | 'idle' | 'ended';
export type AttentionReason = 'question' | 'plan' | 'permission' | 'blocked' | 'vote' | 'answered';
export type ChildRole = 'testing' | 'review' | 'worker';

export interface CardChild {
  id: string;
  role: ChildRole | null;
  taskExtId: string | null;
  status: SessionStatus;
  agent: string;
  agtermTabName: string | null;
  canMessage: boolean;
  lastEventAt: number;
}

export interface Card {
  id: string;
  agent: string;
  projectId: number | null;
  projectName: string | null;
  projectPath: string | null;
  cwd: string;
  branch: string | null;
  issueId: string | null;
  agtermSessionId: string | null;
  agtermTabName: string | null;
  title: string;
  titleSource: 'user' | 'agent' | 'summary' | 'session' | 'prompt' | 'tab' | 'none';
  emoji: string | null;
  summary: string | null;
  summarySource: 'agent' | 'summary' | null;
  summaryAt: number | null;
  stage: Stage;
  stageSource: 'auto' | 'agent' | 'summary' | 'child';
  activity: Activity;
  busy: boolean;
  queue?: QueuedMessage[];
  waitingForInput?: boolean;
  attention: AttentionReason | null;
  dialog: TerminalDialog | null;
  suggestion: string | null;
  tasks: { total: number; done: number; active: number };
  openVotes: number;
  pendingVotes: Record<string, number>;
  activeChildren: number;
  childRoles: ChildRole[];
  hidden: boolean;
  pinnedAt: number | null;
  canMessage: boolean;
  tabOpen: boolean;
  canCompact: boolean;
  contextTokens: number | null;
  contextWindow: number | null;
  contextCompactedAt: number | null;
  contextModel: string | null;
  contextCompacted: boolean;
  compacting: boolean;
  prompt: string | null;
  promptAt: number | null;
  kbRequestedAt: number | null;
  kbUpdatedAt: number | null;
  step: string | null;
  stepAt: number | null;
  ask: string | null;
  childAsk: ChildAsk | null;
  pipeline: CardPipeline | null;
  loop: { text: string; count: number } | null;
  stoppedAt: number | null;
  startedAt: number;
  lastEventAt: number;
  endedAt: number | null;
}

export const HANDOFF_QUOTE_LIMIT = 20_000;

export interface HandoffTarget {
  pane: string;
  tab: string | null;
  role: ChildRole | null;
  id: string;
  key: string;
  title: string;
  project: string;
  agent: string;
  busy: boolean;
  blocked: boolean;
}

export interface CardTask extends Task {
  liveChildren: number;
}

export type CardMessageKind = 'answer' | 'question' | 'plan' | 'permission';

export interface TerminalDialog {
  text: string;
  options: string[];
  selected: number;
  numbered: boolean;
}

export interface DialogChoice {
  option: number;
  text: string;
}

export interface AgentQuestionOption {
  label: string;
  description?: string;
  preview?: string;
}

export interface AgentQuestion {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: AgentQuestionOption[];
}

export type QuestionAnswer = { picks: number[] } | { text: string };

export interface QuestionAnswerRequest {
  at: number | null;
  answers: QuestionAnswer[];
}

export interface CardLastMessage {
  text: string;
  at: number | null;
  kind: CardMessageKind;
  questions?: AgentQuestion[];
}

export type ChatUserVia = 'answer' | 'command' | 'bash';

export type ChatItem =
  | { i: number; kind: 'user'; text: string; ts: string | null; via?: ChatUserVia; images?: number; line?: number; from?: MessageOrigin }
  | { i: number; kind: 'assistant'; text: string; ts: string | null }
  | { i: number; kind: 'tools'; ts: string | null; tools: { name: string; count: number }[] }
  | { i: number; kind: 'question'; ts: string | null; questions: AgentQuestion[] }
  | { i: number; kind: 'plan'; ts: string | null; text: string }
  | { i: number; kind: 'note'; ts: string | null; text: string };

export interface ChatPage {
  items: ChatItem[];
  total: number;
}

export interface CardPaneLink {
  id: string;
  title: string;
  agtermTabName: string | null;
}

export interface CardDetail extends Card {
  chat: boolean;
  chatThread?: string;
  resumable: boolean;
  parentId: string | null;
  parentTitle: string | null;
  // The same claude session also runs in another agterm pane: the pane card links to the session card and back.
  duplicateOf: CardPaneLink | null;
  duplicates: CardPaneLink[];
  lastMessage: CardLastMessage | null;
  sent: SentMessage[];
  taskList: CardTask[];
  votes: VoteSummary[];
  children: CardChild[];
  board: TaskBoard | null;
  git: BoardGit | null;
  shots: CardShot[];
  /** Files and links the agents of the card made: documents, pages, slides. Newest first. */
  artifacts: CardArtifact[];
  /** YouTrack base URL: the title links its issue id to `${ytBase}/issue/<id>`. */
  ytBase: string;
  /** Pull request of the card branch on GitHub, found with gh. */
  pr: PullRequestRef | null;
  terminal: CardTerminal | null;
}

export interface CardTerminal {
  cwd: string;
  createdAt: number;
  alive: boolean;
}

export interface ChildAsk {
  id: string;
  childId: string;
  taskExtId: string | null;
  taskTitle: string | null;
  text: string;
  options: string[];
  note: string | null;
  state: 'asked' | 'escalated' | 'answered' | 'cancelled';
  askedAt: number;
  escalatedAt: number | null;
}

export type ShotPhase = 'before' | 'after';

export interface CardShot {
  id: string;
  taskExtId: string | null;
  label: string;
  phase: ShotPhase;
  createdAt: number;
  url: string;
}

/** markdown opens in the board, browser in a new tab, desktop in its Mac app, link is a URL. */
export type ArtifactKind = 'markdown' | 'browser' | 'desktop' | 'link';

export interface CardArtifact {
  id: string;
  name: string;
  path: string | null;
  url: string | null;
  kind: ArtifactKind;
  ext: string;
  missing: boolean;
  createdAt: number;
  updatedAt: number;
  /** The file served by the board, null for a link. */
  file: string | null;
}

export interface PullRequestRef {
  number: number;
  url: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
}

export type DiffScope = 'work' | 'branch' | 'commits' | 'project';

export interface DiffLine {
  type: 'ctx' | 'add' | 'del';
  old: number | null;
  new: number | null;
  text: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  untracked: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  truncated: boolean;
}

export interface DiffCommit {
  sha: string;
  short: string;
  title: string;
  author: string;
  time: number;
  additions: number;
  deletions: number;
}

export interface DiffCommits {
  base: string | null;
  commits: DiffCommit[];
  truncated: boolean;
}

export interface CardDiff {
  scope: DiffScope;
  scopes: DiffScope[];
  range?: { from: string; to: string };
  cwd: string;
  branch: string | null;
  base: string | null;
  files: DiffFile[];
  additions: number;
  deletions: number;
  truncated: boolean;
  since?: number;
}

export interface ReviewComment {
  path: string;
  line: number | null;
  from?: number;
  side: 'old' | 'new';
  code?: string;
  suggestion?: string;
  text: string;
}

export interface ReviewRequest {
  comments: ReviewComment[];
  note?: string;
  scope?: DiffScope;
  range?: { from: string; to: string };
  since?: number;
}

export type ReviewMark = 'changed' | 'untouched' | 'gone';

export interface ReviewReply {
  id: number;
  author: 'agent' | 'user';
  text: string;
  createdAt: number;
}

export interface ReviewThread {
  id: number;
  kind: 'comment' | 'question';
  round: number | null;
  n: number;
  ref: string;
  path: string;
  line: number | null;
  from?: number;
  side: 'old' | 'new';
  code?: string;
  suggestion?: string;
  text: string;
  mark: ReviewMark | null;
  at: { from: number; line: number } | null;
  closed: boolean;
  replies: ReviewReply[];
  createdAt: number;
}

export interface ReviewRound {
  n: number;
  note: string | null;
  createdAt: number;
  since: boolean;
  threads: ReviewThread[];
}

export interface ReviewState {
  rounds: ReviewRound[];
  questions: ReviewThread[];
}

export interface ReviewQuestionRequest {
  path: string;
  from: number;
  to: number;
  code: string;
  text: string;
  scope?: DiffScope;
  range?: { from: string; to: string };
  since?: number;
}

export type ReviewSent = SentMessage & { round?: number; thread?: ReviewThread };

export interface JournalSession {
  id: string;
  title: string;
  prompts: number;
  answers: number;
  firstAt: number;
  lastAt: number;
  ended: boolean;
}

export interface JournalCommit {
  hash: string;
  subject: string;
  author: string;
  at: number;
  url?: string;
}

export interface JournalVote {
  id: string;
  title: string;
  answeredAt: number;
  counts: Record<string, number>;
}

export interface JournalTask {
  cardId: string | null;
  extId: string;
  title: string;
  doneAt: number;
}

export interface JournalProject {
  projectId: number | null;
  name: string;
  path: string | null;
  sessions: JournalSession[];
  commits: JournalCommit[];
  votes: JournalVote[];
  tasks: JournalTask[];
}

export interface Journal {
  from: number;
  to: number;
  projects: JournalProject[];
  totals: { sessions: number; prompts: number; commits: number; votes: number; tasks: number };
}

export interface BacklogItem {
  id: string;
  title: string;
  prompt: string;
  cwd: string;
  projectPath: string | null;
  sourceId: string | null;
  sourceTitle: string | null;
  state: 'open' | 'launched';
  cardId: string | null;
  createdAt: number;
  updatedAt: number;
  autoRun: boolean;
}

export type PrereviewSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface PrereviewItem {
  id: string;
  path: string;
  line: number | null;
  from?: number;
  side: 'old' | 'new';
  severity: PrereviewSeverity;
  text: string;
}

export interface PrereviewStatus {
  state: 'idle' | 'running' | 'done' | 'error';
  scope: DiffScope | null;
  range: { from: string; to: string } | null;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  count: number;
  dropped: number;
  items: PrereviewItem[];
}
