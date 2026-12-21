import { describe, expect, it } from 'vitest';
import { activityOf, effectiveStage, inferAutoStage, isLiveChild, skillName, stageFromTool, type StageRow } from './stage.js';

const row = (extra: Partial<StageRow> = {}): StageRow => ({
  kind: 'claude',
  status: 'idle',
  waiting_reason: null,
  stage: 'working',
  stage_override: null,
  stage_source: null,
  seen_at: null,
  last_stop_at: null,
  ...extra,
});

describe('stage inference', () => {
  it('maps tools and skills to stages', () => {
    expect(stageFromTool('Edit', {})).toBe('working');
    expect(stageFromTool('MultiEdit', {})).toBe('working');
    expect(stageFromTool('NotebookEdit', {})).toBe('working');
    expect(stageFromTool('ExitPlanMode', {})).toBe('working');
    expect(stageFromTool('Bash', {})).toBeNull();
    expect(stageFromTool('mcp__claude-in-chrome__navigate', {})).toBeNull();
    expect(stageFromTool('mcp__chrome-devtools__take_screenshot', {})).toBeNull();
    expect(stageFromTool('mcp__plugin_playwright_playwright__browser_click', {})).toBeNull();
    expect(stageFromTool('Skill', { skill: 'ag-test' })).toBe('testing');
    expect(stageFromTool('Skill', { skill: 'ag-review', args: '--codex' })).toBe('review');
    expect(stageFromTool('Skill', { skill: 'code-review:code-review' })).toBe('review');
    expect(stageFromTool('Skill', { skill: 'security-review' })).toBe('review');
    expect(stageFromTool('Skill', { skill: 'vote-page' })).toBeNull();
    expect(stageFromTool('Skill', {})).toBeNull();
    expect(skillName({ skill: '/plugin:review extra' })).toBe('review');
  });

  it('applies permission_mode from any hook and tool stages from PostToolUse', () => {
    expect(inferAutoStage('UserPromptSubmit', { permission_mode: 'plan' }, 'working')).toBe('planning');
    expect(inferAutoStage('Stop', { permission_mode: 'default' }, 'planning')).toBe('working');
    expect(inferAutoStage('Stop', { permission_mode: 'default' }, 'review')).toBe('review');
    expect(inferAutoStage('Stop', {}, 'planning')).toBe('planning');
    expect(inferAutoStage('PostToolUse', { permission_mode: 'plan', tool_name: 'ExitPlanMode' }, 'planning')).toBe('working');
    expect(inferAutoStage('PreToolUse', { tool_name: 'Edit' }, 'review')).toBe('review');
    expect(inferAutoStage('PostToolUse', { tool_name: 'Skill', tool_input: { skill: 'ag-test' } }, 'working')).toBe('testing');
  });

  it('effective stage: agent > live child role > summary > auto', () => {
    const child = (role: string | null, status: 'active' | 'idle' = 'active') => ({ role, status, waiting_reason: null, last_event_at: Date.now() });
    expect(effectiveStage(row({ stage: 'planning' }), [])).toEqual({ stage: 'planning', source: 'auto' });
    expect(effectiveStage(row(), [child('testing')])).toEqual({ stage: 'testing', source: 'child' });
    expect(effectiveStage(row(), [child('testing'), child('review')])).toEqual({ stage: 'review', source: 'child' });
    expect(effectiveStage(row(), [child('worker')])).toEqual({ stage: 'working', source: 'auto' });
    expect(effectiveStage(row({ stage_override: 'done', stage_source: 'summary' }), [child('testing')])).toEqual({ stage: 'testing', source: 'child' });
    expect(effectiveStage(row({ stage_override: 'done', stage_source: 'summary' }), [])).toEqual({ stage: 'done', source: 'summary' });
    expect(effectiveStage(row({ stage_override: 'planning', stage_source: 'agent' }), [child('review')])).toEqual({ stage: 'planning', source: 'agent' });
    expect(effectiveStage(row({ kind: 'agterm', stage: 'review' }), [])).toEqual({ stage: 'working', source: 'auto' });
  });

  it('live children are active or waiting and not stale', () => {
    const now = Date.now();
    expect(isLiveChild({ role: null, status: 'active', waiting_reason: null, last_event_at: now }, now)).toBe(true);
    expect(isLiveChild({ role: null, status: 'waiting', waiting_reason: null, last_event_at: now }, now)).toBe(true);
    expect(isLiveChild({ role: null, status: 'idle', waiting_reason: null, last_event_at: now }, now)).toBe(false);
    expect(isLiveChild({ role: null, status: 'active', waiting_reason: null, last_event_at: now - 31 * 60_000 }, now)).toBe(false);
  });

  it('activity and attention', () => {
    const ctx = { stage: 'working' as const, hasPendingVote: false, liveChildren: [] };
    expect(activityOf(row({ status: 'ended' }), ctx)).toEqual({ activity: 'ended', attention: null });
    expect(activityOf(row({ status: 'waiting', waiting_reason: 'permission' }), ctx)).toEqual({ activity: 'attention', attention: 'permission' });
    expect(activityOf(row({ status: 'waiting', waiting_reason: 'blocked' }), ctx)).toEqual({ activity: 'attention', attention: 'blocked' });
    expect(activityOf(row({ status: 'active' }), { ...ctx, hasPendingVote: true })).toEqual({ activity: 'attention', attention: 'vote' });
    expect(activityOf(row({ status: 'idle', last_stop_at: 10, seen_at: 5 }), ctx)).toEqual({ activity: 'attention', attention: 'answered' });
    expect(activityOf(row({ status: 'idle', last_stop_at: 10, seen_at: 10 }), ctx)).toEqual({ activity: 'idle', attention: null });
    expect(activityOf(row({ status: 'idle', last_stop_at: 10 }), { ...ctx, stage: 'done' })).toEqual({ activity: 'idle', attention: null });
    expect(activityOf(row({ status: 'active' }), ctx)).toEqual({ activity: 'running', attention: null });
    const activeChild = { role: 'review', status: 'active' as const, waiting_reason: null, last_event_at: Date.now() };
    expect(activityOf(row({ status: 'idle', last_stop_at: 1, seen_at: 2 }), { ...ctx, liveChildren: [activeChild] })).toEqual({ activity: 'running', attention: null });
    const waitingChild = { ...activeChild, status: 'waiting' as const, waiting_reason: 'permission' };
    expect(activityOf(row({ status: 'idle' }), { ...ctx, liveChildren: [waitingChild] })).toEqual({ activity: 'attention', attention: 'permission' });
  });
});
