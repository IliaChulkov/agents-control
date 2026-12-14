import { describe, expect, it } from 'vitest';
import type { Card, Journal } from '../../shared/types.js';
import type { GitRunner } from './git.js';
import { setup } from '../test/helpers.js';

type T = ReturnType<typeof setup>;

const DAY = 24 * 3600 * 1000;

function hook(t: T, event: string, id: string, cwd: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return t.req('POST', `/api/hooks/${event}`, { session_id: id, cwd, hook_event_name: event, ...extra }, headers);
}

describe('journal', () => {
  it('groups sessions, commits, votes and finished subtasks of a range by project', async () => {
    const calls: string[][] = [];
    const git: GitRunner = async (args, cwd) => {
      if (args[0] === 'log') {
        calls.push([cwd, ...args]);
        if (cwd !== '/work/alpha') return { code: 0, stdout: '' };
        return { code: 0, stdout: ['bbb2222\tbbb2222full\t1700000200\tAlice\tsecond\twith tab', 'aaa1111\taaa1111full\t1700000100\tBob\tfirst', 'aaa1111\taaa1111full\t1700000100\tBob\tfirst'].join('\n') };
      }
      if (args[0] === 'remote') return { code: 0, stdout: 'git@github.com:acme/alpha.git\n' };
      if (args[0] === 'config' && cwd === '/work/alpha') return { code: 0, stdout: 'me+agc@mail.dev\n' };
      return { code: 128, stdout: '' };
    };
    const t = setup({ git });
    const now = Date.now();
    await hook(t, 'SessionStart', 'a1', '/work/alpha');
    await hook(t, 'UserPromptSubmit', 'a1', '/work/alpha', { prompt: 'Сделай журнал' });
    await hook(t, 'Stop', 'a1', '/work/alpha', { last_assistant_message: 'ok' });
    await hook(t, 'UserPromptSubmit', 'a1', '/work/alpha', { prompt: 'еще' });
    await hook(t, 'SessionStart', 'b1', '/work/beta');
    await hook(t, 'UserPromptSubmit', 'b1', '/work/beta', { prompt: 'Бета задача' });
    await hook(t, 'SessionEnd', 'b1', '/work/beta');
    await hook(t, 'SessionStart', 'idle1', '/work/beta');
    await hook(t, 'SessionStart', 'kid', '/work/alpha', {}, { 'X-Agc-Parent': 'a1', 'X-Agc-Role': 'worker' });
    await hook(t, 'UserPromptSubmit', 'kid', '/work/alpha', { prompt: 'служебный' });

    const vote = await t.json<{ id: string }>('POST', '/api/votes', { config: { title: 'Что делаем', items: [{ id: 'x', title: 'X' }] }, claudeSessionId: 'a1' });
    await t.json('POST', `/api/votes/${vote.body.id}/answer`, { answer: { title: 'Что делаем', exported_at: 'now', counts: { approve: 1, reject: 0 }, comment_only: [], approve: [{ id: 'x', title: 'X' }] } });
    await t.json('POST', `/api/votes/${vote.body.id}/tasks`, {});
    await t.json('PATCH', '/api/tasks', { claudeSessionId: 'a1', extId: 'x', state: 'done' });

    const j = await t.json<Journal>('GET', `/api/journal?from=${now - 1000}&to=${now + DAY}`);
    expect(j.status).toBe(200);
    expect(j.body.totals).toEqual({ sessions: 2, prompts: 3, commits: 2, votes: 1, tasks: 1 });
    expect(j.body.projects.map((p) => p.name)).toEqual(['alpha', 'beta']);
    const [alpha, beta] = j.body.projects;
    expect(alpha.sessions).toEqual([{ id: 'a1', title: 'Сделай журнал', prompts: 2, answers: 1, firstAt: expect.any(Number), lastAt: expect.any(Number), ended: false }]);
    expect(alpha.commits).toEqual([
      { hash: 'aaa1111', subject: 'first', author: 'Bob', at: 1700000100000, url: 'https://github.com/acme/alpha/commit/aaa1111full' },
      { hash: 'bbb2222', subject: 'second\twith tab', author: 'Alice', at: 1700000200000, url: 'https://github.com/acme/alpha/commit/bbb2222full' },
    ]);
    expect(alpha.votes).toEqual([{ id: vote.body.id, title: 'Что делаем', answeredAt: expect.any(Number), counts: { approve: 1 } }]);
    expect(alpha.tasks).toEqual([{ cardId: 'a1', extId: 'x', title: 'X', doneAt: expect.any(Number) }]);
    expect(beta.sessions.map((s) => [s.id, s.prompts, s.ended])).toEqual([['b1', 1, true]]);
    expect(beta.commits).toEqual([]);
    const log = calls.find((c) => c[0] === '/work/alpha') as string[];
    expect(log).toContain(`--since=@${Math.floor((now - 1000) / 1000)}`);
    expect(log).toContain('--no-merges');
    expect(log).toContain('--branches');
    expect(log).toContain('--author=<me\\+agc@mail\\.dev>');
    expect(log).not.toContain('--all');
    expect((calls.find((c) => c[0] === '/work/beta') as string[]).some((a) => a.startsWith('--author'))).toBe(false);

    const empty = await t.json<Journal>('GET', `/api/journal?from=${now + DAY}&to=${now + 2 * DAY}`);
    expect(empty.body).toMatchObject({ projects: [], totals: { sessions: 0, prompts: 0, commits: 0, votes: 0, tasks: 0 } });

    expect((await t.json('GET', '/api/journal')).status).toBe(400);
    expect((await t.json('GET', `/api/journal?from=${now}&to=${now}`)).status).toBe(400);
    expect((await t.json('GET', `/api/journal?from=abc&to=${now}`)).status).toBe(400);
    expect((await t.json('GET', `/api/journal?from=${now}&to=${now + 40 * DAY}`)).status).toBe(400);
  });
});

