import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardDiff, SentMessage } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { DIFF_MAX_FILE_LINES, REVIEW_MAX, REVIEW_MAX_COMMENTS, reviewReplyHint, cardDiff, parseDiff, reviewPrompt } from './diff.js';
import type { GitRunner } from './git.js';

const SAMPLE = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,5 @@ export function a() {
 const one = 1;
-const two = 2;
+const two = 22;
+const three = 3;
 return one;
\\ No newline at end of file
@@ -10,2 +11,1 @@
 tail
--- old comment
diff --git a/new file.txt b/new file.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new file.txt
@@ -0,0 +1,2 @@
+hello
+world
diff --git a/gone.md b/gone.md
deleted file mode 100644
index 4444444..0000000
--- a/gone.md
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/old/name.ts b/new/name.ts
similarity index 90%
rename from old/name.ts
rename to new/name.ts
index 5555555..6666666 100644
--- a/old/name.ts
+++ b/new/name.ts
@@ -3,1 +3,1 @@
-x
+y
diff --git a/pic.png b/pic.png
index 7777777..8888888 100644
Binary files a/pic.png and b/pic.png differ
`;

describe('parseDiff', () => {
  it('splits files, statuses, hunks and numbers the lines', () => {
    const files = parseDiff(SAMPLE);
    expect(files.map((f) => [f.path, f.status, f.oldPath, f.binary, f.additions, f.deletions])).toEqual([
      ['src/a.ts', 'modified', null, false, 2, 2],
      ['new file.txt', 'added', null, false, 2, 0],
      ['gone.md', 'deleted', null, false, 0, 1],
      ['new/name.ts', 'renamed', 'old/name.ts', false, 1, 1],
      ['pic.png', 'modified', null, true, 0, 0],
    ]);
    const [a] = files;
    expect(a.hunks.map((h) => h.header)).toEqual(['@@ -1,4 +1,5 @@ export function a() {', '@@ -10,2 +11,1 @@']);
    expect(a.hunks[0].lines).toEqual([
      { type: 'ctx', old: 1, new: 1, text: 'const one = 1;' },
      { type: 'del', old: 2, new: null, text: 'const two = 2;' },
      { type: 'add', old: null, new: 2, text: 'const two = 22;' },
      { type: 'add', old: null, new: 3, text: 'const three = 3;' },
      { type: 'ctx', old: 3, new: 4, text: 'return one;' },
    ]);
    expect(a.hunks[1].lines).toEqual([
      { type: 'ctx', old: 10, new: 11, text: 'tail' },
      { type: 'del', old: 11, new: null, text: '-- old comment' },
    ]);
    expect(parseDiff('')).toEqual([]);
  });

  it('cuts a very long file and still counts every line', () => {
    const body = Array.from({ length: DIFF_MAX_FILE_LINES + 50 }, (_, i) => `+line ${i}`).join('\n');
    const [f] = parseDiff(`diff --git a/big.txt b/big.txt\nnew file mode 100644\n--- /dev/null\n+++ b/big.txt\n@@ -0,0 +1,${DIFF_MAX_FILE_LINES + 50} @@\n${body}\n`);
    expect(f.truncated).toBe(true);
    expect(f.additions).toBe(DIFF_MAX_FILE_LINES + 50);
    expect(f.hunks[0].lines).toHaveLength(DIFF_MAX_FILE_LINES);
  });
});

const WORK = `diff --git a/a.txt b/a.txt
index 2222222..3333333 100644
--- a/a.txt
+++ b/a.txt
@@ -1,2 +1,3 @@
 one
 TWO
+three
`;
const BRANCH = `diff --git a/a.txt b/a.txt
index 1111111..3333333 100644
--- a/a.txt
+++ b/a.txt
@@ -1,2 +1,3 @@
 one
-two
+TWO
+three
`;
const UNTRACKED = `diff --git a/dir/новый файл.txt b/dir/новый файл.txt
new file mode 100644
index 0000000..4444444
--- /dev/null
+++ b/dir/новый файл.txt
@@ -0,0 +1,2 @@
+x
+y
`;

function fakeRepo(opts: { repo?: boolean; ahead?: boolean; head?: boolean } = {}) {
  const calls: string[][] = [];
  const dirs: string[] = [];
  const ok = (stdout: string) => ({ code: 0, stdout });
  const fail = { code: 1, stdout: '' };
  const head = opts.head === false ? null : 'h2';
  const base = opts.ahead === false ? 'h2' : 'h1';
  const git: GitRunner = async (args, cwd) => {
    calls.push(args);
    dirs.push(cwd);
    const a = args.join(' ');
    if (a === 'rev-parse --is-inside-work-tree') return opts.repo === false ? fail : ok('true\n');
    if (a === 'rev-parse --show-toplevel') return ok('/repo\n');
    if (a === 'branch --show-current') return ok('feature\n');
    if (a === 'rev-parse --verify --quiet HEAD') return head ? ok(`${head}\n`) : fail;
    if (a === 'rev-parse --verify --quiet main^{commit}') return ok('h1\n');
    if (a === 'merge-base main HEAD') return ok(`${base}\n`);
    if (args.includes('ls-files')) return ok('dir/новый файл.txt\0');
    if (args.includes('--no-index')) return { code: 1, stdout: UNTRACKED };
    if (args.includes('diff')) return ok(args.at(-2) === 'h1' ? BRANCH : WORK);
    return fail;
  };
  return { git, calls, dirs };
}

describe('cardDiff', () => {
  it('shows the whole branch against its base by default, with untracked files as new', async () => {
    const { git, calls, dirs } = fakeRepo();
    const branch = await cardDiff(git, '/repo/pkg');
    expect(dirs.slice(0, 2)).toEqual(['/repo/pkg', '/repo/pkg']);
    expect(new Set(dirs.slice(2))).toEqual(new Set(['/repo']));
    expect(branch).toMatchObject({ scope: 'branch', scopes: ['branch', 'work'], cwd: '/repo/pkg', branch: 'feature', base: 'main', additions: 4, deletions: 1, truncated: false });
    expect(branch.files.map((f) => [f.path, f.status, f.untracked, f.additions, f.deletions])).toEqual([
      ['a.txt', 'modified', false, 2, 1],
      ['dir/новый файл.txt', 'added', true, 2, 0],
    ]);
    const diff = calls.find((c) => c.includes('diff') && !c.includes('--no-index')) as string[];
    expect(diff.slice(-2)).toEqual(['h1', '--']);
    expect(diff).toEqual(expect.arrayContaining(['core.quotepath=false', '--no-color', '--no-ext-diff', '-M']));
    expect(calls.find((c) => c.includes('--no-index'))?.slice(-3)).toEqual(['--', '/dev/null', 'dir/новый файл.txt']);
  });

  it('shows only what is not committed for scope=work, and when the branch has no commits of its own', async () => {
    const { git, calls } = fakeRepo();
    const work = await cardDiff(git, '/repo', { scope: 'work' });
    expect(work).toMatchObject({ scope: 'work', scopes: ['branch', 'work'], base: 'HEAD', additions: 3, deletions: 0 });
    expect(work.files[0].hunks[0].lines.at(-1)).toEqual({ type: 'add', old: null, new: 3, text: 'three' });
    expect(calls.find((c) => c.includes('diff') && !c.includes('--no-index'))?.slice(-2)).toEqual(['h2', '--']);

    const same = await cardDiff(fakeRepo({ ahead: false }).git, '/repo', { scope: 'branch' });
    expect(same).toMatchObject({ scope: 'work', scopes: ['work'], base: 'HEAD' });

    const fresh = fakeRepo({ head: false });
    expect(await cardDiff(fresh.git, '/repo')).toMatchObject({ scope: 'work', scopes: ['work'] });
    expect(fresh.calls.find((c) => c.includes('diff') && !c.includes('--no-index'))?.at(-2)).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  });

  it('rejects a bad scope and a folder that is not a repo', async () => {
    await expect(cardDiff(fakeRepo().git, '/repo', { scope: 'nope' })).rejects.toMatchObject({ status: 400 });
    await expect(cardDiff(fakeRepo({ repo: false }).git, '/repo')).rejects.toMatchObject({ status: 409 });
  });

  it('serves the diff of a card and types review comments into its tab', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agc-diff-'));
    const t = setup({ git: fakeRepo().git });
    const headers = { 'X-Agterm-Session': 'TAB-D', 'X-Agterm-Pane': 'left' };
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'd1', cwd: root, hook_event_name: 'SessionStart' }, headers);
    const diff = await t.json<CardDiff>('GET', '/api/cards/d1/diff?scope=work');
    expect(diff.status).toBe(200);
    expect(diff.body).toMatchObject({ scope: 'work', cwd: root });
    expect(diff.body.files.map((f) => f.path)).toEqual(['a.txt', 'dir/новый файл.txt']);
    expect((await t.json<CardDiff>('GET', '/api/cards/d1/diff')).body.scope).toBe('branch');
    expect((await t.json('GET', '/api/cards/d1/diff?scope=bad')).status).toBe(400);
    expect((await t.json('GET', '/api/cards/nope/diff')).status).toBe(404);

    const review = { comments: [{ path: 'a.txt', line: 3, side: 'new', code: 'three', text: 'Зачем это?' }] };
    expect((await t.json('POST', '/api/cards/d1/review', review)).status).toBe(409);
    t.agterm.tabs.set('TAB-D', 'cc repo');
    const sent = await t.json<SentMessage>('POST', '/api/cards/d1/review', review);
    expect(sent.body.delivered).toBe(true);
    expect(t.agterm.sent.at(-1)).toMatchObject({ target: 'TAB-D', text: reviewPrompt(review) });
    expect((await t.json('POST', '/api/cards/d1/review', { comments: [] })).status).toBe(400);

    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'd2', cwd: '/nonexistent/dir', hook_event_name: 'SessionStart' });
    expect((await t.json('GET', '/api/cards/d2/diff')).status).toBe(409);
    rmSync(root, { recursive: true, force: true });
  });
});

describe('reviewPrompt', () => {
  it('lists every comment with its place and code line', () => {
    const text = reviewPrompt({
      note: 'В целом ок',
      comments: [
        { path: 'src/a.ts', line: 12, side: 'new', code: '  const x = 1;  ', text: 'Назови понятнее\nи вынеси в константу' },
        { path: 'src/b.ts', line: 4, side: 'old', text: 'Зря удалил' },
        { path: 'README.md', text: 'Обнови описание' },
      ],
    });
    expect(text).toBe(
      [
        'Замечания по диффу, всего 3. По каждому: исправь код или ответь, почему не согласен.',
        'Общее: В целом ок',
        '1. `src/a.ts:12`\n   >   const x = 1;\n   Назови понятнее\n   и вынеси в константу',
        '2. `src/b.ts`, удаленная строка 4\n   Зря удалил',
        '3. `README.md`\n   Обнови описание',
        reviewReplyHint(),
      ].join('\n\n'),
    );
    expect(reviewPrompt({ note: 'Только общее' })).toBe('Замечание по диффу. Исправь код или ответь, почему не согласен.\n\nТолько общее');
  });

  it('sends the whole code of a line range', () => {
    const text = reviewPrompt({
      comments: [
        { path: 'src/a.ts', from: 10, line: 12, side: 'new', code: 'a();\n  b();\r\nc();', text: 'Сожми' },
        { path: 'src/b.ts', from: 3, line: 4, side: 'old', code: 'x\ny', text: 'Зря удалил' },
        { path: 'src/c.ts', from: 9, line: 5, side: 'new', code: 'p\nq', text: 'Старый формат' },
      ],
    });
    expect(text).toBe(
      [
        'Замечания по диффу, всего 3. По каждому: исправь код или ответь, почему не согласен.',
        '1. `src/a.ts:10-12`\n   > a();\n   >   b();\n   > c();\n   Сожми',
        '2. `src/b.ts`, удаленные строки 3–4\n   > x\n   > y\n   Зря удалил',
        '3. `src/c.ts:5`\n   > p q\n   Старый формат',
        reviewReplyHint(),
      ].join('\n\n'),
    );
  });

  it('sends a suggestion as a block with the language of the file', () => {
    const text = reviewPrompt({
      comments: [
        { path: 'src/a.ts', line: 10, side: 'new', code: 'let x = 1;', suggestion: 'const x = 1;\r\n', text: 'Не меняй' },
        { path: 'docs/a.md', line: 3, side: 'new', code: 'old', suggestion: 'a\n```js\nb\n```', text: 'Пример' },
        { path: 'Makefile', line: 3, side: 'new', code: 'old', suggestion: '', text: 'Убери' },
      ],
    });
    expect(text).toBe(
      [
        'Замечания по диффу, всего 3. По каждому: исправь код или ответь, почему не согласен.',
        '1. `src/a.ts:10`\n   > let x = 1;\n   Предлагаю заменить на:\n   ```ts\n   const x = 1;\n   ```\n   Не меняй',
        '2. `docs/a.md:3`\n   > old\n   Предлагаю заменить на:\n   ````md\n   a\n   ```js\n   b\n   ```\n   ````\n   Пример',
        '3. `Makefile:3`\n   > old\n   Предлагаю удалить эти строки.\n   Убери',
        reviewReplyHint(),
      ].join('\n\n'),
    );
  });

  it('sends a suggestion for a line range', () => {
    const text = reviewPrompt({
      comments: [{ path: 'src/a.ts', from: 10, line: 12, side: 'new', code: 'a();\nb();\nc();', suggestion: '\tabc();\n\ndef();', text: 'Сожми' }],
    });
    expect(text).toBe(
      [
        'Замечания по диффу, всего 1. По каждому: исправь код или ответь, почему не согласен.',
        '1. `src/a.ts:10-12`\n   > a();\n   > b();\n   > c();\n   Предлагаю заменить на:\n   ```ts\n   \tabc();\n   \n   def();\n   ```\n   Сожми',
        reviewReplyHint(),
      ].join('\n\n'),
    );
  });

  it('rejects a bad suggestion', () => {
    const bad = (suggestion: unknown, extra: Record<string, unknown> = {}) =>
      expect(() => reviewPrompt({ comments: [{ path: 'a.ts', line: 5, side: 'new', text: 'x', suggestion, ...extra }] })).toThrowError(expect.objectContaining({ status: 400 }));
    bad('x'.repeat(501));
    bad(Array.from({ length: 31 }, () => 'x').join('\n'));
    bad('a\u0000b');
    bad('a\u001bb');
    bad(5);
    bad('x', { side: 'old' });
    bad('x', { line: null });
    expect(() => reviewPrompt({ comments: [{ path: 'a.ts', line: 5, side: 'new', text: 'x', suggestion: 'x'.repeat(500) }] })).not.toThrow();
  });

  it('shortens the code of long ranges when the whole review does not fit', () => {
    const code = Array.from({ length: 30 }, (_, i) => `line ${i} ${'x'.repeat(150)}`).join('\n');
    const comments = Array.from({ length: 4 }, (_, i) => ({ path: `src/f${i}.ts`, from: 1, line: 30, side: 'new', code, text: 'Сожми' }));
    const text = reviewPrompt({ comments });
    expect(text.length).toBeLessThanOrEqual(REVIEW_MAX);
    expect(text).toContain('> … еще 27 строк, смотри файл');
    expect(text).toContain('4. `src/f3.ts:1-30`');
  });

  it('rejects bad input', () => {
    const bad = (body: unknown) => expect(() => reviewPrompt(body)).toThrowError(expect.objectContaining({ status: 400 }));
    bad(null);
    bad({});
    bad({ comments: 'x' });
    bad({ comments: [{ path: 'a', text: '' }] });
    bad({ comments: [{ path: '', text: 'x' }] });
    bad({ comments: [{ path: 'a`b', text: 'x' }] });
    bad({ comments: [{ path: 'a', text: 'x', line: 0 }] });
    bad({ comments: [{ path: 'a', text: 'x', side: 'left' }] });
    bad({ comments: [{ path: 'a', text: 'x', line: 5, from: 0 }] });
    bad({ comments: [{ path: 'a', text: 'x', line: 5, from: 'x' }] });
    bad({ comments: Array.from({ length: REVIEW_MAX_COMMENTS + 1 }, () => ({ path: 'a', text: 'x' })) });
    bad({ comments: Array.from({ length: 10 }, () => ({ path: 'a', text: 'x'.repeat(1900) })) });
  });
});

