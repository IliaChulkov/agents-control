import { execFile, execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CardDiff, ReviewSent, ReviewState, ReviewThread } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { openDb } from './db.js';
import { execGit } from './git.js';
import { REVIEW_ROUNDS_KEEP, hashLines, markOf, relocate, takeSnapshot } from './reviews.js';

const FILE = Array.from({ length: 20 }, (_, i) => `line ${i + 1} of the file`);

describe('relocate', () => {
  it('finds untouched code after a shift', () => {
    const snap = takeSnapshot(FILE, 10, 11);
    const cur = ['new 1', 'new 2', 'new 3', ...FILE];
    expect(relocate(snap, cur)).toEqual({ mark: 'untouched', at: { from: 13, line: 14 } });
  });

  it('sees changed code by its context', () => {
    const snap = takeSnapshot(FILE, 10, 10);
    const cur = [...FILE.slice(0, 9), 'rewritten line', ...FILE.slice(10)];
    expect(relocate(snap, ['x', ...cur])).toEqual({ mark: 'changed', at: { from: 11, line: 11 } });
  });

  it('says gone when neither code nor context is left', () => {
    expect(relocate(takeSnapshot(FILE, 10, 10), ['a', 'b'])).toEqual({ mark: 'gone', at: null });
    expect(markOf({ line: 3, side: 'new', snapshot: takeSnapshot(FILE, 3, 3) }, null)).toEqual({ mark: 'gone', at: null });
  });

  it('does not take a common line elsewhere for the commented one', () => {
    const code = ['function a() {', '  one();', '}', '', 'function b() {', '  two();', '}'];
    const snap = takeSnapshot(code, 3, 3);
    const cur = ['function a() {', '  one();', '  extra();', '};', '', 'function b() {', '  two();', '}'];
    expect(relocate(snap, cur).mark).toBe('changed');
  });

  it('compares the code that took the place of deleted lines', () => {
    const old = ['a', 'b', 'gone 1', 'gone 2', 'c', 'd'];
    const now = ['a', 'b', 'instead', 'c', 'd'];
    const snap = { ...takeSnapshot(old, 3, 4), between: ['instead'] };
    expect(markOf({ line: 4, side: 'old', snapshot: snap }, ['top', ...now])).toEqual({ mark: 'untouched', at: { from: 4, line: 4 } });
    expect(markOf({ line: 4, side: 'old', snapshot: snap }, ['a', 'b', 'other', 'c', 'd']).mark).toBe('changed');
    expect(markOf({ line: 4, side: 'old', snapshot: snap }, old).mark).toBe('changed');
  });

  it('compares a whole file for a file comment', () => {
    const snap = { start: 1, before: [], lines: [], after: [], eof: true, hash: hashLines(FILE) };
    expect(markOf({ line: null, side: 'new', snapshot: snap }, FILE).mark).toBe('untouched');
    expect(markOf({ line: null, side: 'new', snapshot: snap }, [...FILE, 'more']).mark).toBe('changed');
  });
});

describe('migration', () => {
  it('creates the review tables', () => {
    const db = openDb(':memory:');
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'review_%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(['review_replies', 'review_rounds', 'review_threads']);
  });
});

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'agc-review-'));
  roots.push(root);
  const g = (...args: string[]) => execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'a.txt'), FILE.join('\n') + '\n');
  writeFileSync(join(root, 'b.txt'), 'keep\n');
  g('add', '-A');
  g('commit', '-q', '-m', 'init');
  return root;
}

const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root }).toString().trim();

