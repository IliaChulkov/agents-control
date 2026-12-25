import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Card, CardDetail, CardTask, StreamEvent } from '../../shared/types.js';
import { parseTrees } from './agterm.js';
import { ChatLog } from './chat.js';
import type { GitRunner } from './git.js';
import { setup, tick } from '../test/helpers.js';

type T = ReturnType<typeof setup>;

const PARENT_TAB = { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' };

function hook(t: T, event: string, id: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = PARENT_TAB) {
  return t.req('POST', `/api/hooks/${event}`, { session_id: id, cwd: '/work/repo', transcript_path: `/nonexistent/${id}.jsonl`, hook_event_name: event, ...extra }, headers);
}

const card = async (t: T, id: string) => (await t.json<Card>('GET', `/api/cards/${encodeURIComponent(id)}`)).body;
const cards = async (t: T, all = false) => (await t.json<Card[]>('GET', `/api/cards${all ? '?all=1' : ''}`)).body;

function tree(sessions: Record<string, unknown>[]) {
  return { ok: true, result: { tree: { workspaces: [{ name: 'ws', sessions }] } } };
}

describe('cards from hooks', () => {
  it('infers stage from hooks and keeps activity/attention with seen', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1', { source: 'startup' });
    let c = await card(t, 'p1');
    expect(c).toMatchObject({ id: 'p1', stage: 'working', stageSource: 'auto', activity: 'idle', attention: null, projectName: 'repo', titleSource: 'none', title: 'repo' });

    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'Сделай канбан\nподробнее', permission_mode: 'plan', session_title: 'Канбан-доска' });
    c = await card(t, 'p1');
    expect(c).toMatchObject({ stage: 'planning', activity: 'running', title: 'Канбан-доска', titleSource: 'session' });

    await hook(t, 'PreToolUse', 'p1', { tool_name: 'ExitPlanMode', tool_input: { plan: 'план' }, permission_mode: 'plan' });
    c = await card(t, 'p1');
    expect(c).toMatchObject({ stage: 'planning', activity: 'attention', attention: 'plan' });

    await hook(t, 'PostToolUse', 'p1', { tool_name: 'ExitPlanMode', permission_mode: 'plan' });
    c = await card(t, 'p1');
    expect(c).toMatchObject({ stage: 'working', activity: 'running', attention: null });

    await hook(t, 'PostToolUse', 'p1', { tool_name: 'Skill', tool_input: { skill: 'ag-test' }, permission_mode: 'default' });
    expect((await card(t, 'p1')).stage).toBe('testing');
    await hook(t, 'PostToolUse', 'p1', { tool_name: 'Skill', tool_input: { skill: 'code-review' }, permission_mode: 'default' });
    expect((await card(t, 'p1')).stage).toBe('review');
    await hook(t, 'PostToolUse', 'p1', { tool_name: 'Edit', permission_mode: 'default' });
    expect((await card(t, 'p1')).stage).toBe('working');
    await hook(t, 'PostToolUse', 'p1', { tool_name: 'mcp__claude-in-chrome__navigate', permission_mode: 'default' });
    expect((await card(t, 'p1')).stage).toBe('working');
    await hook(t, 'PostToolUse', 'p1', { tool_name: 'Skill', tool_input: { skill: 'ag-test' }, permission_mode: 'default' });
    expect((await card(t, 'p1')).stage).toBe('testing');

    await hook(t, 'Notification', 'p1', { notification_type: 'permission_prompt', message: 'can I?' });
    expect(await card(t, 'p1')).toMatchObject({ activity: 'attention', attention: 'permission' });
    await hook(t, 'PostToolUse', 'p1', { tool_name: 'Bash' });
    expect((await card(t, 'p1')).activity).toBe('running');

    await hook(t, 'Stop', 'p1', { last_assistant_message: 'готово' });
    expect(await card(t, 'p1')).toMatchObject({ activity: 'attention', attention: 'answered', stage: 'testing' });

    const seen = await t.json<Card>('POST', '/api/cards/p1/seen');
    expect(seen.body).toMatchObject({ activity: 'idle', attention: null });

    await hook(t, 'Stop', 'p1', { last_assistant_message: 'еще раз' });
    expect((await card(t, 'p1')).attention).toBe('answered');
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'дальше' });
    expect(await card(t, 'p1')).toMatchObject({ activity: 'running', attention: null, title: 'Канбан-доска' });

    await hook(t, 'SessionEnd', 'p1', { reason: 'exit' });
    expect((await card(t, 'p1')).activity).toBe('ended');
    expect((await t.json('POST', '/api/cards/nope/seen')).status).toBe(404);
  });

  it('agterm completed -> idle on a claude pane counts as seen', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'x' });
    await hook(t, 'Stop', 'p1', { last_assistant_message: 'y' });
    const tab = (status?: string) => parseTrees([tree([{ id: 'TAB-P', name: 'my tab', cwd: '/work/repo', foreground: ['claude'], ...(status ? { status, statusPane: 'left' } : {}) }])]);
    t.agterm.tabs.set('TAB-P', 'my tab');
    await t.services.sessions.syncAgterm(tab('completed'));
    expect(await card(t, 'p1')).toMatchObject({ attention: 'answered', agtermTabName: 'my tab', title: 'x', canMessage: true });
    await t.services.sessions.syncAgterm(tab());
    expect(await card(t, 'p1')).toMatchObject({ activity: 'idle', attention: null });
  });

  it('agent override holds until UserPromptSubmit, auto drops it, title/summary priority', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'первый промпт' });
    expect(await card(t, 'p1')).toMatchObject({ title: 'первый промпт', titleSource: 'prompt' });

    const patched = await t.json<Card>('PATCH', '/api/cards/self', { claudeSessionId: 'p1', stage: 'review', title: 'Свое название', summary: 'жду ревью' });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ stage: 'review', stageSource: 'agent', title: 'Свое название', titleSource: 'agent', summary: 'жду ревью', summarySource: 'agent' });
    await hook(t, 'PostToolUse', 'p1', { tool_name: 'Edit' });
    expect(await card(t, 'p1')).toMatchObject({ stage: 'review', stageSource: 'agent' });
    expect((await card(t, 'p1')).emoji).toBeNull();
    expect((await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'p1', emoji: 'nope' })).status).toBe(400);
    expect((await t.json<Card>('PATCH', '/api/cards/self', { claudeSessionId: 'p1', emoji: '🚀' })).body.emoji).toBe('🚀');
    t.db.prepare(`UPDATE sessions SET summary_emoji = '🧪' WHERE id = 'p1'`).run();
    expect((await card(t, 'p1')).emoji).toBe('🚀');
    expect((await t.json<Card>('PATCH', '/api/cards/self', { claudeSessionId: 'p1', emoji: '' })).body.emoji).toBe('🧪');

    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'еще' });
    expect(await card(t, 'p1')).toMatchObject({ stage: 'working', stageSource: 'auto', title: 'Свое название' });

    await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'p1', stage: 'done' });
    expect((await card(t, 'p1')).stage).toBe('done');
    await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'p1', stage: 'auto' });
    expect(await card(t, 'p1')).toMatchObject({ stage: 'working', stageSource: 'auto' });

    await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'p1', title: '' });
    expect((await card(t, 'p1')).titleSource).toBe('prompt');

    expect((await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'p1', stage: 'bogus' })).status).toBe(400);
    expect((await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'zzz', cwd: '/nowhere' })).status).toBe(409);
    const byTab = await t.json<Card>('PATCH', '/api/cards/self', { agtermSessionId: 'TAB-P', agtermPane: 'left', summary: 'через вкладку' });
    expect(byTab.body).toMatchObject({ id: 'p1', summary: 'через вкладку' });
  });

  it('hide, filters and sorting', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'a', {}, {});
    await hook(t, 'SessionStart', 'b', {}, {});
    await hook(t, 'UserPromptSubmit', 'b', { prompt: 'run' }, {});
    await hook(t, 'SessionStart', 'c', {}, {});
    await hook(t, 'PreToolUse', 'c', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '?' }] } }, {});
    await hook(t, 'SessionStart', 'old', {}, {});
    for (const id of ['a', 'old']) t.services.sessions.update(id, { title: id });
    await hook(t, 'SessionEnd', 'old', {}, {});
    t.db.prepare('UPDATE sessions SET last_event_at = ? WHERE id = ?').run(Date.now() - 25 * 3600 * 1000, 'old');
    await hook(t, 'SessionStart', 'stale-done', {}, { ...PARENT_TAB, 'X-Agterm-Session': 'TAB-STALE' });
    await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'stale-done', stage: 'done' });
    t.db.prepare('UPDATE sessions SET last_event_at = ? WHERE id = ?').run(Date.now() - 25 * 3600 * 1000, 'stale-done');

    expect((await cards(t)).map((c) => c.id)).toEqual(['c', 'b', 'a']);
    t.agterm.tabs.set('TAB-STALE', 'open tab');
    expect((await cards(t)).map((c) => c.id)).toEqual(['c', 'b', 'a', 'stale-done']);
    t.agterm.tabs.delete('TAB-STALE');
    expect((await t.json('POST', '/api/cards/a/hide', { hidden: true })).status).toBe(409);
    await hook(t, 'SessionEnd', 'a', {}, {});
    const hidden = await t.json<Card>('POST', '/api/cards/a/hide', { hidden: true });
    expect(hidden.body.hidden).toBe(true);
    expect((await cards(t)).map((c) => c.id)).toEqual(['c', 'b']);
    t.db.prepare('UPDATE sessions SET hidden = 1 WHERE id = ?').run('b');
    expect((await cards(t)).map((c) => c.id)).toEqual(['c', 'b']);
    await hook(t, 'SessionStart', 'a', { source: 'resume' }, {});
    expect((await cards(t)).map((c) => c.id)).not.toContain('a');
    expect(t.db.prepare('SELECT hidden FROM sessions WHERE id = ?').get('a')).toEqual({ hidden: 1 });
    await hook(t, 'UserPromptSubmit', 'a', { prompt: 'снова' }, {});
    expect((await cards(t)).map((c) => c.id)).toContain('a');
    expect(t.db.prepare('SELECT hidden, quiet_resume_at FROM sessions WHERE id = ?').get('a')).toEqual({ hidden: 0, quiet_resume_at: null });
    await hook(t, 'SessionEnd', 'a', {}, {});
    await t.json('POST', '/api/cards/a/hide', { hidden: true });
    await hook(t, 'SessionStart', 'a', { source: 'resume' });
    expect((await cards(t)).map((c) => c.id)).toContain('a');
    expect(t.db.prepare('SELECT hidden FROM sessions WHERE id = ?').get('a')).toEqual({ hidden: 0 });
    await hook(t, 'SessionEnd', 'a', {}, {});
    await t.json('POST', '/api/cards/a/hide', { hidden: true });
    expect((await cards(t, true)).map((c) => c.id).sort()).toEqual(['a', 'b', 'c', 'old', 'stale-done']);
    expect((await t.json('POST', '/api/cards/a/hide', {})).status).toBe(400);
    await t.json('POST', '/api/cards/a/hide', { hidden: false });
    expect((await cards(t)).map((c) => c.id)).toContain('a');
  });

  it('a resume outside agterm without a prompt makes no card', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'ide', { source: 'resume' }, {});
    expect((await cards(t, true)).map((c) => c.id)).not.toContain('ide');
    await hook(t, 'SessionStart', 'fresh', { source: 'startup' }, {});
    expect((await cards(t)).map((c) => c.id)).toContain('fresh');
    await hook(t, 'UserPromptSubmit', 'ide', { prompt: 'продолжим' }, {});
    expect(await card(t, 'ide')).toMatchObject({ hidden: false });
    expect((await cards(t)).map((c) => c.id)).toContain('ide');
  });

  it('a quiet resume of a known card hides it until pinned or prompted', async () => {
    const t = setup();
    await hook(t, 'UserPromptSubmit', 'pin', { prompt: 'задача' }, {});
    await hook(t, 'SessionEnd', 'pin', {}, {});
    await hook(t, 'SessionStart', 'pin', { source: 'resume' }, {});
    expect(await card(t, 'pin')).toMatchObject({ hidden: true, activity: 'idle' });
    await t.json('POST', '/api/cards/pin/pin', { pinned: true });
    expect((await cards(t)).map((c) => c.id)).toContain('pin');
  });

  it('branch from git branch --show-current, cached', async () => {
    let calls = 0;
    const git: GitRunner = async (args) => {
      if (args[0] === 'branch' && args[1] === '--show-current') {
        calls++;
        return { code: 0, stdout: 'feature/kanban\n' };
      }
      return { code: 128, stdout: '' };
    };
    const t = setup({ git });
    await hook(t, 'SessionStart', 'p1');
    expect((await cards(t))[0].branch).toBe('feature/kanban');
    expect((await card(t, 'p1')).branch).toBe('feature/kanban');
    await cards(t);
    expect(calls).toBe(1);
  });

  it('detail has the PR of the branch and the YouTrack base URL', async () => {
    const git: GitRunner = async (args) => (args[0] === 'branch' && args[1] === '--show-current' ? { code: 0, stdout: 'dev/WEB-5\n' } : { code: 128, stdout: '' });
    const asked: string[] = [];
    const t = setup({
      git,
      home: '/nonexistent/home',
      prLookup: async ({ cwd, branch, issue }) => {
        asked.push(`${cwd}:${branch}:${issue}`);
        return { number: 42, url: 'https://github.com/o/r/pull/42', state: 'open', draft: false };
      },
    });
    await hook(t, 'SessionStart', 'p1');
    await cards(t);
    const d = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(d.pr).toEqual({ number: 42, url: 'https://github.com/o/r/pull/42', state: 'open', draft: false });
    expect(d.ytBase).toBe('');
    expect(asked).toEqual(['/work/repo:dev/WEB-5:WEB-5']);
  });
});

