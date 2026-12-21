import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BoardResponse, CardDetail, ProjectSummary, StreamEvent, Task } from '../../shared/types.js';
import { countUnmerged } from '../../shared/board.js';
import { setup } from '../test/helpers.js';
import { commitUrl, execGit } from './git.js';

const status = {
  title: 'Оформление заказа',
  target_branch: 'release/checkout',
  base: 'master',
  repo: '/work/svc',
  tasks: [
    { id: 'S1', title: 'Сумма корзины', branch: 'fix/cart-total', state: 'done', browser: true, ag_review: true, review_note: '1 HIGH, 1 MED: 1 исправлено, 1 отклонено' },
    { id: 'B1-B5', title: 'Экспорт заказов', branch: 'fix/order-export', state: 'done', browser: 'n/a', browser_note: 'только API, npm test', ag_review: true },
    { id: 'F2', title: 'Поле промокода', branch: 'fix/coupon', state: 'fixing', agent: 'вкладка coupon', browser: false, ag_review: false },
  ],
  later: [{ id: 'F5', title: '...' }],
  rejected: [{ id: 'V3', title: '...' }],
  notes: ['Ничего не запушено'],
};

const start = (t: ReturnType<typeof setup>, id: string, cwd: string) =>
  t.req('POST', '/api/hooks/SessionStart', { session_id: id, cwd, hook_event_name: 'SessionStart' });

describe('tasks import and patch', () => {
  it('imports status.json, replaces it on re-import and patches tasks', async () => {
    const t = setup();
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    await start(t, 'card-1', '/work/svc');

    expect((await t.json('PUT', '/api/tasks/import', { status, claudeSessionId: 'nobody', cwd: '/nowhere' })).status).toBe(409);
    const imported = await t.json<{ projectId: number; cardId: string; url: string }>('PUT', '/api/tasks/import', { status, claudeSessionId: 'card-1' });
    expect(imported.status).toBe(200);
    const { projectId } = imported.body;
    expect(imported.body.cardId).toBe('card-1');
    expect(imported.body.url).toBe('http://127.0.0.1:7799/cards/card-1');
    expect(events).toContainEqual({ type: 'task.updated', projectId });

    let board = (await t.json<BoardResponse>('GET', `/api/projects/${projectId}/board`)).body;
    expect(board.project).toMatchObject({ id: projectId, path: '/work/svc', name: 'svc' });
    expect(board.board).toMatchObject({ title: status.title, targetBranch: 'release/checkout', base: 'master', later: status.later, rejected: status.rejected, notes: status.notes });
    expect(board.tasks.map((x) => [x.extId, x.state, x.position])).toEqual([
      ['S1', 'done', 0],
      ['B1-B5', 'done', 1],
      ['F2', 'fixing', 2],
    ]);
    expect(board.tasks[0]).toMatchObject({ browser: true, agReview: true, reviewNote: status.tasks[0].review_note, branch: 'fix/cart-total' });
    expect(board.tasks[1]).toMatchObject({ browser: 'n/a', browserNote: 'только API, npm test' });
    expect(board.tasks[2]).toMatchObject({ browser: false, agReview: false, agent: 'вкладка coupon' });
    expect(board.git).toBeNull();

    const patched = await t.json<Task>('PATCH', '/api/tasks', { claudeSessionId: 'card-1', extId: 'F2', state: 'review', agReview: true, reviewNote: 'чисто', browser: null });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ extId: 'F2', state: 'review', agReview: true, reviewNote: 'чисто', browser: null, agent: 'вкладка coupon' });

    expect((await t.json('PATCH', '/api/tasks', { claudeSessionId: 'card-1', extId: 'NEW', state: 'todo' })).status).toBe(400);
    expect((await t.json('PATCH', '/api/tasks', { claudeSessionId: 'card-1', extId: 'F2', state: 'bogus' })).status).toBe(400);
    expect((await t.json('PATCH', '/api/tasks', { extId: 'F2' })).status).toBe(409);

    const created = await t.json<Task>('PATCH', '/api/tasks', { cwd: '/work/svc', extId: 'N1', title: 'Новая', state: 'in_progress', claudeSessionId: 'sess-x' });
    expect(created.body).toMatchObject({ extId: 'N1', title: 'Новая', state: 'in_progress', position: 3, projectId, sessionId: 'card-1' });

    expect((await t.req('DELETE', `/api/tasks?projectId=${projectId}&extId=S1&cardId=card-1`)).status).toBe(204);
    board = (await t.json<BoardResponse>('GET', `/api/projects/${projectId}/board`)).body;
    expect(board.tasks.map((x) => x.extId)).toEqual(['B1-B5', 'F2', 'N1']);

    const reimport = await t.json('PUT', '/api/tasks/import', { status: { ...status, tasks: [status.tasks[2]] }, claudeSessionId: 'card-1' });
    expect(reimport.body.projectId).toBe(projectId);
    board = (await t.json<BoardResponse>('GET', `/api/projects/${projectId}/board`)).body;
    expect(board.tasks.map((x) => x.extId)).toEqual(['F2']);
    expect(board.tasks[0].state).toBe('fixing');

    const projects = (await t.json<ProjectSummary[]>('GET', '/api/projects')).body;
    expect(projects).toEqual([expect.objectContaining({ id: projectId, hasBoard: true, sessions: 1 })]);
    expect((await t.json('GET', '/api/projects/999/board')).status).toBe(404);
  });

  it('validates the import like build.py', async () => {
    const t = setup();
    await start(t, 'card-1', '/w/x');
    const bad = async (s: unknown, cwd?: string) => (await t.json('PUT', '/api/tasks/import', { status: s, cwd, claudeSessionId: 'card-1' })).body.error as string;
    expect(await bad({ ...status, tasks: [{ id: 'x', title: 'y', state: 'nope' }] })).toContain("x: unknown state \"nope\"");
    expect(await bad({ ...status, tasks: [{ title: 'y' }] })).toContain('task without id/title');
    expect((await t.json('PUT', '/api/tasks/import', { status: { title: 'x', tasks: [{ id: 1, title: 'a' }] }, cwd: '/w/x' })).status).toBe(200);
    t.db.prepare('UPDATE sessions SET project_id = NULL').run();
    expect(await bad({ title: 'no repo' })).toBe('status.repo or cwd is required');
  });
});