async function card(root: string) {
  const t = setup({ git: execGit() });
  await t.req('POST', '/api/hooks/SessionStart', { session_id: 'r1', cwd: root, hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': 'TAB-R', 'X-Agterm-Pane': 'left' });
  t.agterm.tabs.set('TAB-R', 'cc repo');
  return t;
}

describe('review rounds', () => {
  it('keeps a round with a snapshot, marks comments after edits and shows only the edits since the round', async () => {
    const root = repo();
    const lines = [...FILE];
    lines[4] = 'edited line 5';
    writeFileSync(join(root, 'a.txt'), lines.join('\n') + '\n');
    writeFileSync(join(root, 'new.txt'), 'untracked\n');
    git(root, 'add', 'b.txt');
    const indexBefore = git(root, 'ls-files', '-s');
    const statusBefore = git(root, 'status', '--porcelain');
    const t = await card(root);

    const review = {
      scope: 'work',
      note: 'общее',
      comments: [
        { path: 'a.txt', line: 5, side: 'new', code: 'edited line 5', text: 'плохое имя' },
        { path: 'a.txt', line: 15, side: 'new', code: 'line 15 of the file', text: 'а тут?' },
        { path: 'a.txt', line: 18, side: 'new', code: 'line 18 of the file', text: 'убери' },
        { path: 'new.txt', line: null, side: 'new', text: 'зачем файл' },
      ],
    };
    const sent = await t.json<ReviewSent>('POST', '/api/cards/r1/review', review);
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ delivered: true, round: 1 });
    expect(t.agterm.sent.at(-1)?.text).toContain('agc review reply <номер>');
    expect(git(root, 'ls-files', '-s')).toBe(indexBefore);
    expect(git(root, 'status', '--porcelain')).toBe(statusBefore);
    const rev = git(root, 'rev-parse', 'refs/agc/review/r1/1');
    expect(git(root, 'show', `${rev}:new.txt`)).toBe('untracked');
    expect(git(root, 'show', `${rev}:a.txt`)).toContain('edited line 5');

    const state0 = await t.json<ReviewState>('GET', '/api/cards/r1/reviews');
    expect(state0.body.rounds).toHaveLength(1);
    expect(state0.body.rounds[0]).toMatchObject({ n: 1, note: 'общее', since: true });
    expect(state0.body.rounds[0].threads.map((x) => [x.ref, x.mark])).toEqual([
      ['1', 'untouched'],
      ['2', 'untouched'],
      ['3', 'untouched'],
      ['4', 'untouched'],
    ]);

    const next = ['added on top', ...lines];
    next[5] = 'renamed line 5';
    next.splice(16, 6);
    writeFileSync(join(root, 'a.txt'), next.join('\n') + '\n');
    writeFileSync(join(root, 'new.txt'), 'untracked\nmore\n');
    const state = (await t.json<ReviewState>('GET', '/api/cards/r1/reviews')).body;
    const marks = state.rounds[0].threads.map((x) => [x.ref, x.mark, x.at]);
    expect(marks).toEqual([
      ['1', 'changed', { from: 6, line: 6 }],
      ['2', 'untouched', { from: 16, line: 16 }],
      ['3', 'gone', null],
      ['4', 'changed', null],
    ]);

    const since = await t.json<CardDiff>('GET', '/api/cards/r1/diff?since=1');
    expect(since.status).toBe(200);
    expect(since.body).toMatchObject({ since: 1, scope: 'work', base: null });
    expect(since.body.files.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt']);
    const added = since.body.files.find((f) => f.path === 'a.txt')!.hunks.flatMap((h) => h.lines).filter((l) => l.type === 'add').map((l) => l.text);
    expect(added).toEqual(['added on top', 'renamed line 5']);
    expect((await t.json('GET', '/api/cards/r1/diff?since=7')).status).toBe(404);
    expect((await t.json('GET', '/api/cards/r1/diff?since=x')).status).toBe(400);
    expect(git(root, 'for-each-ref', '--format=%(refname)', 'refs/agc/')).toBe('refs/agc/review/r1/1');
  });

  it('takes agent and user replies in a thread, closes it and reopens on a new agent reply', async () => {
    const root = repo();
    const t = await card(root);
    await t.json('POST', '/api/cards/r1/review', { comments: [{ path: 'a.txt', line: 2, side: 'new', code: 'line 2 of the file', text: 'раз' }] });
    await t.json('POST', '/api/cards/r1/review', { comments: [{ path: 'a.txt', line: 3, side: 'new', text: 'два' }, { path: 'a.txt', line: 4, side: 'new', text: 'три' }] });

    const caller = { claudeSessionId: 'r1', callerCwd: root };
    const r = await t.json<ReviewThread>('POST', '/api/review/reply', { ref: '2', text: 'не согласен: так короче', ...caller });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ round: 2, n: 2, text: 'три', replies: [{ author: 'agent', text: 'не согласен: так короче' }] });
    const old = await t.json<ReviewThread>('POST', '/api/review/reply', { ref: '1', round: 1, text: 'сделал', ...caller });
    expect(old.body).toMatchObject({ round: 1, n: 1 });
    expect((await t.json('POST', '/api/review/reply', { ref: '9', text: 'x', ...caller })).status).toBe(404);
    expect((await t.json('POST', '/api/review/reply', { ref: 'abc', text: 'x', ...caller })).status).toBe(400);
    expect((await t.json('POST', '/api/review/reply', { ref: '1', text: 'x', claudeSessionId: 'nobody' })).status).toBe(404);
    expect((await t.json('POST', '/api/review/reply', { ref: '1', text: '', ...caller })).status).toBe(400);

    const id = r.body.id;
    const user = await t.json<ReviewSent>('POST', `/api/cards/r1/reviews/threads/${id}/reply`, { text: 'ладно, оставь' });
    expect(user.body.delivered).toBe(true);
    expect(t.agterm.sent.at(-1)?.text).toBe('Ответ на замечание 2 (`a.txt:4`): ладно, оставь\n\nОтветить в тред: `agc review reply 2 "<текст>"`');
    expect(user.body.thread?.replies.map((x) => x.author)).toEqual(['agent', 'user']);
    await t.json('POST', `/api/cards/r1/reviews/threads/${old.body.id}/reply`, { text: 'точно?' });
    expect(t.agterm.sent.at(-1)?.text).toContain('Ответ на замечание 1 из раунда 1');
    expect(t.agterm.sent.at(-1)?.text).toContain('agc review reply 1 --round 1');

    const closed = await t.json<ReviewThread>('POST', `/api/cards/r1/reviews/threads/${id}/close`, {});
    expect(closed.body.closed).toBe(true);
    expect((await t.json<ReviewThread>('POST', `/api/cards/r1/reviews/threads/${id}/close`, { closed: false })).body.closed).toBe(false);
    await t.json('POST', `/api/cards/r1/reviews/threads/${id}/close`, {});
    await t.json('POST', '/api/review/reply', { ref: '2', text: 'еще одно', ...caller });
    const state = (await t.json<ReviewState>('GET', '/api/cards/r1/reviews')).body;
    expect(state.rounds.map((x) => x.n)).toEqual([2, 1]);
    expect(state.rounds[0].threads[1]).toMatchObject({ closed: false });
    expect(state.rounds[0].threads[1].replies).toHaveLength(3);

    expect((await t.json('POST', '/api/cards/r1/reviews/rounds/2/close')).status).toBe(200);
    expect((await t.json<ReviewState>('GET', '/api/cards/r1/reviews')).body.rounds[0].threads.every((x) => x.closed)).toBe(true);
    expect((await t.json('POST', '/api/cards/r1/reviews/threads/999/reply', { text: 'x' })).status).toBe(404);
  });

  it('asks about a hunk and takes the answer by the number the server gave', async () => {
    const root = repo();
    const lines = [...FILE];
    lines[9] = 'changed 10';
    writeFileSync(join(root, 'a.txt'), lines.join('\n') + '\n');
    const t = await card(root);
    const q = await t.json<ReviewSent>('POST', '/api/cards/r1/reviews/question', { path: 'a.txt', from: 7, to: 13, code: ' line 7\n-line 10 of the file\n+changed 10\n line 11', text: '' });
    expect(q.status).toBe(200);
    expect(q.body.thread).toMatchObject({ kind: 'question', ref: 'q1', round: null, text: 'Зачем это изменение?' });
    const msg = t.agterm.sent.at(-1)?.text ?? '';
    expect(msg).toContain('Вопрос q1 к куску `a.txt:7-13`');
    expect(msg).toContain('```diff\n line 7\n-line 10 of the file\n+changed 10');
    expect(msg).toContain('agc review reply q1 "<ответ>"');

    const ans = await t.json<ReviewThread>('POST', '/api/review/reply', { ref: 'q1', text: 'чтобы починить баг', claudeSessionId: 'r1' });
    expect(ans.body.replies).toEqual([expect.objectContaining({ author: 'agent', text: 'чтобы починить баг' })]);

    writeFileSync(join(root, 'a.txt'), ['top', 'top 2', ...lines].join('\n') + '\n');
    const state = (await t.json<ReviewState>('GET', '/api/cards/r1/reviews')).body;
    expect(state.questions).toEqual([expect.objectContaining({ ref: 'q1', mark: null, at: { from: 9, line: 15 } })]);
    const q2 = await t.json<ReviewSent>('POST', '/api/cards/r1/reviews/question', { path: 'a.txt', from: 1, to: 2, code: '+top', text: 'А это?' });
    expect(q2.body.thread?.ref).toBe('q2');
    expect((await t.json('POST', '/api/cards/r1/reviews/question', { path: 'a.txt', from: 'x', to: 2, code: '' })).status).toBe(400);
  });

  it('keeps the last 10 rounds and drops the refs of older ones', async () => {
    const root = repo();
    const t = await card(root);
    for (let i = 1; i <= REVIEW_ROUNDS_KEEP + 1; i++) {
      writeFileSync(join(root, 'b.txt'), `v${i}\n`);
      await t.json('POST', '/api/cards/r1/review', { comments: [{ path: 'b.txt', line: 1, side: 'new', text: `r${i}` }] });
    }
    const state = (await t.json<ReviewState>('GET', '/api/cards/r1/reviews')).body;
    expect(state.rounds.map((r) => r.n)).toEqual(Array.from({ length: REVIEW_ROUNDS_KEEP }, (_, i) => REVIEW_ROUNDS_KEEP + 1 - i));
    const refs = git(root, 'for-each-ref', '--format=%(refname)', 'refs/agc/review/r1/').split('\n').sort();
    expect(refs).toHaveLength(REVIEW_ROUNDS_KEEP);
    expect(refs).not.toContain('refs/agc/review/r1/1');
    expect((await t.json('GET', '/api/cards/r1/diff?since=1')).status).toBe(404);
  });

  it('does not keep a round when the message did not reach the tab, and works without git', async () => {
    const root = repo();
    const t = await card(root);
    t.agterm.failWith = 'tab is gone';
    const r = await t.json<ReviewSent>('POST', '/api/cards/r1/review', { comments: [{ path: 'a.txt', line: 1, side: 'new', text: 'x' }] });
    expect(r.body.delivered).toBe(false);
    expect((await t.json<ReviewState>('GET', '/api/cards/r1/reviews')).body.rounds).toEqual([]);
    expect(git(root, 'for-each-ref', 'refs/agc/review/')).toBe('');

    const plain = mkdtempSync(join(tmpdir(), 'agc-review-plain-'));
    roots.push(plain);
    t.agterm.failWith = null;
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: plain, hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' });
    t.agterm.tabs.set('TAB-P', 'cc plain');
    const p = await t.json<ReviewSent>('POST', '/api/cards/p1/review', { comments: [{ path: 'x.txt', line: 1, side: 'new', code: 'x', text: 'x' }] });
    expect(p.body).toMatchObject({ delivered: true, round: 1 });
    const ps = (await t.json<ReviewState>('GET', '/api/cards/p1/reviews')).body;
    expect(ps.rounds[0]).toMatchObject({ since: false });
    unlinkSync(join(root, 'b.txt'));
  });
});