describe('diff base of a subtask', () => {
  it('compares a subtask on its own branch with the target branch of the board, the root and a subtask on the target with the base', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agc-diff-'));
    const repo = fakeRepo();
    let current = 'feat/1';
    const tried: string[] = [];
    const git: GitRunner = async (args, cwd) => {
      const a = args.join(' ');
      if (a === 'rev-parse --abbrev-ref HEAD') return { code: 0, stdout: `${current}\n` };
      if (a.startsWith('rev-parse --verify --quiet ') && a.endsWith('^{commit}')) {
        tried.push(a.slice('rev-parse --verify --quiet '.length, -'^{commit}'.length));
        return { code: 0, stdout: 'h1\n' };
      }
      if (a.startsWith('merge-base ')) return { code: 0, stdout: 'h1\n' };
      return repo.git(args, cwd);
    };
    const t = setup({ git });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'r1', cwd: root, hook_event_name: 'SessionStart' });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'k1', cwd: root, hook_event_name: 'SessionStart' }, { 'X-Agc-Parent': 'r1', 'X-Agc-Role': 'worker' });
    const status = { title: 'Работы', target_branch: 'feat/x', base: 'main', tasks: [] };
    expect((await t.json('PUT', '/api/tasks/import', { status, claudeSessionId: 'r1', cwd: root })).status).toBe(200);

    expect((await t.json<CardDiff>('GET', '/api/cards/r1/diff')).body.base).toBe('main');
    tried.length = 0;
    expect((await t.json<CardDiff>('GET', '/api/cards/k1/diff')).body.base).toBe('feat/x');
    expect(tried[0]).toBe('feat/x');
    current = 'feat/x';
    expect((await t.json<CardDiff>('GET', '/api/cards/k1/diff')).body.base).toBe('main');
    rmSync(root, { recursive: true, force: true });
  });
});
