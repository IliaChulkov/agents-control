import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { execGit } from './git.js';
import { scopeArgs } from './prereview.js';

const api = '/api/cards/d';
const file = 'src/yearReviewImage.ts';
let dir: string;

async function fixture() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'agc-project-diff-')));
  const repo = join(dir, 'main');
  const work = join(dir, 'session');
  const transcript = join(dir, 'session.jsonl');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  mkdirSync(join(repo, 'src'), { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.org');
  writeFileSync(join(repo, file), 'original\n');
  writeFileSync(join(repo, 'other.txt'), 'original\n');
  git('add', '.');
  git('update-ref', 'refs/heads/main', git('commit-tree', git('write-tree'), '-m', 'fixture'));
  git('worktree', 'add', '-q', '--detach', work, 'HEAD');
  writeFileSync(join(repo, file), 'main edit\n');
  writeFileSync(join(repo, 'other.txt'), 'unrelated\n');
  writeFileSync(join(repo, 'ignored.txt'), 'untracked\n');
  const content = [['Edit', file], ['Read', 'other.txt'], ['Write', 'new[1].txt']].map(([name, path]) => ({ type: 'tool_use', name, input: { file_path: join(repo, path) } }));
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content } }) + '\n');
  const t = setup({ git: execGit() });
  await t.req('POST', '/api/hooks/SessionStart', { session_id: 'd', cwd: work, hook_event_name: 'SessionStart', transcript_path: transcript }, { 'X-Agterm-Session': 'TAB-D', 'X-Agterm-Pane': 'left' });
  t.agterm.tabs.set('TAB-D', 'cc repo');
  const get = async (path: string) => (await t.json('GET', api + path)).body;
  return { ...t, repo, work, git, get };
}

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('opens only edited main checkout files when the linked worktree is clean', async () => {
  const { repo, work, get, req, services } = await fixture();
  writeFileSync(join(repo, 'new[1].txt'), 'new\n');
  writeFileSync(join(repo, 'new1.txt'), 'unrelated\n');
  expect(await get('/diff')).toMatchObject({ scope: 'project', scopes: ['work', 'project'], cwd: repo, files: [{ path: file }, { path: 'new[1].txt', untracked: true }] });
  expect(await get('/diff?scope=work')).toMatchObject({ scope: 'work', cwd: work, files: [] });
  const read = (query: string) => req('GET', api + '/file?scope=project&' + query);
  expect(await (await read('rev=new&path=' + file)).text()).toBe('main edit\n');
  expect(await (await read('rev=old&path=' + file)).text()).toBe('original\n');
  expect((await read('path=other.txt')).status).toBe(404);
  expect((await read('path=' + file + '&rev=old&oldPath=other.txt')).status).toBe(404);
  const target = await services.cards.diffTarget('d', { scope: 'project' });
  expect(target.cwd).toBe(repo);
  expect(scopeArgs(target)).toEqual(['--raw', '--path', file, '--path', 'new[1].txt']);
});

it('prefers local edits and drops the main checkout option once its edits are gone', async () => {
  const { work, get, git } = await fixture();
  writeFileSync(join(work, file), 'session edit\n');
  expect(await get('/diff')).toMatchObject({ scope: 'work', scopes: ['work', 'project'], cwd: work, files: [{ path: file }] });
  expect(await get('/diff?scope=project')).toMatchObject({ scope: 'project', files: [{ path: file }] });
  git('restore', '--', file);
  expect(await get('/diff')).toMatchObject({ scope: 'work', scopes: ['work'] });
  git('-C', work, 'restore', '--', file);
  expect(await get('/diff')).toMatchObject({ scope: 'work', files: [] });
});

it('keeps comments, questions and snapshots separate across checkouts', async () => {
  const { repo, get, json, git, agterm } = await fixture();
  const comment = { path: file, line: 1, text: 'change', side: 'new' };
  const sent = await json('POST', api + '/review', { scope: 'project', comments: [comment] });
  expect(sent.body.round).toBe(1);
  expect(agterm.sent.at(-1)?.text).toContain(repo);
  expect(git('show', 'refs/agc/review/d/1:other.txt')).toBe('original');
  expect(git('diff', '--cached', '--name-only')).toBe('');
  const q = await json('POST', api + '/reviews/question', { scope: 'project', path: file, from: 1, to: 1, code: 'main edit', text: 'why?' });
  expect(q.status).toBe(200);
  expect(await get('/reviews')).toEqual({ rounds: [], questions: [] });
  expect(await get('/reviews?scope=project')).toMatchObject({ rounds: [{ n: 1 }], questions: [{ path: file }] });
  expect((await json('GET', api + '/diff?since=1')).status).toBe(404);
  writeFileSync(join(repo, file), 'after review\n');
  expect(await get('/diff?scope=project&since=1')).toMatchObject({ scope: 'project', since: 1, files: [{ path: file, additions: 1, deletions: 1 }] });
});