describe('child sessions', () => {
  const CHILD_TAB = { 'X-Agterm-Session': 'TAB-C', 'X-Agterm-Pane': 'left' };
  const childHeaders = (role: string, task?: string, tab = CHILD_TAB) => ({ ...tab, 'X-Agc-Parent': 'p1', 'X-Agc-Role': role, ...(task ? { 'X-Agc-Task': task } : {}) });

  it('are hidden from the board and lift stage/activity into the parent', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'большая задача' });
    await hook(t, 'Stop', 'p1');
    await t.json('POST', '/api/cards/p1/seen');

    await hook(t, 'SessionStart', 'c1', {}, childHeaders('review', 'T1'));
    await hook(t, 'UserPromptSubmit', 'c1', { prompt: 'review it' }, childHeaders('review', 'T1'));
    expect((await cards(t)).map((c) => c.id)).toEqual(['p1']);
    const childDetail = await t.json<CardDetail>('GET', '/api/cards/c1');
    expect(childDetail.status).toBe(200);
    expect(childDetail.body).toMatchObject({ id: 'c1', parentId: 'p1', busy: true });
    expect(childDetail.body.parentTitle).toBeTruthy();
    let c = await card(t, 'p1');
    expect(c).toMatchObject({ stage: 'review', stageSource: 'child', activity: 'running', busy: false, activeChildren: 1, childRoles: ['review'] });

    await hook(t, 'Notification', 'c1', { notification_type: 'permission_prompt', message: 'perm' }, childHeaders('review', 'T1'));
    expect(await card(t, 'p1')).toMatchObject({ activity: 'attention', attention: 'permission' });

    await hook(t, 'PostToolUse', 'c1', { tool_name: 'Bash' }, childHeaders('review', 'T1'));
    await hook(t, 'Stop', 'c1', {}, childHeaders('review', 'T1'));
    c = await card(t, 'p1');
    expect(c).toMatchObject({ stage: 'working', stageSource: 'auto', activity: 'idle', activeChildren: 0, childRoles: [] });

    const detail = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(detail.children).toEqual([expect.objectContaining({ id: 'c1', role: 'review', taskExtId: 'T1', status: 'idle' })]);
  });

  it('child and parent SessionStart in the same tab do not end each other; parent may arrive later', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'c1', {}, childHeaders('testing', undefined, PARENT_TAB));
    await hook(t, 'UserPromptSubmit', 'c1', { prompt: 'test' }, childHeaders('testing', undefined, PARENT_TAB));
    expect(await cards(t)).toEqual([]);

    await hook(t, 'SessionStart', 'p1');
    expect(t.services.sessions.row('c1')?.status).toBe('active');
    await hook(t, 'SessionStart', 'c2', {}, childHeaders('worker', undefined, PARENT_TAB));
    expect(t.services.sessions.row('p1')?.status).toBe('idle');
    const c = await card(t, 'p1');
    expect(c).toMatchObject({ stage: 'testing', stageSource: 'child', activeChildren: 1, childRoles: ['testing'] });

    const resolved = await t.json('POST', '/api/resolve-session', { claudeSessionId: 'c1' });
    expect(resolved.body.sessionId).toBe('p1');
  });

  it('a session that later reports a parent turns into a child and the card is removed', async () => {
    const t = setup();
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'SessionStart', 'x', {}, CHILD_TAB);
    await tick(20);
    expect(events.some((e) => e.type === 'card.updated' && e.card.id === 'x')).toBe(true);
    await hook(t, 'PostToolUse', 'x', { tool_name: 'Bash' }, { ...CHILD_TAB, 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker' });
    await tick(20);
    expect(events).toContainEqual({ type: 'card.removed', id: 'x' });
    expect((await cards(t)).map((c) => c.id)).toEqual(['p1']);
  });

  it('agc from a child writes into the parent card', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'SessionStart', 'c1', {}, childHeaders('worker', 'T1'));
    const res = await t.json<Card>('PATCH', '/api/cards/self', { claudeSessionId: 'c1', summary: 'от ребенка' });
    expect(res.body).toMatchObject({ id: 'p1', summary: 'от ребенка' });
    const task = await t.json('PATCH', '/api/tasks', { claudeSessionId: 'c1', extId: 'T1', title: 'подзадача', state: 'in_progress' });
    expect(task.body).toMatchObject({ sessionId: 'p1', extId: 'T1' });
    await hook(t, 'UserPromptSubmit', 'c1', { prompt: 'go' }, childHeaders('worker', 'T1'));
    const detail = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(detail.taskList).toEqual([expect.objectContaining({ extId: 'T1', liveChildren: 1, state: 'in_progress' })]);
    expect(detail.tasks).toEqual({ total: 1, done: 0, active: 1 });
  });
});