describe('agc review reply', () => {
  it('posts the reply of the agent from its tab into the thread', async () => {
    const root = repo();
    const t = await card(root);
    await t.json('POST', '/api/cards/r1/review', { comments: [{ path: 'a.txt', line: 2, side: 'new', text: 'раз' }] });
    const server = serve({ fetch: t.app.fetch, hostname: '127.0.0.1', port: 0 });
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    const bin = join(__dirname, '..', '..', 'bin', 'agc');
    const run = (...args: string[]) =>
      new Promise<{ code: number; out: string }>((done) =>
        execFile(process.execPath, [bin, ...args], { cwd: root, env: { ...process.env, AGC_LANG: 'ru', AGC_PORT: String(port), CLAUDE_CODE_SESSION_ID: 'r1', AGTERM_SESSION_ID: '', AGTERM_PANE: '' } }, (err, stdout, stderr) =>
          done({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
        ),
      );
    try {
      expect(await run('review', 'reply', '1', 'не согласен,', 'так проще')).toEqual({ code: 0, out: 'ответ лег в тред замечания 1 (раунд 1)\n' });
      expect(await run('review', 'reply', '1', 'еще', '--round', '1')).toMatchObject({ code: 0 });
      expect(await run('review', 'reply', '5', 'нет такого')).toMatchObject({ code: 1, out: expect.stringContaining('404') });
      expect(await run('review', 'reply', '1', 'x', '--round', 'two')).toMatchObject({ code: 1 });
      const state = (await t.json<ReviewState>('GET', '/api/cards/r1/reviews')).body;
      expect(state.rounds[0].threads[0].replies.map((r) => r.text)).toEqual(['не согласен, так проще', 'еще']);
    } finally {
      server.close();
    }
  });
});
