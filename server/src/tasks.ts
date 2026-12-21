import type { BoardGit, BoardResponse, CheckValue, ListItem, Task, TaskBoard, TaskState } from '../../shared/types.js';
import type { Bus } from './bus.js';
import { parseJson, type DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { FALLBACK_BASE, computeBoardGit, defaultBase, type GitRunner, type SessionScope } from './git.js';
import type { Projects } from './projects.js';
import type { ResolveInput, Sessions } from './sessions.js';
import { agentHasPendingWork, lastAssistantText } from './transcript.js';
import { t } from '../../shared/i18n.js';

export const TASK_STATES: TaskState[] = ['todo', 'in_progress', 'review', 'fixing', 'testing', 'waiting', 'blocked', 'done'];
const GIT_CACHE_MS = 5000;
const BASE_CACHE_MS = 60_000;
export const FETCH_EVERY_MS = 15 * 60_000;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const AGENT_NOTE_MAX = 160;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** First meaningful line of a subagent report, without markdown emphasis, for the task note. */
export function agentNote(report: string | null): string | null {
  const line = report
    ?.split('\n')
    .map((l) => l.replace(/[*_`#>]/g, '').trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  return line.length > AGENT_NOTE_MAX ? `${line.slice(0, AGENT_NOTE_MAX)}…` : line;
}


interface TaskRow {
  id: number;
  project_id: number;
  ext_id: string;
  title: string;
  state: TaskState;
  branch: string | null;
  browser: string | null;
  browser_note: string | null;
  ag_review: string | null;
  review_note: string | null;
  agent: string | null;
  note: string | null;
  session_id: string | null;
  autoclose: number;
  agterm_session_id: string | null;
  agent_ref: string | null;
  position: number;
  updated_at: number;
}

interface BoardRow {
  project_id: number;
  title: string;
  target_branch: string | null;
  base: string;
  repo: string | null;
  later: string;
  rejected: string;
  notes: string;
  updated_at: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function optString(value: unknown, field: string): string | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw badRequest(`${field} must be a string`);
}

function checkValue(value: unknown, field: string): CheckValue {
  if (value == null) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  throw badRequest(`${field} must be true, false, null or a string`);
}

function encodeCheck(value: CheckValue): string | null {
  return value == null ? null : JSON.stringify(value);
}

function decodeCheck(value: string | null): CheckValue {
  return parseJson<CheckValue>(value, null);
}

function stateOf(value: unknown, extId: string): TaskState {
  const state = value == null ? 'todo' : value;
  if (typeof state !== 'string' || !TASK_STATES.includes(state as TaskState)) {
    throw badRequest(`${extId}: unknown state ${JSON.stringify(state)}, use one of ${TASK_STATES.join(', ')}`);
  }
  return state as TaskState;
}

function listItems(value: unknown, field: string): ListItem[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw badRequest(`${field} must be a list`);
  return value.map((item) => {
    if (typeof item === 'string') return item;
    if (isObject(item)) {
      const out: { id?: string; title: string } = { title: item.title == null ? '' : String(item.title) };
      if (item.id != null) out.id = String(item.id);
      return out;
    }
    return String(item);
  });
}

function toTask(r: TaskRow): Task {
  return {
    id: r.id,
    projectId: r.project_id,
    extId: r.ext_id,
    title: r.title,
    state: r.state,
    branch: r.branch,
    browser: decodeCheck(r.browser),
    browserNote: r.browser_note,
    agReview: decodeCheck(r.ag_review),
    reviewNote: r.review_note,
    agent: r.agent,
    note: r.note,
    sessionId: r.session_id,
    autoclose: r.autoclose === 1,
    position: r.position,
    updatedAt: r.updated_at,
  };
}

function toBoard(r: BoardRow): TaskBoard {
  return {
    projectId: r.project_id,
    title: r.title,
    targetBranch: r.target_branch,
    base: r.base,
    later: parseJson<ListItem[]>(r.later, []),
    rejected: parseJson<ListItem[]>(r.rejected, []),
    notes: parseJson<string[]>(r.notes, []),
    updatedAt: r.updated_at,
  };
}

const PATCH_FIELDS: [string, keyof TaskRow, 'string' | 'check' | 'state'][] = [
  ['title', 'title', 'string'],
  ['state', 'state', 'state'],
  ['branch', 'branch', 'string'],
  ['browser', 'browser', 'check'],
  ['browserNote', 'browser_note', 'string'],
  ['agReview', 'ag_review', 'check'],
  ['reviewNote', 'review_note', 'string'],
  ['agent', 'agent', 'string'],
  ['note', 'note', 'string'],
];

export interface TasksOptions {
  baseUrl: string;
}

function resolveInput(body: Record<string, unknown>): ResolveInput {
  const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return { claudeSessionId: s(body.claudeSessionId), agtermSessionId: s(body.agtermSessionId), agtermPane: s(body.agtermPane), cwd: s(body.cwd) };
}

export class Tasks {
  private readonly gitCache = new Map<string, { at: number; value: Promise<BoardGit | null> }>();
  private readonly bases = new Map<string, { at: number; value: Promise<string> }>();
  private readonly fetchedAt = new Map<string, number>();
  private readonly agentEarly = new Map<string, { done?: boolean; note: string | null }>();
  onAutoclose: ((agtermSessionId: string) => void) | null = null;

  constructor(
    private readonly db: DB,
    private readonly bus: Bus,
    private readonly projects: Projects,
    private readonly sessions: Sessions,
    private readonly git: GitRunner,
    private readonly opts: TasksOptions,
  ) {}

  changed(projectId: number, cardId: string | null): void {
    this.gitCache.clear();
    this.bus.emit({ type: 'task.updated', projectId });
    if (cardId) this.sessions.touchCard(cardId);
  }

  private async cardFor(body: Record<string, unknown>): Promise<{ cardId: string; projectId: number | null }> {
    const { sessionId } = await this.sessions.resolve(resolveInput(body));
    if (!sessionId) throw conflict('no card for this session');
    const row = this.sessions.row(sessionId);
    return { cardId: sessionId, projectId: row?.project_id ?? null };
  }

  async importStatus(body: unknown, now = Date.now()): Promise<{ projectId: number; cardId: string; url: string }> {
    if (!isObject(body) || !isObject(body.status)) throw badRequest('status must be an object');
    const status = body.status;
    const repo = typeof status.repo === 'string' && status.repo ? status.repo : null;
    const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : null;

    const rawTasks = status.tasks == null ? [] : status.tasks;
    if (!Array.isArray(rawTasks)) throw badRequest('tasks must be a list');
    const seen = new Set<string>();
    const tasks = rawTasks.map((t, i) => {
      if (!isObject(t) || !('id' in t) || !('title' in t) || t.id == null || t.title == null) throw badRequest(`task without id/title: ${JSON.stringify(t)}`);
      const extId = String(t.id);
      if (seen.has(extId)) throw badRequest(`duplicate task id '${extId}'`);
      seen.add(extId);
      return {
        ext_id: extId,
        title: String(t.title),
        state: stateOf(t.state, extId),
        branch: optString(t.branch, `${extId}.branch`),
        browser: encodeCheck(checkValue(t.browser, `${extId}.browser`)),
        browser_note: optString(t.browser_note, `${extId}.browser_note`),
        ag_review: encodeCheck(checkValue(t.ag_review, `${extId}.ag_review`)),
        review_note: optString(t.review_note, `${extId}.review_note`),
        agent: optString(t.agent, `${extId}.agent`),
        note: optString(t.note, `${extId}.note`),
        position: i,
      };
    });
    const notes = status.notes == null ? [] : status.notes;
    if (!Array.isArray(notes)) throw badRequest('notes must be a list');

    const { cardId, projectId: cardProject } = await this.cardFor(body);
    const resolved = repo || cwd ? await this.projects.resolve(repo ?? cwd) : null;
    const project = resolved ?? (cardProject != null ? this.projects.get(cardProject) : null);
    if (!project) throw badRequest('status.repo or cwd is required');

    const board = {
      project_id: project.id,
      title: typeof status.title === 'string' && status.title ? status.title : project.name,
      target_branch: optString(status.target_branch, 'target_branch'),
      base: optString(status.base, 'base') ?? (await this.baseFor(repo ?? project.path)),
      repo,
      later: JSON.stringify(listItems(status.later, 'later')),
      rejected: JSON.stringify(listItems(status.rejected, 'rejected')),
      notes: JSON.stringify(notes.map((n) => (typeof n === 'string' ? n : JSON.stringify(n)))),
      updated_at: now,
    };

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO task_boards (project_id, title, target_branch, base, repo, later, rejected, notes, updated_at)
           VALUES (@project_id, @title, @target_branch, @base, @repo, @later, @rejected, @notes, @updated_at)
           ON CONFLICT(project_id) DO UPDATE SET title = excluded.title, target_branch = excluded.target_branch, base = excluded.base,
             repo = excluded.repo, later = excluded.later, rejected = excluded.rejected, notes = excluded.notes, updated_at = excluded.updated_at`,
        )
        .run(board);
      this.db
        .prepare(
          `INSERT INTO card_boards (session_id, project_id, title, target_branch, base, repo, later, rejected, notes, updated_at)
           VALUES (@session_id, @project_id, @title, @target_branch, @base, @repo, @later, @rejected, @notes, @updated_at)
           ON CONFLICT(session_id) DO UPDATE SET project_id = excluded.project_id, title = excluded.title, target_branch = excluded.target_branch, base = excluded.base,
             repo = excluded.repo, later = excluded.later, rejected = excluded.rejected, notes = excluded.notes, updated_at = excluded.updated_at`,
        )
        .run({ ...board, session_id: cardId });
      const kept = new Map(
        (this.db.prepare('SELECT ext_id, autoclose, agterm_session_id FROM tasks WHERE session_id = ?').all(cardId) as { ext_id: string; autoclose: number; agterm_session_id: string | null }[]).map((r) => [
          r.ext_id,
          r,
        ]),
      );
      this.db.prepare('DELETE FROM tasks WHERE session_id = ?').run(cardId);
      const insert = this.db.prepare(
        `INSERT INTO tasks (project_id, ext_id, title, state, branch, browser, browser_note, ag_review, review_note, agent, note, session_id, autoclose, agterm_session_id, position, updated_at)
         VALUES (@project_id, @ext_id, @title, @state, @branch, @browser, @browser_note, @ag_review, @review_note, @agent, @note, @session_id, @autoclose, @agterm_session_id, @position, @updated_at)`,
      );
      for (const t of tasks) {
        const prev = kept.get(t.ext_id);
        insert.run({ ...t, project_id: project.id, session_id: cardId, autoclose: prev?.autoclose ?? 0, agterm_session_id: prev?.agterm_session_id ?? null, updated_at: now });
      }
    })();
    this.changed(project.id, cardId);
    return { projectId: project.id, cardId, url: `${this.opts.baseUrl}/cards/${encodeURIComponent(cardId)}` };
  }

  private async projectFrom(body: Record<string, unknown>, fallback: number | null): Promise<number> {
    if (body.projectId != null && body.projectId !== '') {
      const id = Number(body.projectId);
      if (!Number.isInteger(id) || !this.projects.get(id)) throw notFound('project not found');
      return id;
    }
    if (fallback != null && this.projects.get(fallback)) return fallback;
    if (typeof body.cwd === 'string' && body.cwd) {
      const project = await this.projects.resolve(body.cwd);
      if (project) return project.id;
    }
    throw badRequest('projectId or cwd is required');
  }

  private taskRow(cardId: string, extId: string): TaskRow | null {
    return (this.db.prepare('SELECT * FROM tasks WHERE session_id = ? AND ext_id = ?').get(cardId, extId) as TaskRow | undefined) ?? null;
  }

  async patch(body: unknown, now = Date.now()): Promise<Task> {
    if (!isObject(body)) throw badRequest('body must be an object');
    if (body.extId == null || body.extId === '') throw badRequest('extId is required');
    const extId = String(body.extId);

    const fields: Record<string, string | null> = {};
    for (const [key, column, kind] of PATCH_FIELDS) {
      if (!(key in body)) continue;
      const value = body[key];
      if (kind === 'state') fields[column] = stateOf(value, extId);
      else if (kind === 'check') fields[column] = encodeCheck(checkValue(value, key));
      else fields[column] = optString(value, key);
    }
    if ('title' in fields && !fields.title) throw badRequest('title must not be empty');

    const { cardId, projectId: cardProject } = await this.cardFor(body);
    const existingRow = this.taskRow(cardId, extId);
    const projectId = existingRow?.project_id ?? (await this.projectFrom(body, cardProject));

    this.db.transaction(() => {
      const existing = this.taskRow(cardId, extId);
      if (!existing) {
        if (!fields.title) throw badRequest('title is required for a new task');
        const max = this.db.prepare('SELECT COALESCE(MAX(position), -1) AS m FROM tasks WHERE session_id = ?').get(cardId) as { m: number };
        this.db
          .prepare('INSERT INTO tasks (project_id, ext_id, title, state, session_id, position, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(projectId, extId, fields.title, fields.state ?? 'todo', cardId, max.m + 1, now);
      }
      const keys = Object.keys(fields);
      if (keys.length) {
        this.db
          .prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @now WHERE session_id = @cardId AND ext_id = @extId`)
          .run({ ...fields, now, cardId, extId });
      }
    })();
    this.changed(projectId, cardId);
    const saved = this.taskRow(cardId, extId) as TaskRow;
    if (fields.state === 'done' && existingRow?.state !== 'done' && saved.autoclose === 1 && saved.agterm_session_id) this.onAutoclose?.(saved.agterm_session_id);
    return toTask(saved);
  }

  upsertMany(cardId: string, projectId: number, items: { extId: string; title: string; note: string | null; state?: string; agent?: string | null; autoclose?: boolean; agtermSessionId?: string | null }[], now = Date.now()): Task[] {
    this.db.transaction(() => {
      let max = (this.db.prepare('SELECT COALESCE(MAX(position), -1) AS m FROM tasks WHERE session_id = ?').get(cardId) as { m: number }).m;
      for (const it of items) {
        const existing = this.taskRow(cardId, it.extId);
        if (existing) {
          this.db
            .prepare('UPDATE tasks SET title = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ?')
            .run(it.title, it.note, now, existing.id);
        } else {
          max += 1;
          this.db
            .prepare(`INSERT INTO tasks (project_id, ext_id, title, state, note, agent, session_id, autoclose, agterm_session_id, position, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(projectId, it.extId, it.title, it.state ?? 'todo', it.note, it.agent ?? null, cardId, it.autoclose ? 1 : 0, it.agtermSessionId ?? null, max, now);
        }
      }
    })();
    if (items.length) this.changed(projectId, cardId);
    return items.map((it) => toTask(this.taskRow(cardId, it.extId) as TaskRow));
  }

  private nextAgentExtId(cardId: string): string {
    const rows = this.db.prepare(`SELECT ext_id FROM tasks WHERE session_id = ? AND ext_id LIKE 'A%'`).all(cardId) as { ext_id: string }[];
    let max = 0;
    for (const r of rows) {
      const m = /^A(\d+)$/.exec(r.ext_id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `A${max + 1}`;
  }

  /** What came for a subagent before its task exists: async hooks race with the Agent tool's PostToolUse. */
  private early(ref: string, patch: { done?: boolean; note?: string | null }): void {
    const prev = this.agentEarly.get(ref);
    this.agentEarly.set(ref, { done: patch.done ?? prev?.done, note: patch.note ?? prev?.note ?? null });
    if (this.agentEarly.size > 100) this.agentEarly.delete(this.agentEarly.keys().next().value as string);
  }

  private agentTask(cardId: string, ref: string): TaskRow | null {
    return (this.db.prepare('SELECT * FROM tasks WHERE session_id = ? AND agent_ref = ?').get(cardId, ref) as TaskRow | undefined) ?? null;
  }

  /**
   * Built-in Claude subagents (the Agent tool) run inside the card's own process: no agterm tab,
   * no session of their own. Each one becomes a subtask A1, A2.. of the card: PostToolUse of the
   * Agent tool adds it (in progress for a background agent, done for a finished foreground one),
   * the subagent's SubagentHandback report (its PostToolUse, with agent_id) gives the note,
   * SubagentStop marks it done, SessionEnd blocks the ones still running since they die with it.
   */
  async agentHook(event: string, body: Record<string, unknown>, now = Date.now()): Promise<void> {
    const cardId = text(body.session_id);
    if (!cardId) return;
    const input = isObject(body.tool_input) ? body.tool_input : {};
    if (event === 'PostToolUse' && body.tool_name === 'SendMessage') {
      const response = isObject(body.tool_response) ? body.tool_response : {};
      const ref = text(response.resumedAgentId) ?? text(response.revivedAgentId);
      if (!ref || response.success === false) return;
      const task = this.agentTask(cardId, ref);
      if (!task) return;
      this.db.prepare("UPDATE tasks SET state = 'in_progress', note = NULL, updated_at = ? WHERE id = ?").run(now, task.id);
      this.changed(task.project_id, cardId);
      return;
    }
    if (event === 'PostToolUse' && AGENT_TOOLS.has(String(body.tool_name))) {
      const response = isObject(body.tool_response) ? body.tool_response : {};
      const ref = text(response.agentId) ?? text(body.tool_use_id);
      const row = this.sessions.row(cardId);
      if (!ref || !row || row.project_id == null || this.agentTask(cardId, ref)) return;
      const early = this.agentEarly.get(ref);
      this.agentEarly.delete(ref);
      const done = early?.done ?? (response.status === 'completed');
      const type = text(input.subagent_type) ?? 'general-purpose';
      const model = text(response.resolvedModel) ?? text(input.model);
      const title = (text(input.description) ?? text(response.description) ?? t('субагент')).slice(0, 120);
      const max = this.db.prepare('SELECT COALESCE(MAX(position), -1) AS m FROM tasks WHERE session_id = ?').get(cardId) as { m: number };
      this.db
        .prepare(`INSERT INTO tasks (project_id, ext_id, title, state, note, agent, session_id, agent_ref, position, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.project_id, this.nextAgentExtId(cardId), title, done ? 'done' : 'in_progress', early?.note ?? null, model ? t('субагент {type}, {model}', { type, model }) : t('субагент {type}', { type }), cardId, ref, max.m + 1, now);
      this.changed(row.project_id, cardId);
      return;
    }
    if (event === 'PostToolUse' && body.tool_name === 'SubagentHandback') {
      const ref = text(body.agent_id);
      const note = agentNote(text(input.message));
      if (!ref || !note) return;
      const task = this.agentTask(cardId, ref);
      if (!task) return this.early(ref, { note });
      this.db.prepare('UPDATE tasks SET note = ?, updated_at = ? WHERE id = ?').run(note, now, task.id);
      this.changed(task.project_id, cardId);
      return;
    }
    if (event === 'SubagentStop') {
      const ref = text(body.agent_id);
      if (!ref) return;
      const path = text(body.agent_transcript_path);
      const pending = await agentHasPendingWork(path).catch(() => false);
      const report = text(body.last_assistant_message) ?? (pending ? null : await lastAssistantText(path).catch(() => null));
      const task = this.agentTask(cardId, ref);
      if (pending) {
        if (task && task.updated_at > now) return;
        if (!task) return this.early(ref, { done: false });
        this.db.prepare("UPDATE tasks SET state = 'in_progress', note = NULL, updated_at = ? WHERE id = ?").run(now, task.id);
        this.changed(task.project_id, cardId);
        return;
      }
      if (!task) return this.early(ref, { done: true, note: agentNote(report) });
      this.db.prepare(`UPDATE tasks SET state = 'done', note = COALESCE(note, ?), updated_at = ? WHERE id = ?`).run(agentNote(report), now, task.id);
      this.changed(task.project_id, cardId);
      return;
    }
    if (event === 'SessionEnd') {
      const info = this.db
        .prepare(`UPDATE tasks SET state = 'blocked', note = ?, updated_at = ? WHERE session_id = ? AND agent_ref IS NOT NULL AND state = 'in_progress'`)
        .run(t('сессия закрылась, субагент не закончил'), now, cardId);
      const row = this.sessions.row(cardId);
      if (info.changes && row?.project_id != null) this.changed(row.project_id, cardId);
    }
  }

  remove(projectId: number, extId: string, cardId?: string | null): void {
    const info = cardId
      ? this.db.prepare('DELETE FROM tasks WHERE project_id = ? AND ext_id = ? AND session_id = ?').run(projectId, extId, cardId)
      : this.db.prepare('DELETE FROM tasks WHERE project_id = ? AND ext_id = ?').run(projectId, extId);
    if (!info.changes) return;
    if (cardId) this.changed(projectId, cardId);
    else this.changed(projectId, null);
  }

  tasks(projectId: number): Task[] {
    return (this.db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY position, id').all(projectId) as TaskRow[]).map(toTask);
  }

  cardTasks(cardId: string): Task[] {
    return (this.db.prepare('SELECT * FROM tasks WHERE session_id = ? ORDER BY position DESC, id DESC').all(cardId) as TaskRow[]).map(toTask);
  }

  boardRow(projectId: number): BoardRow | null {
    return (this.db.prepare('SELECT * FROM task_boards WHERE project_id = ?').get(projectId) as BoardRow | undefined) ?? null;
  }

  cardBoard(cardId: string, fallbackProject: number | null): { board: TaskBoard; repo: string | null } | null {
    const row = this.db.prepare('SELECT * FROM card_boards WHERE session_id = ?').get(cardId) as (Omit<BoardRow, 'project_id'> & { project_id: number | null }) | undefined;
    if (!row) return null;
    return { board: toBoard({ ...row, project_id: row.project_id ?? fallbackProject ?? 0 }), repo: row.repo };
  }

  private fetchSoon(repo: string, now: number): void {
    if (now - (this.fetchedAt.get(repo) ?? 0) < FETCH_EVERY_MS) return;
    this.fetchedAt.set(repo, now);
    void this.git(['fetch', '--quiet', 'origin'], repo)
      .then((r) => {
        if (r.code !== 0) return;
        for (const k of this.gitCache.keys()) if ((JSON.parse(k) as unknown[])[0] === repo) this.gitCache.delete(k);
      })
      .catch(() => undefined);
  }

  /** Base branch of a repo whose board names none: origin/HEAD, else main, else master (`defaultBase` in git.ts). */
  baseFor(repo: string | null, now = Date.now()): Promise<string> {
    if (!repo) return Promise.resolve(FALLBACK_BASE);
    let cached = this.bases.get(repo);
    if (!cached || now - cached.at > BASE_CACHE_MS) {
      cached = { at: now, value: defaultBase(this.git, repo).then((b) => b ?? FALLBACK_BASE, () => FALLBACK_BASE) };
      this.bases.set(repo, cached);
    }
    return cached.value;
  }

  gitFor(repo: string, target: string | null, base: string, branches: string[], now = Date.now(), session: SessionScope | null = null, fetch = true): Promise<BoardGit | null> {
    const key = JSON.stringify([repo, target, base, branches, session]);
    for (const [k, v] of this.gitCache) if (now - v.at > GIT_CACHE_MS) this.gitCache.delete(k);
    if (session && fetch) this.fetchSoon(repo, now);
    let cached = this.gitCache.get(key);
    if (!cached || now - cached.at > GIT_CACHE_MS) {
      cached = { at: now, value: computeBoardGit(this.git, repo, target, base, branches, session).catch(() => null) };
      this.gitCache.set(key, cached);
    }
    return cached.value;
  }

  async board(projectId: number, now = Date.now()): Promise<BoardResponse> {
    const project = this.projects.get(projectId);
    if (!project) throw notFound('project not found');
    const row = this.boardRow(projectId);
    const tasks = this.tasks(projectId);
    const repo = row?.repo || project.path;
    const branches = tasks.map((t) => t.branch).filter((b): b is string => !!b);
    const git = await this.gitFor(repo, row?.target_branch ?? null, row?.base ?? (await this.baseFor(repo, now)), branches, now);
    return { project, board: row ? toBoard(row) : null, tasks, git };
  }
}