describe('card signals', () => {
  const TAB = { 'X-Agterm-Session': 'TAB-S', 'X-Agterm-Pane': 'left' };
  const card = async (t: T) => (await t.json<Card>('GET', '/api/cards/s1')).body;
  const bash = (t: T, command: string, description?: string) => hook(t, 'PostToolUse', 's1', '/work/repo', { tool_name: 'Bash', tool_input: { command, ...(description ? { description } : {}) } }, TAB);

  it('marks a card that runs the same command again and again in one turn', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 's1', '/work/repo', {}, TAB);
    await hook(t, 'UserPromptSubmit', 's1', '/work/repo', { prompt: 'почини тесты' }, TAB);
    for (let i = 0; i < 4; i++) {
      await bash(t, 'npm  test', 'Run tests');
      await bash(t, `echo ${i}`);
    }
    expect((await card(t)).loop).toBeNull();
    await bash(t, 'npm test', 'Run tests');
    expect((await card(t)).loop).toEqual({ text: 'Run tests', count: 5 });
    await bash(t, 'npm test');
    expect((await card(t)).loop).toEqual({ text: 'npm test', count: 6 });
    await hook(t, 'PostToolUse', 's1', '/work/repo', { tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.ts' } }, TAB);
    expect((await card(t)).loop).toBeNull();
    for (let i = 0; i < 4; i++) {
      await bash(t, 'npm test');
      await hook(t, 'PostToolUse', 's1', '/work/repo', { tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.ts' } }, TAB);
    }
    await bash(t, 'npm test');
    expect((await card(t)).loop).toBeNull();

    await hook(t, 'Stop', 's1', '/work/repo', { last_assistant_message: 'не вышло' }, TAB);
    expect((await card(t)).loop).toBeNull();
    await hook(t, 'UserPromptSubmit', 's1', '/work/repo', { prompt: 'еще раз' }, TAB);
    await bash(t, 'npm test');
    expect((await card(t)).loop).toBeNull();
  });

  it('puts what the agent wants on the card as one plain line', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 's1', '/work/repo', {}, TAB);
    expect((await card(t)).ask).toBeNull();
    await hook(t, 'UserPromptSubmit', 's1', '/work/repo', { prompt: 'x' }, TAB);
    await hook(t, 'PreToolUse', 's1', '/work/repo', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Делаем **A** или `B`?', options: [{ label: 'A' }, { label: 'B' }] }] } }, TAB);
    expect(await card(t)).toMatchObject({ attention: 'question', ask: 'Делаем A или B?' });
    await hook(t, 'PostToolUse', 's1', '/work/repo', { tool_name: 'AskUserQuestion' }, TAB);
    expect((await card(t)).ask).toBeNull();
    await hook(t, 'Stop', 's1', '/work/repo', { last_assistant_message: `\n## Готово\n\n- пункт\n${'длинно '.repeat(60)}` }, TAB);
    expect(await card(t)).toMatchObject({ attention: 'answered', ask: 'Готово' });
    await hook(t, 'Stop', 's1', '/work/repo', { last_assistant_message: 'я '.repeat(200) }, TAB);
    expect((await card(t)).ask).toHaveLength(181);
    await t.json('POST', '/api/cards/s1/seen');
    expect((await card(t)).ask).toBeNull();
  });
});
