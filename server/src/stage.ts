import type { Activity, AttentionReason, Card, ChildRole, SessionStatus, Stage } from '../../shared/types.js';

export const STAGES: Stage[] = ['planning', 'working', 'testing', 'review', 'done'];
export const CHILD_ROLES: ChildRole[] = ['testing', 'review', 'worker'];
export const CHILD_STALE_MS = 30 * 60 * 1000;

const WORK_TOOLS = new Set(['ExitPlanMode', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const TEST_SKILLS = new Set(['ag-test']);
const REVIEW_SKILLS = new Set(['ag-review', 'code-review', 'security-review', 'review']);
const ATTENTION_REASONS = new Set<AttentionReason>(['question', 'plan', 'permission', 'blocked']);

export type StageSource = Card['stageSource'];

export interface StageRow {
  kind: string;
  agent?: string;
  status: SessionStatus;
  waiting_reason: string | null;
  stage: string | null;
  stage_override: string | null;
  stage_source: string | null;
  seen_at: number | null;
  last_stop_at: number | null;
}

export interface ChildState {
  role: string | null;
  status: SessionStatus;
  waiting_reason: string | null;
  last_event_at: number;
}

export function isStage(value: unknown): value is Stage {
  return typeof value === 'string' && (STAGES as string[]).includes(value);
}

export function asRole(value: string | null | undefined): ChildRole | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  return (CHILD_ROLES as string[]).includes(v) ? (v as ChildRole) : null;
}

export function skillName(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const raw = (input as Record<string, unknown>).skill ?? (input as Record<string, unknown>).name;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const name = raw.trim().replace(/^\//, '').split(/\s+/)[0];
  const parts = name.split(':');
  return parts[parts.length - 1].toLowerCase();
}

export function stageFromTool(toolName: string | null, toolInput: unknown): Stage | null {
  if (!toolName) return null;
  if (WORK_TOOLS.has(toolName)) return 'working';
  if (toolName === 'Skill') {
    const skill = skillName(toolInput);
    if (!skill) return null;
    if (TEST_SKILLS.has(skill)) return 'testing';
    if (REVIEW_SKILLS.has(skill)) return 'review';
  }
  return null;
}

export function inferAutoStage(event: string, body: Record<string, unknown>, current: Stage): Stage {
  let stage = current;
  const mode = typeof body.permission_mode === 'string' ? body.permission_mode : null;
  if (mode === 'plan') stage = 'planning';
  else if (mode && stage === 'planning') stage = 'working';
  if (event === 'PostToolUse') {
    const fromTool = stageFromTool(typeof body.tool_name === 'string' ? body.tool_name : null, body.tool_input);
    if (fromTool) stage = fromTool;
  }
  return stage;
}

export function isLiveChild(child: ChildState, now = Date.now()): boolean {
  if (child.status !== 'active' && child.status !== 'waiting') return false;
  return now - child.last_event_at < CHILD_STALE_MS;
}

export function effectiveStage(row: StageRow, liveChildren: ChildState[]): { stage: Stage; source: StageSource } {
  if (row.kind !== 'claude' && row.agent !== 'codex') return { stage: 'working', source: 'auto' };
  if (row.stage_source === 'agent' && isStage(row.stage_override)) return { stage: row.stage_override, source: 'agent' };
  const roles = liveChildren.map((c) => asRole(c.role));
  if (roles.includes('review')) return { stage: 'review', source: 'child' };
  if (roles.includes('testing')) return { stage: 'testing', source: 'child' };
  if (row.stage_source === 'summary' && isStage(row.stage_override)) return { stage: row.stage_override, source: 'summary' };
  return { stage: isStage(row.stage) ? row.stage : 'working', source: 'auto' };
}

function waitingReason(reason: string | null): AttentionReason {
  return reason && ATTENTION_REASONS.has(reason as AttentionReason) ? (reason as AttentionReason) : 'question';
}

export function unseenStop(row: Pick<StageRow, 'seen_at' | 'last_stop_at'>): boolean {
  return row.last_stop_at != null && (row.seen_at == null || row.seen_at < row.last_stop_at);
}

export function activityOf(
  row: StageRow,
  ctx: { stage: Stage; hasPendingVote: boolean; liveChildren: ChildState[]; childAsk?: boolean },
): { activity: Activity; attention: AttentionReason | null } {
  if (row.status === 'ended') return { activity: 'ended', attention: null };
  if (row.status === 'waiting') return { activity: 'attention', attention: waitingReason(row.waiting_reason) };
  const waitingChild = ctx.liveChildren.find((c) => c.status === 'waiting');
  if (waitingChild) return { activity: 'attention', attention: waitingReason(waitingChild.waiting_reason) };
  if (ctx.childAsk) return { activity: 'attention', attention: 'question' };
  if (ctx.hasPendingVote) return { activity: 'attention', attention: 'vote' };
  const autoDone = row.agent === 'codex' && row.stage_source === 'summary';
  if (row.status !== 'active' && (ctx.stage !== 'done' || autoDone) && unseenStop(row)) return { activity: 'attention', attention: 'answered' };
  if (row.status === 'active' || ctx.liveChildren.some((c) => c.status === 'active')) return { activity: 'running', attention: null };
  return { activity: 'idle', attention: null };
}