describe('votes in the inbox', () => {
  const config = { title: 'Выбор макета', items: [{ id: 'A', title: 'Макет A' }] };

  it('keeps an older vote available without masking a new turn, a working child or a new reply', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    const { id } = await t.services.votes.create({ config, claudeSessionId: 'p1' }, Date.now() - 1000);
    expect(await card(t, 'p1')).toMatchObject({ attention: 'vote', openVotes: 1 });
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'Сделай другие макеты' });
    expect(await card(t, 'p1')).toMatchObject({ activity: 'running', attention: null, openVotes: 1, pendingVotes: {} });
    const headers = { 'X-Agterm-Session': 'TAB-C', 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker' };
    await hook(t, 'SessionStart', 'c1', {}, headers);
    await hook(t, 'UserPromptSubmit', 'c1', { prompt: 'Подготовь варианты' }, headers);
    await hook(t, 'Stop', 'p1', { last_assistant_message: 'Передал дизайнеру' });
    expect((await card(t, 'p1')).attention).toBe('answered');
    const seen = await t.json<Card>('POST', '/api/cards/p1/seen');
    expect(seen.body).toMatchObject({ activity: 'running', attention: null, activeChildren: 1 });
    const next = await t.services.votes.create({ config, claudeSessionId: 'c1' });
    await tick(2);
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: '<task-notification>done</task-notification>' });
    const detail = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(detail.prompt).toBe('Сделай другие макеты');
    expect(detail.attention).toBe('vote');
    expect(Object.keys(detail.pendingVotes)).toEqual([next.id]);
    expect(detail.votes.map((v) => v.id)).toEqual([next.id, id]);
    t.services.votes.update(id, { config: { ...config, title: 'Новые макеты' } });
    expect(Object.keys((await card(t, 'p1')).pendingVotes).sort()).toEqual([id, next.id].sort());
  });

  it('dismisses only explicitly seen vote versions and resurfaces updates at the same URL', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    const { id } = await t.services.votes.create({ config, claudeSessionId: 'p1' });
    await hook(t, 'Stop', 'p1', { last_assistant_message: 'Готово' });
    const opened = (await t.json<Card>('POST', '/api/cards/p1/seen')).body;
    expect(opened.attention).toBe('vote');
    const dismiss = async (c: Card) => (await t.json<Card>('POST', '/api/cards/p1/seen', { votes: c.pendingVotes })).body;
    expect(await dismiss(opened)).toMatchObject({ activity: 'idle', attention: null, openVotes: 1 });
    expect(t.services.votes.require(id)).toMatchObject({ status: 'open', answer: null });
    expect(t.agterm.sent).toEqual([]);
    t.services.votes.update(id, { config: { ...config, title: 'Другие макеты' } });
    const updated = await dismiss(opened);
    expect(updated.attention).toBe('vote');
    expect(updated.pendingVotes[id]).toBeGreaterThan(opened.pendingVotes[id]);
    const next = await t.services.votes.create({ config, claudeSessionId: 'p1' });
    const remaining = await dismiss(updated);
    expect(Object.keys(remaining.pendingVotes)).toEqual([next.id]);
    expect(await dismiss(remaining)).toMatchObject({ activity: 'idle', attention: null, openVotes: 2 });
  });
});

