import { describe, expect, it } from 'vitest';
import type { Card } from '../../shared/types.js';
import { stepText } from './sessions.js';
import { setup } from '../test/helpers.js';

function hookBody(event: string, extra: Record<string, unknown> = {}) {
  return { session_id: 'w1', transcript_path: '/nonexistent/w1.jsonl', cwd: '/work/repo', hook_event_name: event, ...extra };
}

describe('live work on card', () => {
  it('describes tool steps', () => {
    expect(stepText('Bash', { command: 'npm test', description: 'Run tests' }, '/work/repo')).toBe('запускает: Run tests');
    expect(stepText('Bash', { command: 'npm   test' }, '/work/repo')).toBe('запускает: npm test');
    expect(stepText('Edit', { file_path: '/work/repo/server/src/a.ts' }, '/work/repo')).toBe('правит server/src/a.ts');
    expect(stepText('Read', { file_path: '/Users/x/other/b.ts' }, '/work/repo')).toBe('читает ~/other/b.ts');
    expect(stepText('mcp__claude-in-chrome__navigate', {}, '/work/repo')).toBe('chrome: navigate');
    expect(stepText('Weird', null, '/work/repo')).toBe('Weird');
    expect(stepText(null, {}, '/work/repo')).toBeNull();
  });

  it('keeps prompt and last step while active and clears step on Stop', async () => {
    const t = setup();
    const card = async () => (await t.json<Card>('GET', '/api/cards/w1')).body;
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart', { source: 'startup' }));
    await t.req('POST', '/api/hooks/UserPromptSubmit', hookBody('UserPromptSubmit', { prompt: '  почини логин  ' }));
    let c = await card();
    expect(c).toMatchObject({ activity: 'running', prompt: 'почини логин', step: null });
    expect(c.promptAt).toEqual(expect.any(Number));

    await t.req('POST', '/api/hooks/PostToolUse', hookBody('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.ts' } }));
    c = await card();
    expect(c).toMatchObject({ step: 'правит a.ts' });
    expect(c.stepAt).toEqual(expect.any(Number));

    await t.req('POST', '/api/hooks/PostToolUse', hookBody('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } }));
    expect((await card()).step).toBe('запускает: npm test');

    expect(c.stoppedAt).toBeNull();
    await t.req('POST', '/api/hooks/Stop', hookBody('Stop', { last_assistant_message: 'готово' }));
    c = await card();
    expect(c).toMatchObject({ prompt: 'почини логин', step: null, stepAt: null });
    expect(c.stoppedAt).toBeGreaterThanOrEqual(c.promptAt as number);

    await t.req('POST', '/api/hooks/UserPromptSubmit', hookBody('UserPromptSubmit', { prompt: 'дальше' }));
    expect((await card()).prompt).toBe('дальше');
  });
});