describe('board git', () => {
  it('derives completion from recent merges in the card and child repos without rewriting manual states', async () => {
    const repo = (branch: string, target: string) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agc-merge-')));
      const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
      g('init', '-q', '-b', 'main');
      g('commit', '-qm', 'base', '--allow-empty');
      g('update-ref', 'refs/remotes/origin/main', 'HEAD');
      g('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
      if (target !== 'main') g('switch', '-qc', target);
      g('switch', '-qc', branch);
      g('commit', '-qm', 'change', '--allow-empty');
      g('switch', '-q', target);
      g('merge', '-q', '--no-ff', '-m', 'merge', branch);
      if (target === 'dev') {
        g('update-ref', `refs/remotes/origin/${branch}`, branch);
        g('branch', '-d', branch);
      }
      g('switch', '-qc', 'open');
      g('commit', '-qm', 'pending', '--allow-empty');
      return dir;
    };
    const front = repo('feature/front', 'main');
    const back = repo('feature/back', 'dev');
    const t = setup({ git: execGit() });
    await start(t, 'parent', front);
    const headers = { 'X-Agc-Parent': 'parent', 'X-Agc-Role': 'review', 'X-Agterm-Session': 'review-tab' };
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'review', cwd: back }, headers);
    const past = Date.now() - 60_000;
    t.db.prepare('UPDATE sessions SET started_at = ? WHERE id = ?').run(past, 'parent');
    const task = (extId: string, branch: string, state: string, props = {}, time = past) =>
      t.services.tasks.patch({ claudeSessionId: 'parent', extId, title: extId, branch, state, ...props }, time);
    await task('S1', 'feature/back', 'review');
    await task('S2', 'feature/front', 'testing');
    await task('S3', 'feature/front', 'review');
    await task('failed', 'feature/front', 'testing', { browser: false });
    await task('blocked', 'feature/front', 'blocked');
    await task('new', 'feature/front', 'review', {}, Date.now() + 1000);
    await task('open1', 'open', 'review');
    await task('open2', 'open', 'review');
    await task('busy', 'feature/front', 'testing');
    const worker = { 'X-Agc-Parent': 'parent', 'X-Agc-Role': 'worker', 'X-Agc-Task': 'busy', 'X-Agterm-Session': 'busy' };
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'worker', cwd: front }, worker);
    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 'worker', cwd: front, prompt: 'go' }, worker);
    const expected = { done: 3, total: 9, active: 5 };
    const listed = (await t.services.cards.list(false)).find((c) => c.id === 'parent');
    expect(listed?.tasks).toEqual(expected);
    const events: StreamEvent[] = [];
    t.services.bus.on((event) => events.push(event));
    t.services.feed.touch('parent');
    t.services.feed.flush();
    expect(events).toContainEqual({ type: 'card.updated', card: expect.objectContaining({ id: 'parent', tasks: expected }) });
    const card = await t.services.cards.detail('parent');
    expect(card.git?.branches['feature/back']).toMatchObject({ merged: true, mergedInto: 'dev', repo: back });
    expect(card.git?.branches['feature/front']).toMatchObject({ merged: true, mergedInto: 'main' });
    expect(card.tasks).toEqual(expected);
    expect(t.services.cards.seen('parent').tasks).toEqual(expected);
    expect(Object.fromEntries(card.taskList.map((task) => [task.extId, task.state]))).toEqual({
      S1: 'done', S2: 'done', S3: 'done', failed: 'testing', blocked: 'blocked', new: 'review', open1: 'review', open2: 'review', busy: 'testing',
    });
    expect(countUnmerged(card.taskList, card.git, null)).toBe(1);
    expect(t.services.tasks.cardTasks('parent').find((task) => task.extId === 'S2')?.state).toBe('testing');
    await task('S2', 'feature/front', 'review', {}, Date.now() + 1000);
    expect(t.services.cards.card('parent').tasks).toEqual({ done: 2, total: 9, active: 6 });
    expect((await t.services.cards.list(true)).find((c) => c.id === 'parent')?.tasks).toEqual({ done: 2, total: 9, active: 6 });
  });

  it('computes branch heads, merged state, target log and worktrees', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agc-git-')));
    const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString().trim();
    g('init', '-q', '-b', 'master');
    writeFileSync(join(dir, 'a.txt'), 'a');
    g('add', '.');
    g('commit', '-qm', 'init');
    g('switch', '-qc', 'target');
    g('switch', '-qc', 'feat/merged');
    writeFileSync(join(dir, 'b.txt'), 'b');
    g('add', '.');
    g('commit', '-qm', 'merged work');
    g('switch', '-q', 'target');
    g('merge', '-q', '--no-ff', '-m', 'Merge feat/merged', 'feat/merged');
    g('switch', '-qc', 'feat/open', 'master');
    writeFileSync(join(dir, 'c.txt'), 'c');
    g('add', '.');
    g('commit', '-qm', 'open work');
    g('switch', '-q', 'master');

    const t = setup({ git: execGit() });
    await start(t, 'git-card', dir);
    const { body } = await t.json<{ projectId: number }>('PUT', '/api/tasks/import', {
      claudeSessionId: 'git-card',
      status: {
        title: 'git',
        target_branch: 'target',
        base: 'master',
        tasks: [
          { id: 'A', title: 'merged', branch: 'feat/merged', state: 'done' },
          { id: 'B', title: 'open', branch: 'feat/open', state: 'review' },
          { id: 'C', title: 'missing', branch: 'feat/missing' },
        ],
      },
      cwd: dir,
    });
    const board = (await t.json<BoardResponse>('GET', `/api/projects/${body.projectId}/board`)).body;
    expect(board.project.path).toBe(dir);
    const git = board.git!;
    expect(git.repo).toBe(dir);
    expect(git.currentBranch).toBe('master');
    expect(git.targetHead).toMatch(/^[0-9a-f]{7,}$/);
    expect(git.targetCount).toBe(2);
    expect(git.pushState).toBe('не запушена');
    expect(git.log.map((l) => l.subject)).toEqual(['Merge feat/merged']);
    expect(git.logScope).toBe('target');
    expect(git.logBranch).toBe('target');
    expect(git.branches['feat/merged']).toMatchObject({ exists: true, merged: true });
    expect(git.branches['feat/open']).toMatchObject({ exists: true, merged: false });
    expect(git.branches['feat/missing']).toEqual({ exists: false });
    expect(git.worktrees).toEqual([{ path: dir, branch: 'master', head: expect.stringMatching(/^[0-9a-f]{7}$/) }]);
  });
});