describe('votes -> tasks', () => {
  const config = {
    title: 'Что делаем',
    items: [
      { id: 'A', title: 'Пункт A' },
      { id: 'B', title: 'Пункт B' },
      { id: 'C', title: 'Пункт C' },
    ],
  };
  const answer = {
    title: 'Что делаем',
    exported_at: '2026-11-19T10:00:00.000Z',
    counts: { approve: 2, reject: 1 },
    approve: [
      { id: 'A', title: 'Пункт A', comment: 'аккуратно' },
      { id: 'B', title: 'Пункт B' },
    ],
    reject: [{ id: 'C', title: 'Пункт C' }],
    comment_only: [],
  };

  it('creates tasks from approved rows on the vote card and shows them in the detail', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'SessionStart', 'c1', {}, { 'X-Agterm-Session': 'TAB-C', 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker' });
    const created = await t.json<{ id: string }>('POST', '/api/votes', { config, claudeSessionId: 'c1' });
    expect(created.status).toBe(200);
    const vote = await t.json('GET', `/api/votes/${created.body.id}`);
    expect(vote.body.sessionId).toBe('p1');
    expect(await card(t, 'p1')).toMatchObject({ openVotes: 1, activity: 'attention', attention: 'vote' });

    expect((await t.json('POST', `/api/votes/${created.body.id}/tasks`, {})).status).toBe(409);
    await t.json('POST', `/api/votes/${created.body.id}/answer`, { answer });
    const tasks = await t.json<CardTask[]>('POST', `/api/votes/${created.body.id}/tasks`, {});
    expect(tasks.status).toBe(200);
    expect(tasks.body.map((x) => [x.extId, x.title, x.state, x.note, x.sessionId, x.liveChildren])).toEqual([
      ['A', 'Пункт A', 'todo', 'аккуратно', 'p1', 0],
      ['B', 'Пункт B', 'todo', null, 'p1', 0],
    ]);
    await t.json('PATCH', '/api/tasks', { claudeSessionId: 'p1', extId: 'A', state: 'done' });
    const again = await t.json<CardTask[]>('POST', `/api/votes/${created.body.id}/tasks`, { decision: 'approve' });
    expect(again.body.map((x) => x.state)).toEqual(['done', 'todo']);
    const rejected = await t.json<CardTask[]>('POST', `/api/votes/${created.body.id}/tasks`, { decision: 'reject' });
    expect(rejected.body.map((x) => x.extId)).toEqual(['C']);
    expect((await t.json<CardTask[]>('POST', `/api/votes/${created.body.id}/tasks`, { decision: 'later' })).body).toEqual([]);

    const detail = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(detail.taskList.map((x) => [x.extId, x.position])).toEqual([
      ['C', 2],
      ['B', 1],
      ['A', 0],
    ]);
    expect(detail.tasks).toEqual({ total: 3, done: 1, active: 0 });
    expect(detail.votes).toEqual([expect.objectContaining({ id: created.body.id, status: 'answered' })]);
    expect(detail.openVotes).toBe(0);
    expect(detail.board).toBeNull();
    expect(detail.git).toBeNull();
    expect((await t.json('POST', '/api/votes/missing/tasks', {})).status).toBe(404);
  });

  it('409 when the vote has no card', async () => {
    const t = setup();
    const created = await t.json<{ id: string }>('POST', '/api/votes', { config });
    await t.json('POST', `/api/votes/${created.body.id}/answer`, { answer });
    expect((await t.json('POST', `/api/votes/${created.body.id}/tasks`, {})).status).toBe(409);
  });

  it('status import goes to the card board and stays separate per card', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1', {}, {});
    await hook(t, 'SessionStart', 'p2', {}, {});
    const status = { title: 'Работы', target_branch: 'feat/x', base: 'main', tasks: [{ id: '1', title: 'один', state: 'in_progress', branch: 'feat/1' }] };
    expect((await t.json('PUT', '/api/tasks/import', { status, claudeSessionId: 'p1', cwd: '/work/repo' })).status).toBe(200);
    expect((await t.json('PUT', '/api/tasks/import', { status: { ...status, tasks: [{ id: '1', title: 'другой' }] }, claudeSessionId: 'p2', cwd: '/work/repo' })).status).toBe(200);
    const d1 = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    const d2 = (await t.json<CardDetail>('GET', '/api/cards/p2')).body;
    expect(d1.board).toMatchObject({ title: 'Работы', targetBranch: 'feat/x', base: 'main' });
    expect(d1.taskList.map((x) => x.title)).toEqual(['один']);
    expect(d2.taskList.map((x) => x.title)).toEqual(['другой']);
    expect(d1.tasks).toEqual({ total: 1, done: 0, active: 1 });
  });
});

