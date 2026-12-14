import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { execGit } from './git.js';

let root: string;
const shas: string[] = [];
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'pipe' }).toString().trim();
const t = setup({ git: execGit() });
const get = (path: string) => t.req('GET', `/api/cards/c1/${path}`);
const dirty = () => writeFileSync(join(root, 'a.txt'), 'dirty\n');
const onMain = async (fn: () => Promise<void>) => {
  git('checkout', '-q', '-f', 'main');
  try {
    await fn();
  } finally {
    git('checkout', '-q', '-f', 'feat');
    dirty();
  }
};
const commit = (msg: string) => {
  git('add', '-A');
  git('commit', '-q', '-m', msg);
  shas.push(git('rev-parse', 'HEAD'));
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'agc-commits-')));
  git('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  commit('base');
  git('checkout', '-q', '-b', 'feat');
  writeFileSync(join(root, 'a.txt'), 'one\ntwo\n');
  commit('add two');
  writeFileSync(join(root, 'b.txt'), 'b1\nb2\n');
  commit('add b');
  writeFileSync(join(root, 'a.txt'), 'ONE\ntwo\n');
  git('mv', 'b.txt', 'c.txt');
  commit('rename b, change a');
  dirty();
  await t.req('POST', '/api/hooks/SessionStart', { session_id: 'c1', cwd: root, hook_event_name: 'SessionStart' });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('GET /api/cards/:id/commits', () => {
  it('lists the commits of the branch, newest first, with stats', async () => {
    const r = await get('commits');
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.base).toBe('main');
    expect(body.truncated).toBe(false);
    expect(body.commits.map((c: { title: string }) => c.title)).toEqual(['rename b, change a', 'add b', 'add two']);
    const [last, mid, first] = body.commits;
    expect(last).toMatchObject({ sha: shas[3], short: shas[3].slice(0, 7), author: 'Tester', additions: 1, deletions: 1 });
    expect(mid).toMatchObject({ sha: shas[2], additions: 2, deletions: 0 });
    expect(first).toMatchObject({ sha: shas[1], additions: 1, deletions: 0 });
    expect(typeof first.time).toBe('number');
  });

  it('is empty on the base branch', async () => {
    await onMain(async () => {
      expect(await (await get('commits')).json()).toMatchObject({ commits: [], truncated: false });
    });
  });
});

describe('GET /api/cards/:id/diff scope=commits', () => {
  it('diffs one commit against its parent', async () => {
    const r = await get(`diff?scope=commits&from=${shas[2]}&to=${shas[2]}`);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.scope).toBe('commits');
    expect(body.scopes).toEqual(['branch', 'work']);
    expect(body.range).toEqual({ from: shas[2], to: shas[2] });
    expect(body.files.map((f: { path: string; status: string }) => [f.path, f.status])).toEqual([['b.txt', 'added']]);
    expect(body.additions).toBe(2);
  });

  it('diffs a range from the parent of from to to, and ignores the working copy', async () => {
    const r = await get(`diff?scope=commits&from=${shas[1]}&to=${shas[3]}`);
    const body = await r.json();
    expect(body.files.map((f: { path: string; status: string }) => [f.path, f.status]).sort()).toEqual([
      ['a.txt', 'modified'],
      ['c.txt', 'added'],
    ]);
    const a = body.files.find((f: { path: string }) => f.path === 'a.txt');
    expect(a.hunks[0].lines.map((l: { text: string }) => l.text)).toEqual(['one', 'ONE', 'two']);
    expect(body.files.some((f: { untracked: boolean }) => f.untracked)).toBe(false);
  });

  it('takes a short sha, either order, and to defaults to from', async () => {
    const swapped = await (await get(`diff?scope=commits&from=${shas[3].slice(0, 8)}&to=${shas[1].slice(0, 8)}`)).json();
    expect(swapped.range).toEqual({ from: shas[1], to: shas[3] });
    const one = await (await get(`diff?scope=commits&from=${shas[1]}`)).json();
    expect(one.range).toEqual({ from: shas[1], to: shas[1] });
  });

  it('rejects a sha outside the branch, an option, garbage and a missing sha', async () => {
    const base = git('rev-parse', 'main');
    for (const bad of [base, '--output=/tmp/x', '-p', 'HEAD', 'main', 'zzzzzzz', '1234567', 'abc', `${shas[1]}^`, `${shas[1]};ls`, '']) {
      const r = await get(`diff?scope=commits&from=${encodeURIComponent(bad)}&to=${shas[3]}`);
      expect(r.status, `from=${bad}`).toBe(400);
      const r2 = await get(`diff?scope=commits&from=${shas[1]}&to=${encodeURIComponent(bad)}`);
      expect(r2.status, `to=${bad}`).toBe(400);
    }
    expect((await get('diff?scope=commits')).status).toBe(400);
    expect((await get(`diff?scope=branch&from=${shas[1]}`)).status).toBe(400);
  });

  it('refuses commits on a branch without commits of its own', async () => {
    await onMain(async () => {
      expect((await get(`diff?scope=commits&from=${shas[1]}&to=${shas[1]}`)).status).toBe(400);
    });
  });
});

describe('GET /api/cards/:id/file scope=commits', () => {
  it('serves the parent of from as old and to as new, not the working copy', async () => {
    const q = (rev: string, path: string, extra = '') => get(`file?path=${path}&rev=${rev}&scope=commits&from=${shas[1]}&to=${shas[3]}${extra}`);
    expect(await (await q('old', 'a.txt')).text()).toBe('one\n');
    expect(await (await q('new', 'a.txt')).text()).toBe('ONE\ntwo\n');
    expect(await (await q('new', 'c.txt')).text()).toBe('b1\nb2\n');
    expect(await (await q('old', 'c.txt', '&oldPath=b.txt')).status).toBe(404);
    expect((await q('old', 'b.txt')).status).toBe(404);
  });

  it('reads a single commit and the old side of the first commit of the branch', async () => {
    const one = (rev: string, path: string) => get(`file?path=${path}&rev=${rev}&scope=commits&from=${shas[2]}&to=${shas[2]}`);
    expect(await (await one('new', 'b.txt')).text()).toBe('b1\nb2\n');
    expect((await one('old', 'b.txt')).status).toBe(404);
    expect(await (await one('old', 'a.txt')).text()).toBe('one\ntwo\n');
  });

  it('rejects a bad sha', async () => {
    expect((await get(`file?path=a.txt&rev=new&scope=commits&from=-p&to=${shas[3]}`)).status).toBe(400);
    expect((await get(`file?path=a.txt&rev=new&scope=commits&from=${shas[0]}&to=${shas[3]}`)).status).toBe(400);
    expect((await get('file?path=a.txt&rev=new&scope=commits')).status).toBe(400);
  });
});