describe('session commits', () => {
  it('shows commits made on the session branch since the session started', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agc-sgit-')));
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const g = (args: string[], extra: Record<string, string> = {}) => execFileSync('git', args, { cwd: dir, env: { ...env, ...extra } }).toString().trim();
    g(['init', '-q', '-b', 'main']);
    g(['remote', 'add', 'origin', 'git@github.com:me/repo.git']);
    writeFileSync(join(dir, 'a.txt'), 'a');
    g(['add', '.']);
    g(['commit', '-qm', 'old work'], { GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' });

    const t = setup({ git: execGit() });
    await start(t, 'sess-git', dir);
    writeFileSync(join(dir, 'b.txt'), 'b');
    g(['add', '.']);
    g(['commit', '-qm', 'session work']);
    const full = g(['rev-parse', 'HEAD']);

    const card = (await t.json<CardDetail>('GET', '/api/cards/sess-git')).body;
    expect(card.git?.logScope).toBe('session');
    expect(card.git?.logBranch).toBe('main');
    expect(card.git?.log).toEqual([{ hash: full.slice(0, 7), subject: 'session work', at: expect.any(Number), url: `https://github.com/me/repo/commit/${full}` }]);
  });

  it('takes the base branch of a status without `base` from the repo: main, else master, never a fixed name', async () => {
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const repo = (branch: string) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agc-base-')));
      const g = (args: string[]) => execFileSync('git', args, { cwd: dir, env }).toString().trim();
      g(['init', '-q', '-b', branch]);
      writeFileSync(join(dir, 'a.txt'), 'a');
      g(['add', '.']);
      g(['commit', '-qm', 'first']);
      return dir;
    };
    const t = setup({ git: execGit() });
    for (const [id, branch] of [['on-main', 'main'], ['on-master', 'master']] as const) {
      const dir = repo(branch);
      await start(t, id, dir);
      const imported = await t.json<{ projectId: number }>('PUT', '/api/tasks/import', { status: { title: 'Работы', tasks: [{ id: '1', title: 'один' }] }, claudeSessionId: id });
      expect(imported.status).toBe(200);
      expect((await t.json<CardDetail>('GET', `/api/cards/${id}`)).body.board).toMatchObject({ base: branch });
      expect(await t.services.tasks.baseFor(dir)).toBe(branch);
    }
    expect(await t.services.tasks.baseFor('/definitely/not/a/repo')).toBe('main');
    expect(await t.services.tasks.baseFor(null)).toBe('main');
  });

  it('builds GitHub commit links only for GitHub remotes', () => {
    expect(commitUrl('https://github.com/a/b.git', 'abc')).toBe('https://github.com/a/b/commit/abc');
    expect(commitUrl('git@github.com:a/b-c.d', 'abc')).toBe('https://github.com/a/b-c.d/commit/abc');
    expect(commitUrl('ssh://git@github.com/a/b.git', 'abc')).toBe('https://github.com/a/b/commit/abc');
    expect(commitUrl('git@bitbucket.org:a/b.git', 'abc')).toBeUndefined();
    expect(commitUrl(null, 'abc')).toBeUndefined();
  });
});