describe('agterm-kind cards and stream', () => {
  it('agterm tabs with agents are cards with stage working and status-based activity', async () => {
    const t = setup();
    const snap = (status?: string) => parseTrees([tree([{ id: 'TAB-X', name: 'codex tab', cwd: '/work/repo', foreground: ['codex'], ...(status ? { status, statusPane: 'left' } : {}) }])]);
    await t.services.sessions.syncAgterm(snap('active'));
    const id = 'agterm:TAB-X:left';
    expect(await card(t, id)).toMatchObject({ agent: 'codex', stage: 'working', activity: 'running', title: 'codex tab', titleSource: 'tab' });
    await t.services.sessions.syncAgterm(snap('blocked'));
    expect(await card(t, id)).toMatchObject({ activity: 'attention', attention: 'blocked' });
    await t.services.sessions.syncAgterm(snap('completed'));
    expect(await card(t, id)).toMatchObject({ activity: 'attention', attention: 'answered' });
    await t.services.sessions.syncAgterm(snap());
    expect(await card(t, id)).toMatchObject({ activity: 'idle', attention: null });
    expect((await cards(t)).map((c) => c.id)).toEqual([id]);
  });

  it('an old agterm pane link resolves to the claude session that replaced the pane card', async () => {
    const t = setup();
    await t.services.sessions.syncAgterm(parseTrees([tree([{ id: 'TAB-P', name: 'cc tab', cwd: '/work/repo', foreground: ['claude'] }])]));
    expect((await cards(t)).map((c) => c.id)).toContain('agterm:TAB-P:left');
    await hook(t, 'SessionStart', 'c1');
    expect((await cards(t)).map((c) => c.id)).not.toContain('agterm:TAB-P:left');
    expect(await card(t, 'agterm:TAB-P:left')).toMatchObject({ id: 'c1' });
    expect((await t.req('GET', `/api/cards/${encodeURIComponent('agterm:TAB-NONE:left')}`)).status).toBe(404);
  });

  it('one claude session resumed in two tabs stays on its first tab and the second tab card warns', async () => {
    const t = setup();
    const TAB_Q = { 'X-Agterm-Session': 'TAB-Q', 'X-Agterm-Pane': 'left' };
    const snap = () =>
      parseTrees([
        tree([
          { id: 'TAB-P', name: 'first tab', cwd: '/work/repo', foreground: ['claude'] },
          { id: 'TAB-Q', name: 'second tab', cwd: '/work/repo', foreground: ['claude'] },
        ]),
      ]);
    t.agterm.tabs.set('TAB-P', 'first tab');
    t.agterm.tabs.set('TAB-Q', 'second tab');
    t.agterm.foregrounds.set('TAB-P:left', 'claude');
    t.agterm.foregrounds.set('TAB-Q:left', 'claude');
    await hook(t, 'SessionStart', 'c1');
    await hook(t, 'Stop', 'c1', { last_assistant_message: 'ответ первой вкладки' });
    await t.services.sessions.syncAgterm(snap());

    await hook(t, 'SessionStart', 'c1', { source: 'resume' }, TAB_Q);
    await hook(t, 'UserPromptSubmit', 'c1', { prompt: 'вопрос второй вкладки' }, TAB_Q);
    await hook(t, 'Stop', 'c1', { last_assistant_message: 'ответ второй вкладки' }, TAB_Q);
    await t.services.sessions.syncAgterm(snap());

    const owner = (await t.json<CardDetail>('GET', '/api/cards/c1')).body;
    expect(owner).toMatchObject({ agtermSessionId: 'TAB-P', lastMessage: { text: 'ответ первой вкладки' } });
    expect(owner.duplicates).toEqual([{ id: 'agterm:TAB-Q:left', title: 'second tab', agtermTabName: 'second tab' }]);
    const second = (await t.json<CardDetail>('GET', `/api/cards/${encodeURIComponent('agterm:TAB-Q:left')}`)).body;
    expect(second).toMatchObject({ id: 'agterm:TAB-Q:left', duplicateOf: { id: 'c1', agtermTabName: 'first tab' } });

    await hook(t, 'SessionEnd', 'c1', {}, TAB_Q);
    expect((await t.json<CardDetail>('GET', '/api/cards/c1')).body).toMatchObject({ attention: 'answered', duplicates: [] });

    t.agterm.foregrounds.set('TAB-P:left', 'zsh');
    await hook(t, 'SessionStart', 'c1', { source: 'resume' }, TAB_Q);
    expect(await card(t, 'c1')).toMatchObject({ agtermSessionId: 'TAB-Q' });
  });

  describe('the first tab of a session resumed in two tabs goes away', () => {
    const TAB_Q = { 'X-Agterm-Session': 'TAB-Q', 'X-Agterm-Pane': 'left' };
    const both = () =>
      parseTrees([
        tree([
          { id: 'TAB-P', name: 'first tab', cwd: '/work/repo', foreground: ['claude'] },
          { id: 'TAB-Q', name: 'second tab', cwd: '/work/repo', foreground: ['claude'] },
        ]),
      ]);
    const onlySecond = () => parseTrees([tree([{ id: 'TAB-Q', name: 'second tab', cwd: '/work/repo', foreground: ['claude'] }])]);
    async function twoTabs() {
      const t = setup();
      t.agterm.tabs.set('TAB-P', 'first tab');
      t.agterm.tabs.set('TAB-Q', 'second tab');
      t.agterm.foregrounds.set('TAB-P:left', 'claude');
      t.agterm.foregrounds.set('TAB-Q:left', 'claude');
      await hook(t, 'SessionStart', 'c1');
      await hook(t, 'Stop', 'c1', { last_assistant_message: 'ответ' });
      await t.services.sessions.syncAgterm(both());
      await hook(t, 'SessionStart', 'c1', { source: 'resume' }, TAB_Q);
      await t.services.sessions.syncAgterm(both());
      expect(await card(t, 'agterm:TAB-Q:left')).toMatchObject({ id: 'agterm:TAB-Q:left', duplicateOf: { id: 'c1' } });
      return t;
    }

    it('claude exits in the first tab: the card moves to the second tab', async () => {
      const t = await twoTabs();
      await hook(t, 'SessionEnd', 'c1');
      expect(await card(t, 'c1')).toMatchObject({ agtermSessionId: 'TAB-Q', agtermTabName: 'second tab', duplicates: [], lastMessage: { text: 'ответ' } });
      expect((await t.json<CardDetail>('GET', '/api/cards/c1')).body.endedAt).toBeNull();
      expect((await cards(t)).map((c) => c.id)).not.toContain('agterm:TAB-Q:left');
      expect(await card(t, 'agterm:TAB-Q:left')).toMatchObject({ id: 'c1' });
    });

    it('the first tab closes: the card moves to the second tab', async () => {
      const t = await twoTabs();
      t.agterm.tabs.delete('TAB-P');
      await t.services.sessions.syncAgterm(onlySecond());
      expect(await card(t, 'c1')).toMatchObject({ agtermSessionId: 'TAB-Q', duplicates: [] });
      expect((await t.json<CardDetail>('GET', '/api/cards/c1')).body.endedAt).toBeNull();
      expect((await cards(t)).map((c) => c.id)).not.toContain('agterm:TAB-Q:left');
    });

    it('the second tab runs a shell by then: the card ends as before', async () => {
      const t = await twoTabs();
      t.agterm.foregrounds.set('TAB-Q:left', 'zsh');
      await hook(t, 'SessionEnd', 'c1');
      expect(await card(t, 'c1')).toMatchObject({ agtermSessionId: 'TAB-P' });
      expect((await t.json<CardDetail>('GET', '/api/cards/c1')).body.endedAt).not.toBeNull();
    });
  });

  it('keeps new child registrations across a stale agterm scan during a batch launch', async () => {
    const t = setup();
    const { sessions } = t.services;
    const parent = 'agterm:S0:left';
    const scan = (last: number, scanStartedAt: number) => {
      const tabs = Array.from({ length: last + 1 }, (_, i) => ({ id: 'S' + i, cwd: '/work/repo', foreground: ['codex'] }));
      return parseTrees([tree(tabs)], [], scanStartedAt);
    };
    const register = (i: number, at: number) => sessions.registerAgtermChild({
      agtermSessionId: 'S' + i, pane: 'left', parentSessionId: parent, role: 'review', taskExtId: 'S' + i,
    }, at);
    await sessions.syncAgterm(scan(0, 100), 110);
    for (const i of [1, 2, 3]) register(i, 110 + i);
    const stale = scan(3, 120);
    register(4, 120);
    register(5, 121);
    await sessions.syncAgterm(stale, 150);
    register(6, 160);
    await sessions.syncAgterm(scan(6, 170), 180);
    expect((await cards(t)).map((c) => c.id)).toEqual([parent]);
    const children = (await t.json<CardDetail>('GET', '/api/cards/' + encodeURIComponent(parent))).body.children;
    expect(children.map((child) => child.taskExtId).sort()).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6']);

    const partial = parseTrees([tree([{ id: 'S1', cwd: '/work/repo', foreground: ['codex'] }]), { ok: true, result: {} }], [], 190);
    await sessions.syncAgterm(partial, 200);
    expect(sessions.row(parent)?.status).toBe('idle');
    expect(sessions.row('agterm:S4:left')?.parent_session_id).toBe(parent);
    await sessions.syncAgterm(scan(6, 210), 220);
    expect((await cards(t)).map((c) => c.id)).toEqual([parent]);
    await sessions.syncAgterm({ ...scan(0, 221), partial: true, closedTabs: new Set(['S5']) }, 225);
    expect(sessions.row('agterm:S5:left')).toBeNull();
    expect(t.db.prepare('SELECT task_ext_id FROM agterm_children ORDER BY task_ext_id').pluck().all()).toEqual(['S1', 'S2', 'S3', 'S4', 'S6']);
    await sessions.syncAgterm(scan(0, 230), 240);
    expect(t.db.prepare('SELECT * FROM agterm_children').all()).toEqual([]);
  });

  it('uses a registration received during project resolution before publishing the card', async () => {
    const t = setup();
    const { sessions } = t.services;
    const snap = (child: string) => {
      const state = parseTrees([tree(['P', child].map((id) => ({ id, cwd: '/work/repo', foreground: ['codex'] })))]);
      state.panes[1].thread = { path: '/missing/shared-history.jsonl', name: null, turn: new ChatLog().turn };
      return state;
    };
    await sessions.syncAgterm(snap('OLD'));
    await sessions.syncAgterm(parseTrees([tree([{ id: 'P', cwd: '/work/repo', foreground: ['codex'] }])]));
    const sync = sessions.syncAgterm(snap('C'));
    sessions.registerAgtermChild({ agtermSessionId: 'C', pane: 'left', parentSessionId: 'agterm:P:left', role: 'review', taskExtId: 'S1' });
    await sync;
    expect(sessions.row('agterm:OLD:left')).toMatchObject({ status: 'ended', parent_session_id: null });
    expect((await cards(t)).map((c) => c.id)).not.toContain('agterm:C:left');
    expect(sessions.row('agterm:C:left')?.task_ext_id).toBe('S1');
  });

  it('registered agterm child tabs (codex reviewers) are hidden and roll up into the parent', async () => {
    const t = setup();
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'фича' });
    const snap = parseTrees([tree([{ id: 'TAB-R', name: 'review codex', cwd: '/work/repo', foreground: ['codex'], status: 'active', statusPane: 'left' }])]);
    await t.services.sessions.syncAgterm(snap);
    expect((await cards(t)).map((c) => c.id)).toContain('agterm:TAB-R:left');

    const reg = await t.req('POST', '/api/agterm-children', { agtermSessionId: 'TAB-R', agtermPane: 'left', parentSessionId: 'p1', role: 'review' });
    expect(reg.status).toBe(204);
    expect((await cards(t)).map((c) => c.id)).not.toContain('agterm:TAB-R:left');
    expect(await card(t, 'p1')).toMatchObject({ activeChildren: 1, childRoles: ['review'], stage: 'review' });

    await t.services.sessions.syncAgterm(parseTrees([tree([{ id: 'TAB-N', name: 'new codex', cwd: '/work/repo', foreground: ['codex'] }])]));
    expect((await t.req('POST', '/api/agterm-children', { agtermSessionId: 'TAB-M', parentSessionId: 'p1', role: 'testing' })).status).toBe(204);
    await t.services.sessions.syncAgterm(parseTrees([tree([{ id: 'TAB-M', name: 'tester', cwd: '/work/repo', foreground: ['codex'], status: 'active', statusPane: 'left' }])]));
    expect((await cards(t)).map((c) => c.id)).not.toContain('agterm:TAB-M:left');
    expect(await card(t, 'p1')).toMatchObject({ activeChildren: 1, childRoles: ['testing'] });

    await t.services.sessions.syncAgterm(parseTrees([tree([])], [], Date.now() + 1));
    expect(t.services.db.prepare('SELECT count(*) AS n FROM agterm_children').get()).toEqual({ n: 0 });
    expect((await t.req('POST', '/api/agterm-children', { agtermSessionId: 'TAB-M' })).status).toBe(400);
  });

  it('card.updated is debounced per card and card.removed fires when a card goes away', async () => {
    const t = setup({ cardDebounceMs: 30 });
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'a' });
    await hook(t, 'PreToolUse', 'p1', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '?' }] } });
    await tick(60);
    const updates = events.filter((e) => e.type === 'card.updated');
    expect(updates.length).toBe(1);
    expect(updates[0]).toMatchObject({ card: { id: 'p1', activity: 'attention', attention: 'question' } });

    await t.services.sessions.syncAgterm(parseTrees([tree([{ id: 'TAB-X', name: 'x', cwd: '/w', foreground: ['codex'] }])]));
    await tick(60);
    expect(events.some((e) => e.type === 'card.updated' && e.card.id === 'agterm:TAB-X:left')).toBe(true);
    await t.services.sessions.syncAgterm(parseTrees([tree([])]));
    expect(events).toContainEqual({ type: 'card.removed', id: 'agterm:TAB-X:left' });
  });
});

