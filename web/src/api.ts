import type { ChildAsk, BacklogItem, Card, CardDetail, CardTerminal, CardDiff, ChatPage, DiffCommits, DiffScope, Journal, LaunchTemplate, LaunchTemplateRequest, PrereviewStatus, ReviewQuestionRequest, ReviewRequest, ReviewSent, ReviewState, ReviewThread, DialogChoice, LaunchOptions, LaunchPickResult, LaunchRequest, LaunchResult, QuestionAnswerRequest, RemoteControlResult, SubtaskBrief, SubtaskRequest, SubtaskResult, SentMessage, StopResult, UploadResult, CloseResult, FocusResult, HomeBoard, HomeColumn, OpenDirTarget, OpenResult, OpenFileResult, SlashCommand, Vote, VoteAnswer, VoteSummary, YtBoard, YtIssue } from '../../shared/types.ts';

import type { HandoffTarget, QueueAction, QueuedMessage } from '../../shared/types.ts';

export type CardActionKind = 'review' | 'test';
export type CardActionAgents = 'claude' | 'codex' | 'both';
export type CardActionScope = 'auto' | 'raw' | 'branch' | 'commit';

export interface CardActionRequest {
  action: CardActionKind;
  agents: CardActionAgents;
  scope?: CardActionScope;
  ios?: boolean;
  note?: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  if (!res.ok) {
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body && body.error) message = body.error;
    } catch {
      message = res.statusText || `HTTP ${res.status}`;
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return req<T>(path, {
    method: 'POST',
    signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export interface AwakeState {
  available: boolean;
  on: boolean;
  until: string | null;
  remainingMs: number | null;
}

export interface PushState {
  available: boolean;
  on: boolean;
  switchable: boolean;
}

const enc = encodeURIComponent;

export const api = {
  cards: (all: boolean) => req<Card[]>(all ? '/cards?all=1' : '/cards'),
  card: (id: string) => req<CardDetail>(`/cards/${enc(id)}`),
  handoffTargets: (id: string) => req<HandoffTarget[]>(`/cards/${enc(id)}/handoff-targets`),
  handoffDraft: (id: string, quote: string, signal: AbortSignal) => post<{ task: string; generated: boolean }>(`/cards/${enc(id)}/handoff-draft`, { quote }, signal),
  handoff: (id: string, key: string, task: string, note: string) => post<SentMessage>(`/cards/${enc(id)}/handoff`, { key, task, note }),
  chat: (id: string, q: { before?: number; from?: number; limit?: number }) =>
    req<ChatPage>(`/sessions/${enc(id)}/chat?${new URLSearchParams(Object.entries(q).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))}`),
  commands: (id: string) => req<SlashCommand[]>(`/sessions/${enc(id)}/commands`),
  dirCommands: (cwd: string, agent: string) => req<SlashCommand[]>(`/commands?cwd=${enc(cwd)}&agent=${enc(agent)}`),
  openFile: (id: string, path: string, line: number | null, root?: 'worktree') => post<OpenFileResult>(`/sessions/${enc(id)}/open-file`, { path, ...(line ? { line } : {}), ...(root ? { root } : {}) }),
  seen: (id: string, votes?: Card['pendingVotes']) => post<Card>(`/cards/${enc(id)}/seen`, votes && { votes }),
  hide: (id: string, hidden: boolean) => post<Card>(`/cards/${enc(id)}/hide`, { hidden }),
  deleteCard: (id: string) => req<{ removed: string[] }>(`/cards/${enc(id)}`, { method: 'DELETE' }),
  pin: (id: string, pinned: boolean) => post<Card>(`/cards/${enc(id)}/pin`, { pinned }),
  rename: (id: string, title: string | null) => post<Card>(`/cards/${enc(id)}/title`, { title }),
  magicTitle: (id: string) => post<Card>(`/cards/${enc(id)}/magic-title`),
  answerQuestion: (id: string, body: QuestionAnswerRequest) => post<SentMessage>(`/cards/${enc(id)}/answer`, body),
  dialog: (id: string, body: DialogChoice) => post<{ delivered: boolean; error: string | null }>(`/cards/${enc(id)}/dialog`, body),
  suggestion: (id: string, stoppedAt: number, signal: AbortSignal) => post<{ suggestion: string | null }>(`/cards/${enc(id)}/suggestion`, { stoppedAt }, signal),
  compose: (id: string, text: string, images: string[], mode: 'auto' | 'now', suggestionFor?: number) =>
    post<SentMessage | { queued: true; queue: QueuedMessage[] }>(`/cards/${enc(id)}/message`, { text, images, mode, suggestionFor }),
  changeQueue: (id: string, item: number, action: QueueAction, text?: string, original?: string) =>
    post<QueuedMessage[]>(`/cards/${enc(id)}/queue/${item}`, { action, text, original }),
  message: (id: string, text: string, images: string[] = [], suggestionFor?: number) =>
    post<SentMessage>(`/cards/${enc(id)}/message`, { text, images: images.length ? images : undefined, suggestionFor }),
  upload: (file: Blob) => req<UploadResult>('/uploads', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file }),
  action: (id: string, body: CardActionRequest) => post<SentMessage>(`/cards/${enc(id)}/action`, body),
  commit: (id: string, message: string, push: boolean) => post<SentMessage>(`/cards/${enc(id)}/commit`, message ? { message, push } : { push }),
  kb: (id: string, prompt: string) => post<SentMessage>(`/cards/${enc(id)}/kb`, prompt ? { prompt } : {}),
  resume: (id: string) => post<{ agtermSessionId: string; reused: boolean }>(`/cards/${enc(id)}/resume`),
  stop: (id: string) => post<StopResult>(`/cards/${enc(id)}/stop`),
  screen: (id: string) => req<{ text: string }>(`/cards/${enc(id)}/screen`),
  terminalOpen: (id: string) => post<CardTerminal>(`/cards/${enc(id)}/terminal`),
  terminalClose: (id: string) => req<void>(`/cards/${enc(id)}/terminal`, { method: 'DELETE' }),
  terminalScreen: (id: string) => req<{ text: string }>(`/cards/${enc(id)}/terminal/screen`),
  terminalRun: (id: string, text: string) => post<void>(`/cards/${enc(id)}/terminal/run`, { text }),
  terminalInterrupt: (id: string) => post<void>(`/cards/${enc(id)}/terminal/interrupt`),
  terminalFocus: (id: string) => post<void>(`/cards/${enc(id)}/terminal/focus`),
  focusTab: (id: string) => post<FocusResult>(`/cards/${enc(id)}/focus`),
  openDir: (id: string, app: OpenDirTarget) => post<OpenResult>(`/cards/${enc(id)}/open`, { app }),
  closeTab: (id: string) => post<CloseResult>(`/cards/${enc(id)}/close`),
  remoteControl: (id: string) => post<RemoteControlResult>(`/cards/${enc(id)}/remote-control`),
  compact: (id: string) => post<SentMessage>(`/cards/${enc(id)}/compact`),
  releaseNote: (id: string) => post<SentMessage>(`/cards/${enc(id)}/release-note`),
  brief: (id: string, fresh = false) => post<SubtaskBrief>(`/cards/${enc(id)}/brief`, fresh ? { fresh: true } : undefined),
  subtask: (id: string, body: SubtaskRequest) => post<SubtaskResult>(`/cards/${enc(id)}/subtasks`, body),
  launchOptions: () => req<LaunchOptions>('/launch/options'),
  speech: async (text: string, signal: AbortSignal) => {
    const res = await fetch('/api/speech', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null))?.error ?? 'speech failed');
    if (!res.headers.get('content-type')?.startsWith('audio/')) throw new ApiError(502, 'invalid audio');
    return res.blob();
  },
  health: () => req<{ editor?: string | null; winc?: boolean; voice?: boolean; speech?: boolean; magicTitle?: boolean }>('/health'),
  push: () => req<PushState>('/push'),
  awake: () => req<AwakeState>('/awake'),
  setAwake: (on: boolean, minutes: number | null = null) => req<AwakeState>('/awake', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on, minutes }) }),
  setPush: (on: boolean) => req<PushState>('/push', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) }),
  transcribe: (audio: Blob, signal?: AbortSignal) => req<{ text: string; ms: number }>('/transcribe', { method: 'POST', headers: { 'Content-Type': audio.type || 'application/octet-stream' }, body: audio, signal }),
  pickDir: (root: string) => post<LaunchPickResult>('/launch/pick', { root }),
  launch: (body: LaunchRequest) => post<LaunchResult>('/launch', body),
  ytBoard: (refresh = false) => req<YtBoard>(refresh ? '/yt/board?refresh=1' : '/yt/board'),
  ytIssue: (id: string) => req<YtIssue>(`/yt/issues/${enc(id)}`),
  ytMove: (id: string, column: string) => post<YtIssue>(`/yt/issues/${enc(id)}/move`, { column }),
  ytLaunch: (id: string) => post<LaunchResult>(`/yt/issues/${enc(id)}/launch`),
  saveTemplate: (body: LaunchTemplateRequest) => post<LaunchTemplate[]>('/launch/templates', body),
  deleteTemplate: (id: number) => req<LaunchTemplate[]>(`/launch/templates/${id}`, { method: 'DELETE' }),
  diff: (id: string, scope: DiffScope | null, range?: { from: string; to: string } | null, since?: number | null) => {
    const q = new URLSearchParams();
    if (scope) q.set('scope', scope);
    if (scope === 'commits' && range) {
      q.set('from', range.from);
      q.set('to', range.to);
    }
    if (since != null) q.set('since', String(since));
    return req<CardDiff>(`/cards/${enc(id)}/diff${q.size ? `?${q}` : ''}`);
  },
  diffCommits: (id: string) => req<DiffCommits>(`/cards/${enc(id)}/commits`),
  review: (id: string, body: ReviewRequest) => post<ReviewSent>(`/cards/${enc(id)}/review`, body),
  reviews: (id: string, project = false) => req<ReviewState>(`/cards/${enc(id)}/reviews${project ? '?scope=project' : ''}`),
  reviewQuestion: (id: string, body: ReviewQuestionRequest) => post<ReviewSent>(`/cards/${enc(id)}/reviews/question`, body),
  reviewReply: (id: string, thread: number, text: string) => post<ReviewSent>(`/cards/${enc(id)}/reviews/threads/${thread}/reply`, { text }),
  reviewClose: (id: string, thread: number, closed = true) => post<ReviewThread>(`/cards/${enc(id)}/reviews/threads/${thread}/close`, { closed }),
  reviewCloseRound: (id: string, round: number) => post<{ round: number }>(`/cards/${enc(id)}/reviews/rounds/${round}/close`),
  prereview: (id: string) => req<PrereviewStatus>(`/cards/${enc(id)}/prereview`),
  prereviewStart: (id: string, scope: DiffScope, range?: { from: string; to: string } | null) => post<PrereviewStatus>(`/cards/${enc(id)}/prereview`, { scope, ...(scope === 'commits' && range ? range : {}) }),
  prereviewResolve: (id: string, ids: string[]) => post<PrereviewStatus>(`/cards/${enc(id)}/prereview/resolve`, { ids }),
  journal: (from: number, to: number) => req<Journal>(`/journal?from=${from}&to=${to}`),
  home: () => req<HomeBoard>('/home'),
  setArtifactsEnabled: (enabled: boolean) =>
    req<HomeBoard>('/home/artifacts', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) }),
  childAnswer: (id: string, body: { answer: string } | { pick: number }) => post<ChildAsk>(`/child-questions/${enc(id)}/answer`, body),
  deleteArtifact: (id: string) => req<void>(`/artifacts/${enc(id)}`, { method: 'DELETE' }),
  openArtifact: (id: string, reveal = false) => post<{ ok: true }>(`/artifacts/${enc(id)}/open`, { reveal }),
  deleteShot: (id: string) => req<void>(`/shots/${enc(id)}`, { method: 'DELETE' }),
  backlog: () => req<BacklogItem[]>('/backlog'),
  backlogCreate: (body: { title: string; prompt?: string; cwd: string; autoRun?: boolean }) => post<BacklogItem>('/backlog', body),
  backlogUpdate: (id: string, patch: { title?: string; prompt?: string; cwd?: string; autoRun?: boolean; launched?: boolean; cardId?: string }) =>
    req<BacklogItem>(`/backlog/${enc(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }),
  backlogDelete: (id: string) => req<void>(`/backlog/${enc(id)}`, { method: 'DELETE' }),
  homeCreate: (name: string, cwd: string | null) => post<HomeBoard>('/home/columns', { name, cwd }),
  homeUpdate: (id: number | 'all', patch: Partial<Pick<HomeColumn, 'name' | 'cwd' | 'hidden' | 'position' | 'fallback' | 'paths' | 'pipeline'>>) =>
    req<HomeBoard>(`/home/columns/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }),
  homeRemove: (id: number) => req<HomeBoard>(`/home/columns/${id}`, { method: 'DELETE' }),
  cardColumn: (id: string, columnId: number | null) => post<HomeBoard>(`/cards/${enc(id)}/column`, { columnId }),
  votes: () => req<VoteSummary[]>('/votes'),
  vote: (id: string) => req<Vote>(`/votes/${enc(id)}`),
  answer: (id: string, answer: VoteAnswer) => post<Vote>(`/votes/${enc(id)}/answer`, { answer }),
  deleteVote: (id: string) => req<void>(`/votes/${enc(id)}`, { method: 'DELETE' }),
};