describe('built-in subagents as card subtasks', () => {
  const post = (t: ReturnType<typeof setup>, event: string, body: Record<string, unknown>) =>
    t.req('POST', `/api/hooks/${event}`, { session_id: 'card-1', hook_event_name: event, ...body });
  const agent = (id: string, description: string, response: Record<string, unknown>) => ({
    tool_name: 'Agent',
    tool_use_id: `toolu_${id}`,
    tool_input: { description, subagent_type: 'general-purpose', prompt: 'do it', run_in_background: true },
    tool_response: { agentId: id, description, resolvedModel: 'claude-sonnet-5-5', ...response },
  });

  it('adds an Agent tool run as a subtask and marks it done on SubagentStop', async () => {
    const t = setup();
    await start(t, 'card-1', '/work/shop');
    await post(t, 'PostToolUse', agent('a1', 'check cart', { isAsync: true, status: 'async_launched' }));
    await post(t, 'PostToolUse', agent('a2', 'check orders', { isAsync: true, status: 'async_launched' }));
    await post(t, 'PostToolUse', agent('a2', 'check orders', { isAsync: true, status: 'async_launched' }));
    await post(t, 'SubagentStop', { agent_id: 'a3', agent_type: 'general-purpose', last_assistant_message: '**Каталог пуст.**\nдальше' });
    await post(t, 'PostToolUse', agent('a3', 'check catalog', { status: 'completed', content: [{ type: 'text', text: 'internal handback notice' }] }));
    await post(t, 'PostToolUse', agent('a4', 'check delivery', { status: 'completed', content: [{ type: 'text', text: 'internal handback notice' }] }));
    await post(t, 'SubagentStop', { agent_id: 'a4', last_assistant_message: 'Доставка работает' });
    await post(t, 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: {} });

    let tasks = t.services.tasks.cardTasks('card-1');
    expect(tasks.map((x) => [x.extId, x.title, x.state, x.note]).reverse()).toEqual([
      ['A1', 'check cart', 'in_progress', null],
      ['A2', 'check orders', 'in_progress', null],
      ['A3', 'check catalog', 'done', 'Каталог пуст.'],
      ['A4', 'check delivery', 'done', 'Доставка работает'],
    ]);
    expect(tasks[0].agent).toBe('субагент general-purpose, claude-sonnet-5-5');

    await post(t, 'PostToolUse', { agent_id: 'a1', tool_name: 'SubagentHandback', tool_input: { message: '\n## Корзина работает\nподробности' }, tool_response: {} });
    expect(t.services.tasks.cardTasks('card-1').find((x) => x.extId === 'A1')).toMatchObject({ state: 'in_progress', note: 'Корзина работает' });
    await post(t, 'SubagentStop', { agent_id: 'a1', agent_type: 'general-purpose', last_assistant_message: 'другое' });
    await post(t, 'SubagentStop', { agent_id: 'unknown' });
    tasks = t.services.tasks.cardTasks('card-1');
    expect(tasks.find((x) => x.extId === 'A1')).toMatchObject({ state: 'done', note: 'Корзина работает' });

    await post(t, 'SessionEnd', { reason: 'other' });
    tasks = t.services.tasks.cardTasks('card-1');
    expect(tasks.find((x) => x.extId === 'A2')).toMatchObject({ state: 'blocked', note: 'сессия закрылась, субагент не закончил' });
    expect(tasks.find((x) => x.extId === 'A1')?.state).toBe('done');
  });

  it('reopens resumed agents and keeps them working across a stop with outstanding background commands', async () => {
    const t = setup();
    await start(t, 'card-1', '/work/shop');
    await post(t, 'PostToolUse', agent('a1', 'test', { status: 'completed' }));
    await post(t, 'PostToolUse', { tool_name: 'SendMessage', tool_response: { success: true, resumedAgentId: 'a1' } });
    const current = () => t.services.tasks.cardTasks('card-1')[0];
    expect(current()).toMatchObject({ state: 'in_progress', note: null });
    const path = join(mkdtempSync(join(tmpdir(), 'agc-agent-')), 'agent.jsonl');
    const launch = (id: string) => ({ type: 'user', isSidechain: true, toolUseResult: { backgroundTaskId: id } });
    const finish = (id: string) => ({ type: 'user', isMeta: true, message: { content: `<task-notification><task-id>${id}</task-id><status>completed</status></task-notification>` } });
    const write = (...lines: unknown[]) => writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n'));
    const stop = () => post(t, 'SubagentStop', { agent_id: 'a1', agent_transcript_path: path });
    write(launch('first'), launch('second'), finish('first'));
    await stop();
    expect(current().state).toBe('in_progress');
    write(launch('first'), launch('second'), finish('first'), finish('second'));
    await post(t, 'PostToolUse', { agent_id: 'a1', tool_name: 'SubagentHandback', tool_input: { message: 'Tests passed' } });
    await stop();
    expect(current()).toMatchObject({ state: 'done', note: 'Tests passed' });
    await post(t, 'PostToolUse', { tool_name: 'SendMessage', tool_response: { success: false, resumedAgentId: 'a1' } });
    expect(current().state).toBe('done');
    write(launch('other'), { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'SubagentHandback' }] } });
    await stop();
    expect(current().state).toBe('done');
  });

  it('ignores Agent runs of unknown sessions', async () => {
    const t = setup();
    await post(t, 'PostToolUse', agent('a1', 'x', { status: 'async_launched' }));
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
  });
});