describe('card actions', () => {
  it('types /ag-review and /ag-test into the agterm pane with validation', async () => {
    const t = setup({ cardDebounceMs: 5 });
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    await hook(t, 'SessionStart', 'p1', {}, { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'right' });
    expect((await t.json('POST', '/api/cards/p1/action', { action: 'review', agents: 'codex' })).status).toBe(409);
    t.agterm.tabs.set('TAB-P', 'tab');

    const bad = async (b: unknown) => (await t.json('POST', '/api/cards/p1/action', b)).status;
    expect(await bad({ action: 'deploy', agents: 'claude' })).toBe(400);
    expect(await bad({ action: 'review' })).toBe(400);
    expect(await bad({ action: 'review', agents: 'gpt' })).toBe(400);
    expect(await bad({ action: 'review', agents: 'claude', scope: 'all' })).toBe(400);
    expect(await bad({ action: 'test', agents: 'claude', scope: 'auto' })).toBe(400);
    expect(await bad({ action: 'review', agents: 'claude', ios: true })).toBe(400);
    expect(await bad({ action: 'test', agents: 'codex', ios: true })).toBe(400);
    expect(await bad({ action: 'test', agents: 'claude', ios: 'yes' })).toBe(400);
    expect(await bad({ action: 'test', agents: 'claude', note: 5 })).toBe(400);
    expect((await t.json('POST', '/api/cards/zzz/action', { action: 'test', agents: 'claude' })).status).toBe(404);
    expect(t.agterm.sent).toEqual([]);

    const r1 = await t.json('POST', '/api/cards/p1/action', { action: 'review', agents: 'codex' });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ sessionId: 'p1', text: '/ag-review --codex --auto', delivered: true });
    await t.json('POST', '/api/cards/p1/action', { action: 'review', agents: 'both', scope: 'auto', note: 'проверь логин' });
    await t.json('POST', '/api/cards/p1/action', { action: 'review', agents: 'claude', scope: 'raw' });
    await t.json('POST', '/api/cards/p1/action', { action: 'test', agents: 'claude' });
    await t.json('POST', '/api/cards/p1/action', { action: 'test', agents: 'both', scope: 'branch', ios: true, note: 'проверь логин\nна мобилке' });
    await t.json('POST', '/api/cards/p1/action', { action: 'review', agents: 'claude', scope: 'commit' });
    expect(t.agterm.sent).toEqual([
      { target: 'TAB-P', pane: 'right', text: '/ag-review --codex --auto' },
      { target: 'TAB-P', pane: 'right', text: '/ag-review --both --auto проверь логин' },
      { target: 'TAB-P', pane: 'right', text: '/ag-review --claude --raw' },
      { target: 'TAB-P', pane: 'right', text: '/ag-test --claude --raw' },
      { target: 'TAB-P', pane: 'right', text: '/ag-test --both --branch --ios проверь логин на мобилке' },
      { target: 'TAB-P', pane: 'right', text: '/ag-review --claude --commit' },
    ]);
    const logged = t.db.prepare(`SELECT COUNT(*) AS n FROM events WHERE session_id = 'p1' AND type = 'message'`).get() as { n: number };
    expect(logged.n).toBe(6);
    await tick(20);
    expect(events.some((e) => e.type === 'card.updated' && e.card.id === 'p1')).toBe(true);

    t.agterm.failWith = 'socket gone';
    const failed = await t.json('POST', '/api/cards/p1/action', { action: 'test', agents: 'claude' });
    expect(failed.body).toMatchObject({ delivered: false, error: 'socket gone' });
  });

  it('sends free text into the session and shows the last agent message with sent history', async () => {
    const t = setup({ cardDebounceMs: 5 });
    await hook(t, 'SessionStart', 'p1', {}, { 'X-Agterm-Session': 'TAB-M', 'X-Agterm-Pane': 'left' });
    let d = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(d.lastMessage).toBeNull();
    expect(d.sent).toEqual([]);
    expect((await t.json('POST', '/api/cards/p1/message', { text: 'привет' })).status).toBe(409);
    t.agterm.tabs.set('TAB-M', 'tab');
    expect((await t.json('POST', '/api/cards/p1/message', { text: '   ' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/message', {})).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/message', { text: 'x'.repeat(8001) })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/nope/message', { text: 'x' })).status).toBe(404);

    const r = await t.json('POST', '/api/cards/p1/message', { text: '  сделай еще тесты\nи прогони  ' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ sessionId: 'p1', text: 'сделай еще тесты\nи прогони', delivered: true });
    expect(t.agterm.sent).toEqual([{ target: 'TAB-M', pane: 'left', text: 'сделай еще тесты\nи прогони' }]);

    await hook(t, 'Stop', 'p1', { last_assistant_message: 'Готово, **тесты** зеленые' });
    d = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(d.lastMessage).toMatchObject({ text: 'Готово, **тесты** зеленые', kind: 'answer' });
    expect(typeof d.lastMessage?.at).toBe('number');
    expect(d.sent.map((m) => m.text)).toEqual(['сделай еще тесты\nи прогони']);

    await hook(t, 'PreToolUse', 'p1', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'какой фреймворк?' }] } });
    d = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(d.lastMessage).toMatchObject({ kind: 'question' });
    expect(d.lastMessage?.text).toContain('какой фреймворк?');
  });
});

