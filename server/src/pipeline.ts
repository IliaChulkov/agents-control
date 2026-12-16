import type { CardPipeline, PipelineKind, PipelineStepState } from '../../shared/types.js';
import { isAutoRunPrompt } from './autoRun.js';
import type { DB } from './db.js';
import type { Home } from './home.js';
import type { SessionRow, Sessions } from './sessions.js';
import { CHILD_STALE_MS } from './stage.js';
import { t } from '../../shared/i18n.js';

export interface PipelineConfig {
  review: string;
  test: string;
}

export const PIPELINE_COMMANDS: PipelineConfig = { review: '/ag-review', test: '/ag-test' };
export const PIPELINE_DELAY_MS = 1500;
export const PIPELINE_STALE_MS = 60 * 60 * 1000;
export const PIPELINE_SWEEP_MS = 60_000;
const SYNTHETIC = ['<task-notification>', '<local-command-', '<bash-', '<user-prompt-submit-hook>', '<command-message>', '<system-reminder>'];
const TASK_DONE = '<task-notification>';
const TASK_TOOL = /<tool-use-id>([^<]*)<\/tool-use-id>/;
const CHECK_WAIT = /ag-(?:review|test)\.sh['"]?\s+wait\b/;
const CHECK_ROLES = ['review', 'testing'];
/** The note after the check command: asks for the result line that `pipelineResult` parses. In the current language. */
export const pipelineNote = (): string => t('Автопроверка с доски. Последней строкой ответа напиши "Итог проверки: ок" или "Итог проверки: есть проблемы".');
// Both languages, whatever the current one is: the answer may be written before a language switch.
const RESULT = /(?:Итог проверки|Check result):\s*[*_`"«]*\s*(ок|ok|окей|есть проблемы|проблемы|problems found|problems|fail)/i; // i18n-ok

interface Stored extends CardPipeline {
  sentAt: number | null;
  at: number;
  waits?: string[];
  manual?: boolean;
}

export function pipelineResult(text: string | null | undefined): PipelineStepState {
  const hits = [...(text ?? '').matchAll(new RegExp(RESULT.source, 'gi'))];
  const last = hits.at(-1)?.[1]?.toLowerCase();
  if (!last) return 'done';
  return last === 'ок' || last === 'ok' || last === 'окей' ? 'ok' : 'fail'; // i18n-ok
}

function stored(row: Pick<SessionRow, 'pipeline'>): Stored | null {
  if (!row.pipeline) return null;
  try {
    const p = JSON.parse(row.pipeline) as Stored;
    return p && Array.isArray(p.steps) ? p : null;
  } catch {
    return null;
  }
}

function isStale(p: Stored, lastEventAt: number | null | undefined, now: number): boolean {
  return p.status === 'running' && now - Math.max(p.at, lastEventAt ?? 0) > PIPELINE_STALE_MS;
}

export function pipelineView(row: Pick<SessionRow, 'pipeline'> & { last_event_at?: number }, now = Date.now()): CardPipeline | null {
  const p = stored(row);
  if (!p || p.steps.length === 0) return null;
  const stale = isStale(p, row.last_event_at, now);
  return {
    status: stale ? 'cancelled' : p.status,
    steps: p.steps.map((s) => ({ kind: s.kind, state: stale && (s.state === 'running' || s.state === 'pending') ? 'skipped' : s.state })),
    startedAt: p.startedAt,
    finishedAt: stale ? p.at : p.finishedAt,
  };
}

export class Pipeline {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly db: DB,
    private readonly sessions: Sessions,
    private readonly home: Home,
    private readonly commands: PipelineConfig = PIPELINE_COMMANDS,
    private readonly delayMs = PIPELINE_DELAY_MS,
  ) {}

  private sweeper: NodeJS.Timeout | null = null;

  start(now = Date.now()): void {
    for (const row of this.runningRows()) {
      const p = stored(row);
      if (p?.status === 'running') this.finish(row.id, p, 'cancelled', now);
    }
    if (this.sweeper) return;
    this.sweeper = setInterval(() => this.sweep(), PIPELINE_SWEEP_MS);
    this.sweeper.unref?.();
  }

  private runningRows(): SessionRow[] {
    return this.db.prepare(`SELECT * FROM sessions WHERE pipeline LIKE '%"status":"running"%'`).all() as SessionRow[];
  }

  sweep(now = Date.now()): void {
    for (const row of this.runningRows()) {
      const p = stored(row);
      if (p && isStale(p, this.lastEventAt(row), now)) this.finish(row.id, p, 'cancelled', now);
    }
  }

  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
  }

  private save(id: string, p: Stored, now: number): void {
    p.at = now;
    this.sessions.update(id, { pipeline: JSON.stringify(p) });
    this.sessions.broadcast(id);
  }

  private kinds(row: SessionRow): PipelineKind[] {
    const project = row.project_id == null ? undefined : (this.db.prepare('SELECT path FROM projects WHERE id = ?').get(row.project_id) as { path: string } | undefined);
    return this.home.columnOf({ id: row.id, projectPath: project?.path ?? null, cwd: row.cwd })?.pipeline ?? [];
  }

  private lastEventAt(row: SessionRow): number {
    const kids = this.db.prepare('SELECT MAX(last_event_at) AS at FROM sessions WHERE parent_session_id = ?').get(row.id) as { at: number | null };
    return Math.max(row.last_event_at, kids.at ?? 0);
  }

  private liveChildren(id: string, now: number, roles: string[] | null = null): boolean {
    const only = roles ? ` AND role IN (${roles.map(() => '?').join(', ')})` : '';
    const kids = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM sessions WHERE parent_session_id = ? AND status IN ('active', 'waiting') AND last_event_at > ?${only}`)
        .get(id, now - CHILD_STALE_MS, ...(roles ?? [])) as { n: number }
    ).n;
    return kids > 0;
  }

  private busyElsewhere(id: string, now: number): boolean {
    const votes = (this.db.prepare(`SELECT COUNT(*) AS n FROM votes WHERE session_id = ? AND status = 'open'`).get(id) as { n: number }).n;
    return votes > 0 || this.liveChildren(id, now);
  }

  private isCheck(prompt: string): boolean {
    return [this.commands.review, this.commands.test].some((c) => {
      const name = c.split(/\s/)[0];
      return prompt === name || prompt.startsWith(`${name} `);
    });
  }

  onHook(event: string, body: Record<string, unknown>, now = Date.now()): void {
    const id = typeof body.session_id === 'string' ? body.session_id : null;
    if (!id) return;
    const input = (body.tool_input ?? null) as { run_in_background?: unknown; command?: unknown } | null;
    const background = event === 'PostToolUse' && body.tool_name === 'Bash' && input?.run_in_background === true && typeof input.command === 'string' && CHECK_WAIT.test(input.command);
    if (!background && event !== 'Stop' && event !== 'UserPromptSubmit' && event !== 'SessionEnd') return;
    const row = this.sessions.row(id);
    if (!row || row.kind !== 'claude' || row.agent !== 'claude' || row.parent_session_id != null) return;
    const p = stored(row);
    const running = p?.status === 'running' ? p : null;

    if (event === 'SessionEnd') {
      if (running) this.finish(id, running, 'cancelled', now);
      return;
    }
    if (background) {
      if (running && running.sentAt != null) {
        running.waits = [...(running.waits ?? []), typeof body.tool_use_id === 'string' ? body.tool_use_id : ''];
        this.sessions.update(id, { pipeline: JSON.stringify(running) });
      }
      return;
    }
    if (event === 'UserPromptSubmit') {
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (SYNTHETIC.some((tag) => prompt.startsWith(tag))) {
        const i = running && prompt.startsWith(TASK_DONE) ? (running.waits ?? []).indexOf(TASK_TOOL.exec(prompt)?.[1] ?? '') : -1;
        if (running && i >= 0) {
          running.waits = (running.waits ?? []).filter((_, j) => j !== i);
          this.sessions.update(id, { pipeline: JSON.stringify(running) });
        }
        return;
      }
      if (!running) {
        const manual = this.isCheck(prompt) || isAutoRunPrompt(prompt, row.agent);
        if (manual) this.sessions.update(id, { pipeline: JSON.stringify({ status: 'done', steps: [], startedAt: now, finishedAt: now, sentAt: null, at: now, manual: true } satisfies Stored) });
        else if (p?.manual) this.sessions.update(id, { pipeline: JSON.stringify({ ...p, manual: false } satisfies Stored) });
        return;
      }
      const step = running.steps.find((s) => s.state === 'running');
      if (step && prompt.startsWith(this.commands[step.kind])) {
        if (running.sentAt == null) {
          this.clear(id);
          running.sentAt = now;
          this.save(id, running, now);
        }
        return;
      }
      this.finish(id, running, 'cancelled', now);
      return;
    }

    if (running) {
      const i = running.steps.findIndex((s) => s.state === 'running');
      if (i < 0) {
        this.finish(id, running, 'done', now);
        return;
      }
      if (running.sentAt == null) return;
      const text = typeof body.last_assistant_message === 'string' && body.last_assistant_message ? body.last_assistant_message : row.last_message;
      const result = pipelineResult(text);
      if (result === 'done' && ((running.waits ?? []).length > 0 || this.liveChildren(id, now, CHECK_ROLES))) return;
      running.steps[i].state = result;
      running.waits = [];
      if (running.steps[i].state === 'fail' || i + 1 >= running.steps.length) {
        this.finish(id, running, 'done', now);
        return;
      }
      this.begin(id, running, i + 1, now);
      return;
    }

    if (p?.manual) {
      this.sessions.update(id, { pipeline: JSON.stringify({ ...p, finishedAt: now, at: now } satisfies Stored) });
      return;
    }
    if (row.edited_at == null || row.edited_at <= (p?.finishedAt ?? p?.startedAt ?? 0)) return;
    if (body.permission_mode === 'plan' || !this.sessions.canMessage(row) || this.busyElsewhere(id, now)) return;
    const kinds = this.kinds(row);
    if (!kinds.length) return;
    this.begin(id, { status: 'running', steps: kinds.map((kind) => ({ kind, state: 'pending' })), startedAt: now, finishedAt: null, sentAt: null, at: now }, 0, now);
  }

  cancel(id: string, now = Date.now()): void {
    const row = this.sessions.row(id);
    const p = row ? stored(row) : null;
    if (p?.status === 'running') this.finish(id, p, 'cancelled', now);
  }

  private clear(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  private finish(id: string, p: Stored, status: 'done' | 'cancelled', now: number): void {
    this.clear(id);
    for (const s of p.steps) if (s.state === 'pending' || (status === 'cancelled' && s.state === 'running')) s.state = 'skipped';
    p.status = status;
    p.finishedAt = now;
    p.sentAt = null;
    this.save(id, p, now);
  }

  private begin(id: string, p: Stored, index: number, now: number): void {
    this.clear(id);
    p.steps[index].state = 'running';
    p.sentAt = null;
    p.waits = [];
    this.save(id, p, now);
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.send(id, index).catch(() => this.cancel(id));
    }, this.delayMs);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  private async send(id: string, index: number): Promise<void> {
    const row = this.sessions.row(id);
    const p = row ? stored(row) : null;
    if (!row || !p || p.status !== 'running' || p.steps[index]?.state !== 'running' || p.sentAt != null) return;
    if (row.status !== 'idle' || !this.sessions.canMessage(row)) {
      this.finish(id, p, 'cancelled', Date.now());
      return;
    }
    const sent = await this.sessions.deliver(row, `${this.commands[p.steps[index].kind]} ${pipelineNote()}`);
    const fresh = this.sessions.row(id);
    const cur = fresh ? stored(fresh) : null;
    if (!cur || cur.status !== 'running' || cur.steps[index]?.state !== 'running') return;
    if (!sent.delivered) {
      this.finish(id, cur, 'cancelled', Date.now());
      return;
    }
    if (cur.sentAt == null) {
      cur.sentAt = Date.now();
      this.save(id, cur, Date.now());
    }
  }
}
