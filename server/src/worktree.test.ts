import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { LaunchOptions, LaunchResult, LaunchTemplate } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import type { GitRunner } from './git.js';
import { autoBranch, validBranch } from './launch.js';

const HOME = { start: true, title: null, columns: [{ name: 'Repo', cwd: '/work/repo' }] };

function fakeGit(home: string, branches: string[] = []) {
  const repo = join(home, 'repo');
  const added: string[][] = [];
  const removed: string[] = [];
  const git: GitRunner = async (args, cwd) => {
    const a = args.join(' ');
    const inside = cwd === repo || cwd.startsWith(`${repo}/`);
    if (a === 'rev-parse --show-toplevel') return inside ? { code: 0, stdout: `${repo}\n` } : { code: 128, stdout: '' };
    if (a === 'rev-parse --path-format=absolute --git-common-dir') return { code: 0, stdout: `${repo}/.git\n` };
    if (a === 'rev-parse --show-prefix') return { code: 0, stdout: cwd === repo ? '\n' : `${cwd.slice(repo.length + 1)}/\n` };
    if (args[0] === 'worktree' && args[1] === 'remove') {
      removed.push(args[3]);
      rmSync(args[3], { recursive: true, force: true });
      return { code: 0, stdout: '' };
    }
    if (args[0] === 'branch' && args[1] === '-d') {
      removed.push(`branch ${args[2]}`);
      return { code: 0, stdout: '' };
    }
    if (args[0] === 'rev-parse' && args[1] === '--verify') return { code: branches.includes(String(args[3]).replace('refs/heads/', '')) ? 0 : 1, stdout: '' };
    if (args[0] === 'worktree' && args[1] === 'add') {
      added.push([cwd, ...args.slice(2)]);
      mkdirSync(join(args[2] === '-b' ? args[4] : args[2], 'pkg'), { recursive: true });
      return { code: 0, stdout: '' };
    }
    return { code: 128, stdout: '' };
  };
  return { git, added, removed, repo };
}

describe('launch in a worktree', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agc-wt-')));
  mkdirSync(join(home, 'repo', 'pkg'), { recursive: true });
  mkdirSync(join(home, 'plain'), { recursive: true });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const ok = { cwd: '~/repo/pkg', agent: 'claude', model: 'claude-opus-5-6', effort: 'high' };

  it('adds a worktree next to the repo on a new branch and starts the agent in the same subfolder', async () => {
    const { git, added, repo } = fakeGit(home, ['old-branch']);
    const t = setup({ home, git });

    const r = await t.json<LaunchResult>('POST', '/api/launch', { ...ok, worktree: true, branch: 'feat/login' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ cwd: '~/repo-feat-login/pkg', name: 'cc pkg', worktree: { path: '~/repo-feat-login', branch: 'feat/login' } });
    expect(t.agterm.created[0].cwd).toBe(join(home, 'repo-feat-login', 'pkg'));
    expect(added[0]).toEqual([repo, '-b', 'feat/login', join(home, 'repo-feat-login')]);

    expect((await t.json('POST', '/api/launch', { ...ok, worktree: true, branch: 'feat/login' })).status).toBe(400);
    expect(t.agterm.created).toHaveLength(1);
    expect(added).toHaveLength(1);

    const existing = await t.json<LaunchResult>('POST', '/api/launch', { ...ok, cwd: '~/repo', worktree: true, branch: 'old-branch' });
    expect(existing.body).toMatchObject({ cwd: '~/repo-old-branch', worktree: { branch: 'old-branch' } });
    expect(added[1]).toEqual([repo, join(home, 'repo-old-branch'), 'old-branch']);

    const auto = await t.json<LaunchResult>('POST', '/api/launch', { ...ok, cwd: '~/repo', worktree: true });
    expect(auto.body.worktree?.branch).toMatch(/^agc\/\d{4}-\d{6}$/);
    expect(auto.body.cwd).toBe(`~/repo-${auto.body.worktree?.branch.replace('/', '-')}`);

    const plain = await t.json<LaunchResult>('POST', '/api/launch', { ...ok, cwd: '~/repo' });
    expect(plain.body.cwd).toBe('~/repo');
    expect(plain.body.worktree).toBeUndefined();
    expect(added).toHaveLength(3);
  });

  it('routes from the master to a repository under a wildcard column before creating the worktree', async () => {
    const { git, added, repo } = fakeGit(home);
    mkdirSync(join(repo, '.git'));
    const t = setup({
      home, git,
      launch: { cwd: '~/plain' },
      homeBoard: { ...HOME, columns: [{ name: 'Projects', cwd: null, paths: ['~/*'] }] },
      summarizer: { runner: { async run(prompt) {
        const { choices } = JSON.parse(prompt.split('\n').at(-1)!);
        expect(choices.map((c: { path: string }) => c.path)).toEqual(['~/repo']);
        return '{"result":"1"}';
      } } },
    });
    const r = await t.json<LaunchResult>('POST', '/api/launch', { ...ok, cwd: '~/plain', prompt: 'Fix repo', worktree: true, branch: 'routed' });
    expect(r.body).toMatchObject({ routedFrom: '~/plain', cwd: '~/repo-routed', worktree: { branch: 'routed' } });
    expect(added[0]).toEqual([repo, '-b', 'routed', join(home, 'repo-routed')]);
  });

  it('rejects bad input before it touches git or agterm', async () => {
    const { git, added } = fakeGit(home);
    const t = setup({ home, git });
    const status = async (b: unknown) => (await t.json('POST', '/api/launch', b)).status;
    expect(await status({ ...ok, worktree: 'yes' })).toBe(400);
    expect(await status({ ...ok, branch: 'x' })).toBe(400);
    expect(await status({ ...ok, worktree: true, branch: '-rf' })).toBe(400);
    expect(await status({ ...ok, worktree: true, branch: 'a..b' })).toBe(400);
    expect(await status({ ...ok, worktree: true, branch: 'a b' })).toBe(400);
    expect(await status({ ...ok, cwd: '~/plain', worktree: true })).toBe(400);
    t.agterm.running = false;
    expect(await status({ ...ok, worktree: true, branch: 'never' })).toBe(409);
    expect(existsSync(join(home, 'repo-never'))).toBe(false);
    expect(added).toEqual([]);
    expect(t.agterm.created).toEqual([]);

    const broken = fakeGit(home);
    const t3 = setup({ home, git: broken.git });
    t3.agterm.failWith = 'agterm died';
    expect((await t3.json('POST', '/api/launch', { ...ok, worktree: true, branch: 'orphan' })).status).toBe(500);
    expect(broken.removed).toEqual([join(home, 'repo-orphan'), 'branch orphan']);
    expect(existsSync(join(home, 'repo-orphan'))).toBe(false);

    const failing: GitRunner = async (args, cwd) => (args[0] === 'worktree' ? { code: 128, stdout: '' } : git(args, cwd));
    const t2 = setup({ home, git: failing });
    expect((await t2.json('POST', '/api/launch', { ...ok, worktree: true, branch: 'busy' })).status).toBe(409);
    expect(t2.agterm.created).toEqual([]);

    expect(['main', 'feat/a-b_c.1', 'agc/1130-154210'].every(validBranch)).toBe(true);
    expect(['', '-x', 'a..b', 'a//b', 'a/', 'a.lock', 'a b', 'a~1', 'x'.repeat(81)].some(validBranch)).toBe(false);
    expect(autoBranch(new Date(2026, 10, 30, 9, 5, 7))).toBe('agc/1130-090507');
  });
});