describe('open project directory', () => {
  it('opens the project dir in finder or code, also for child ids', async () => {
    const calls: [string, string][] = [];
    const t = setup({ opener: async (target, dir) => void calls.push([target, dir]) });
    await hook(t, 'SessionStart', 'o1', { cwd: '/tmp' });
    const ok = await t.json<{ opened: boolean; dir: string }>('POST', '/api/cards/o1/open', { app: 'finder' });
    expect(ok.body).toEqual({ opened: true, dir: '/tmp', error: null });
    await t.json('POST', '/api/cards/o1/open', { app: 'code' });
    await t.json('POST', '/api/cards/o1/open', { app: 'winc' });
    expect(calls).toEqual([['finder', '/tmp'], ['code', '/tmp'], ['winc', '/tmp']]);
    expect((await t.json('POST', '/api/cards/o1/open', { app: 'vim' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/o1/open')).status).toBe(400);
    expect((await t.json('POST', '/api/cards/nope/open', { app: 'code' })).status).toBe(404);
    await hook(t, 'SessionStart', 'o2', { cwd: '/definitely/missing' });
    expect((await t.json('POST', '/api/cards/o2/open', { app: 'code' })).status).toBe(409);
  });

  describe('worktree', () => {
    const root = mkdtempSync(join(tmpdir(), 'agc-open-'));
    const repo = join(root, 'repo');
    const wtBoard = join(root, 'repo-board');
    const wtTask = join(root, 'repo-task');
    for (const d of [join(repo, 'sub'), wtBoard, wtTask]) mkdirSync(d, { recursive: true });
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    const porcelain = [`worktree ${repo}`, 'HEAD 1111111', 'branch refs/heads/main', '', `worktree ${wtBoard}`, 'HEAD 2222222', 'branch refs/heads/feat/x', '', `worktree ${wtTask}`, 'HEAD 3333333', 'branch refs/heads/feat/1', '', `worktree ${join(root, 'gone')}`, 'HEAD 4444444', 'branch refs/heads/feat/gone', ''].join('\n');
    const git: GitRunner = async (args, cwd) => {
      const top = cwd.startsWith(repo + '/') || cwd === repo ? repo : cwd;
      if (args.includes('--git-common-dir')) return { code: 0, stdout: `${repo}/.git\n` };
      if (args.includes('--show-toplevel')) return { code: 0, stdout: `${top}\n` };
      if (args[0] === 'worktree' && args[1] === 'list') return { code: 0, stdout: porcelain };
      return { code: 128, stdout: '' };
    };
    const opened = () => {
      const calls: string[] = [];
      return { calls, opener: async (_target: string, dir: string) => void calls.push(dir) };
    };

    it('opens the worktree the session runs in, not the main checkout', async () => {
      const o = opened();
      const t = setup({ git, opener: o.opener });
      await hook(t, 'SessionStart', 'w1', { cwd: wtTask });
      const res = await t.json<{ dir: string }>('POST', '/api/cards/w1/open', { app: 'code' });
      expect(res.body.dir).toBe(wtTask);
      await t.json('POST', '/api/cards/w1/open', { app: 'winc' });
      expect(o.calls).toEqual([wtTask, wtTask]);
    });

    it('from the main checkout opens the worktree of the board target branch, then of a task branch', async () => {
      const o = opened();
      const t = setup({ git, opener: o.opener });
      await hook(t, 'SessionStart', 'w2', { cwd: join(repo, 'sub') });
      expect((await t.json<{ dir: string }>('POST', '/api/cards/w2/open', { app: 'code' })).body.dir).toBe(repo);
      const status = { title: 'Работы', target_branch: 'feat/x', base: 'main', tasks: [{ id: '1', title: 'один', state: 'in_progress', branch: 'feat/1' }] };
      await t.json('PUT', '/api/tasks/import', { status, claudeSessionId: 'w2', cwd: repo });
      expect((await t.json<{ dir: string }>('POST', '/api/cards/w2/open', { app: 'code' })).body.dir).toBe(wtBoard);
      await t.json('PUT', '/api/tasks/import', { status: { ...status, target_branch: 'feat/none' }, claudeSessionId: 'w2', cwd: repo });
      expect((await t.json<{ dir: string }>('POST', '/api/cards/w2/open', { app: 'finder' })).body.dir).toBe(wtTask);
      await t.json('PUT', '/api/tasks/import', { status: { ...status, target_branch: 'feat/gone', tasks: [] }, claudeSessionId: 'w2', cwd: repo });
      expect((await t.json<{ dir: string }>('POST', '/api/cards/w2/open', { app: 'code' })).body.dir).toBe(repo);
    });
  });

  describe('edits in another repo', () => {
    const root = mkdtempSync(join(tmpdir(), 'agc-open-other-'));
    const core = join(root, 'core');
    const codeRepo = join(root, 'Backend');
    const codeIssue = join(root, 'Backend-web-7');
    const codeOther = join(root, 'Backend-web-8');
    for (const d of [join(core, 'docs'), join(codeRepo, 'src'), join(codeIssue, 'src'), codeOther, join(root, 'notes')]) mkdirSync(d, { recursive: true });
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    const tops = [core, codeIssue, codeOther, join(root, 'Backend-web-6'), codeRepo];
    const codeShared = join(root, 'Backend-web-6');
    mkdirSync(codeShared, { recursive: true });
    const porcelain = [`worktree ${codeRepo}`, 'branch refs/heads/WEB-5-old', '', `worktree ${codeShared}`, 'branch refs/heads/WEB-7-fix-tax', '', `worktree ${codeIssue}`, 'branch refs/heads/WEB-7-fix-tax', '', `worktree ${codeOther}`, 'branch refs/heads/feature/WEB-8-x', ''].join('\n');
    const git: GitRunner = async (args, cwd) => {
      const top = tops.find((t) => cwd === t || cwd.startsWith(`${t}/`));
      if (args.includes('--show-toplevel')) return top ? { code: 0, stdout: `${top}\n` } : { code: 128, stdout: '' };
      if (args[0] === 'worktree' && args[1] === 'list') return top && top !== core ? { code: 0, stdout: porcelain } : { code: 0, stdout: `worktree ${core}\nbranch refs/heads/master\n` };
      if (args.includes('--abbrev-ref')) return { code: 0, stdout: 'master\n' };
      return { code: 128, stdout: '' };
    };
    let n = 0;
    const transcript = (uses: [string, string][]) => {
      const path = join(root, `t${++n}.jsonl`);
      writeFileSync(path, uses.map(([name, file], i) => JSON.stringify({ type: 'assistant', timestamp: new Date(Date.UTC(2026, 11, 1, 10, i)).toISOString(), message: { content: [{ type: 'tool_use', name, input: { file_path: file } }] } })).join('\n'));
      return path;
    };
    const openDir = async (id: string, uses: [string, string][], title?: string) => {
      const dirs: string[] = [];
      const t = setup({ git, opener: async (_target, dir) => void dirs.push(dir) });
      await hook(t, 'SessionStart', id, { cwd: core, transcript_path: transcript(uses) });
      if (title) await t.json('PATCH', '/api/cards/self', { claudeSessionId: id, title });
      return (await t.json<{ dir: string }>('POST', `/api/cards/${id}/open`, { app: 'code' })).body.dir;
    };

    it('opens the other repo the agent edited, the latest edit first', async () => {
      expect(await openDir('e1', [['Edit', join(core, 'docs/a.md')], ['Edit', join(codeOther, 'b.kt')], ['Write', join(codeRepo, 'src/c.kt')], ['Edit', join(core, 'docs/a.md')], ['Write', join(root, 'notes/n.md')]])).toBe(codeRepo);
    });

    it('with an issue in the title opens the worktree of the issue in the edited repo', async () => {
      expect(await openDir('e2', [['Edit', join(codeRepo, 'src/c.kt')]], 'WEB-7 налог')).toBe(codeIssue);
      expect(await openDir('e3', [['Edit', join(codeOther, 'b.kt')]], 'WEB-8 другое')).toBe(codeOther);
    });

    it('finds the worktree of the issue in a repo the agent only read', async () => {
      expect(await openDir('e4', [['Read', join(codeRepo, 'src/c.kt')], ['Edit', join(core, 'docs/a.md')]], 'WEB-7 налог')).toBe(codeIssue);
      expect(await openDir('e5', [['Read', join(codeRepo, 'src/c.kt')], ['Edit', join(core, 'docs/a.md')]])).toBe(core);
    });

    it('finds the worktree of the issue in a repo of other sessions on the board', async () => {
      mkdirSync(join(core, '.git'), { recursive: true });
      mkdirSync(join(codeRepo, '.git', 'worktrees'), { recursive: true });
      writeFileSync(join(codeIssue, '.git'), `gitdir: ${codeRepo}/.git/worktrees/Backend-web-7\n`);
      writeFileSync(join(codeOther, '.git'), `gitdir: ${codeRepo}/.git/worktrees/Backend-web-8\n`);
      try {
        const dirs: string[] = [];
        const t = setup({ git, opener: async (_target, dir) => void dirs.push(dir) });
        await hook(t, 'SessionStart', 'k0', { cwd: codeOther }, {});
        await hook(t, 'SessionStart', 'k1', { cwd: core, transcript_path: transcript([['Edit', join(core, 'docs/a.md')]]) });
        const open = async () => (await t.json<{ dir: string }>('POST', '/api/cards/k1/open', { app: 'code' })).body.dir;
        expect(await open()).toBe(core);
        await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'k1', title: 'WEB-7 налог' });
        expect(await open()).toBe(codeIssue);
      } finally {
        for (const f of [join(core, '.git'), join(codeRepo, '.git'), join(codeIssue, '.git'), join(codeOther, '.git')]) rmSync(f, { recursive: true, force: true });
      }
    });

    it('edits only in the session repo keep the session repo', async () => {
      expect(await openDir('e6', [['Edit', join(core, 'docs/a.md')]], 'WEB-9 нет такого')).toBe(core);
    });
  });

  it('reports opener failures without throwing', async () => {
    const t = setup({ opener: async () => { throw new Error('no app'); } });
    await hook(t, 'SessionStart', 'o3', { cwd: '/tmp' });
    const res = await t.json<{ opened: boolean; error: string }>('POST', '/api/cards/o3/open', { app: 'code' });
    expect(res.body).toMatchObject({ opened: false, error: 'no app' });
  });
});

describe('card tab close', () => {
  const CHILD = { 'X-Agterm-Session': 'TAB-C', 'X-Agterm-Pane': 'left', 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker', 'X-Agc-Task': 'M1' };

  it('closes the tabs of child agents with the card tab', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-P', 'cc repo');
    t.agterm.tabs.set('TAB-C', 'M1 worker');
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'SessionStart', 'c1', {}, CHILD);
    const r = await t.json('POST', '/api/cards/p1/close');
    expect(r.body).toEqual({ closed: true, error: null });
    expect(t.agterm.closed).toEqual(['TAB-P', 'TAB-C']);
  });

  it('closes a tab left after the session ended unless another session lives there', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-P', 'cc repo');
    await hook(t, 'SessionStart', 'p1');
    // An empty session is dropped on SessionEnd, so p1 needs a prompt to keep its card.
    await hook(t, 'UserPromptSubmit', 'p1', { prompt: 'x' });
    await hook(t, 'SessionEnd', 'p1');
    let card = (await t.json<Card>('GET', '/api/cards/p1')).body;
    expect(card).toMatchObject({ canMessage: false, tabOpen: true });
    await hook(t, 'SessionStart', 'p2');
    expect((await t.json<Card>('GET', '/api/cards/p1')).body.tabOpen).toBe(false);
    expect((await t.json('POST', '/api/cards/p1/close')).status).toBe(409);
    await hook(t, 'SessionEnd', 'p2');
    expect((await t.json('POST', '/api/cards/p1/close')).body).toEqual({ closed: true, error: null });
    card = (await t.json<Card>('GET', '/api/cards/p1')).body;
    expect(card.tabOpen).toBe(false);
    expect(t.agterm.closed).toEqual(['TAB-P']);
  });

  it('closes the tab of an ended child agent once its shell is back', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-P', 'cc repo');
    t.agterm.tabs.set('TAB-C', 'M1 worker');
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'SessionStart', 'c1', {}, CHILD);
    t.agterm.foregrounds.set('TAB-C:left', 'claude');
    await hook(t, 'SessionEnd', 'c1', {}, CHILD);
    await tick(10);
    expect(t.agterm.closed).toEqual([]);
    t.agterm.foregrounds.delete('TAB-C:left');
    await hook(t, 'SessionStart', 'c2', {}, CHILD);
    await hook(t, 'SessionEnd', 'c1', {}, CHILD);
    await tick(10);
    expect(t.agterm.closed).toEqual([]);
    await hook(t, 'SessionEnd', 'c2', {}, CHILD);
    await tick(10);
    expect(t.agterm.closed).toEqual(['TAB-C']);
    await hook(t, 'SessionEnd', 'p1');
    await tick(10);
    expect(t.agterm.closed).toEqual(['TAB-C']);
  });
});

describe('card screen', () => {
  it('returns the tail of the tab screen while the tab is reachable', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-P', 'cc repo');
    t.agterm.screens.set('TAB-P', `${Array.from({ length: 40 }, (_, i) => `line ${i}   `).join('\n')}\n[oh-my-zsh] Would you like to update? [Y/n]   \n\n\n`);
    await hook(t, 'SessionStart', 'p1');
    const r = await t.json<{ text: string }>('GET', '/api/cards/p1/screen');
    const lines = r.body.text.split('\n');
    expect(lines).toHaveLength(30);
    expect(lines[0]).toBe('line 11');
    expect(lines[29]).toBe('[oh-my-zsh] Would you like to update? [Y/n]');
    t.agterm.tabs.delete('TAB-P');
    expect((await t.json('GET', '/api/cards/p1/screen')).status).toBe(409);
  });
});

describe('card delete', () => {
  const CHILD = { 'X-Agterm-Session': 'TAB-C', 'X-Agterm-Pane': 'left', 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker', 'X-Agc-Task': 'M1' };

  it('closes the tabs and removes the card with its children, tasks and votes', async () => {
    const t = setup();
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    t.agterm.tabs.set('TAB-P', 'cc repo');
    t.agterm.tabs.set('TAB-C', 'M1 worker');
    await hook(t, 'SessionStart', 'p1');
    await hook(t, 'SessionStart', 'c1', {}, CHILD);
    await hook(t, 'SessionStart', 'other', {}, { 'X-Agterm-Session': 'TAB-O', 'X-Agterm-Pane': 'left' });
    await t.json('PATCH', '/api/tasks', { claudeSessionId: 'p1', extId: 'M1', title: 'подзадача', state: 'in_progress' });
    const vote = await t.json<{ id: string }>('POST', '/api/votes', { config: { title: 'v', items: [{ id: 1, title: 'x' }] }, claudeSessionId: 'p1' });
    await t.json('POST', '/api/sessions/p1/message', { text: 'hi' });

    expect((await t.json('DELETE', '/api/cards/c1')).status).toBe(404);
    const res = await t.json<{ removed: string[] }>('DELETE', '/api/cards/p1');
    expect(res.status).toBe(200);
    expect(res.body.removed).toEqual(['p1', 'c1']);
    expect(t.agterm.closed.sort()).toEqual(['TAB-C', 'TAB-P']);
    expect((await t.json('GET', '/api/cards/p1')).status).toBe(404);
    expect((await t.json('GET', `/api/votes/${vote.body.id}`)).status).toBe(404);
    for (const table of ['sessions', 'tasks', 'votes', 'messages', 'events', 'agterm_children']) {
      const col = table === 'sessions' ? 'id' : table === 'agterm_children' ? 'parent_session_id' : 'session_id';
      expect(t.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} IN ('p1', 'c1')`).get(), table).toEqual({ n: 0 });
    }
    expect((await cards(t)).map((c) => c.id)).toEqual(['other']);
    expect(events).toContainEqual({ type: 'session.removed', id: 'p1' });
    expect(events).toContainEqual({ type: 'vote.removed', id: vote.body.id, sessionId: 'p1' });

    await hook(t, 'SessionEnd', 'p1');
    expect((await t.json('GET', '/api/cards/p1')).status).toBe(404);
  });

  it('keeps the card when its tab does not close, deletes an ended one without agterm', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-P', 'cc repo');
    await hook(t, 'SessionStart', 'p1');
    t.agterm.failWith = 'agterm busy';
    const res = await t.json<{ error: string }>('DELETE', '/api/cards/p1');
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('agterm busy');
    expect((await t.json('GET', '/api/cards/p1')).status).toBe(200);

    t.agterm.failWith = null;
    await hook(t, 'SessionStart', 'p2', {}, {});
    t.services.sessions.update('p2', { title: 'задача' });
    await hook(t, 'SessionEnd', 'p2', {}, {});
    expect((await t.json('DELETE', '/api/cards/p2')).status).toBe(200);
    expect(t.agterm.closed).toEqual([]);
  });
});