describe('launch templates', () => {
  it('saves, replaces by name, scopes to a column and deletes', async () => {
    const t = setup({ homeBoard: HOME });
    const col = t.services.home.state().columns[0];
    const options = async () => (await t.json<LaunchOptions>('GET', '/api/launch/options')).body.templates;
    expect(await options()).toEqual([]);

    const a = await t.json<LaunchTemplate[]>('POST', '/api/launch/templates', { name: '  Баг   фикс ', prompt: ' Почини баг: ', agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high', worktree: true, autoRun: true });
    expect(a.status).toBe(200);
    expect(a.body).toEqual([{ id: expect.any(Number), columnId: null, name: 'Баг фикс', prompt: 'Почини баг:', agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high', worktree: true, autoRun: true }]);

    await t.json('POST', '/api/launch/templates', { name: 'Ревью PR', prompt: '/code-review', columnId: col.id });
    const again = await t.json<LaunchTemplate[]>('POST', '/api/launch/templates', { name: 'баг фикс', prompt: 'Новый текст' });
    expect(again.body.map((x) => [x.name, x.columnId, x.prompt, x.worktree, x.agent])).toEqual([
      ['баг фикс', null, 'Новый текст', false, null],
      ['Ревью PR', col.id, '/code-review', false, null],
    ]);
    expect(await options()).toEqual(again.body);
    expect(again.body.every((tpl) => !tpl.autoRun)).toBe(true);

    const status = async (b: unknown) => (await t.json('POST', '/api/launch/templates', b)).status;
    expect(await status({ prompt: 'x' })).toBe(400);
    expect(await status({ name: 'x'.repeat(41) })).toBe(400);
    expect(await status({ name: 'a', agent: 'gemini' })).toBe(400);
    expect(await status({ name: 'a', model: 'x; rm' })).toBe(400);
    expect(await status({ name: 'a', worktree: 1 })).toBe(400);
    expect(await status({ name: 'a', autoRun: 1 })).toBe(400);
    expect(await status({ name: 'a', columnId: 999 })).toBe(404);

    expect((await t.json('DELETE', '/api/launch/templates/abc')).status).toBe(404);
    const left = await t.json<LaunchTemplate[]>('DELETE', `/api/launch/templates/${again.body[0].id}`);
    expect(left.body.map((x) => x.name)).toEqual(['Ревью PR']);
    await t.json('DELETE', `/api/home/columns/${col.id}`);
    expect(await options()).toEqual([]);
  });
});
