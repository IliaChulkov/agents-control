import { randomBytes } from 'node:crypto';
import { copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CardDiff, DiffCommit, DiffCommits, DiffFile, DiffHunk, DiffScope, ReviewComment } from '../../shared/types.js';
import { badRequest, conflict } from './errors.js';
import type { GitRunner } from './git.js';
import { t } from '../../shared/i18n.js';

export const DIFF_MAX_FILES = 300;
export const DIFF_MAX_FILE_LINES = 1500;
export const DIFF_MAX_LINES = 15000;
export const UNTRACKED_MAX = 40;
export const COMMITS_MAX = 100;
export const REVIEW_MAX_COMMENTS = 50;
export const REVIEW_MAX_TEXT = 2000;
export const REVIEW_MAX = 12000;
/** Last line of a review message: how the agent answers a comment. In the current language. */
export const reviewReplyHint = (): string => t('Ответить на замечание, например на спорное: `agc review reply <номер> "<текст>"`. Ответ появится в диффе у строки.');
const CODE_MAX = 200;
const SUGGESTION_LINE_MAX = 500;
const RANGE_CODE_LINES = 30;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const FENCE_LANG: Record<string, string> = { mjs: 'js', cjs: 'js', jsx: 'jsx', yml: 'yaml', kt: 'kotlin', kts: 'kotlin', rs: 'rust', rb: 'ruby', md: 'md', htm: 'html', zsh: 'sh', bash: 'sh' };

export function fenceLang(path: string): string {
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(path)?.[1]?.toLowerCase() ?? '';
  return FENCE_LANG[ext] ?? ext;
}

export function fenceOf(code: string): string {
  const run = Math.max(0, ...(code.match(/`+/g) ?? []).map((m) => m.length));
  return '`'.repeat(Math.max(3, run + 1));
}
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;
const DIFF_ARGS = ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

function headerPaths(rest: string): { from: string; to: string } | null {
  const n = (rest.length - 5) / 2;
  if (Number.isInteger(n) && n > 0) {
    const from = rest.slice(2, 2 + n);
    if (rest === `a/${from} b/${from}`) return { from, to: from };
  }
  const m = /^a\/(.+?) b\/(.+)$/.exec(rest);
  return m ? { from: m[1], to: m[2] } : null;
}

function unprefix(path: string): string | null {
  const p = path.replace(/\t.*$/, '');
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

export function parseDiff(raw: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let lines = 0;
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const paths = headerPaths(line.slice('diff --git '.length));
      file = { path: paths?.to ?? '', oldPath: null, status: 'modified', binary: false, untracked: false, additions: 0, deletions: 0, hunks: [], truncated: false };
      if (paths && paths.from !== paths.to) file.oldPath = paths.from;
      files.push(file);
      hunk = null;
      lines = 0;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (line.startsWith('new file mode')) file.status = 'added';
      else if (line.startsWith('deleted file mode')) file.status = 'deleted';
      else if (line.startsWith('rename from ')) {
        file.status = 'renamed';
        file.oldPath = line.slice('rename from '.length);
      } else if (line.startsWith('rename to ')) file.path = line.slice('rename to '.length);
      else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) file.binary = true;
      else if (line.startsWith('--- ')) {
        const from = unprefix(line.slice(4));
        if (from == null) file.status = 'added';
        else if (file.status !== 'renamed' && !file.path) file.path = from;
      } else if (line.startsWith('+++ ')) {
        const to = unprefix(line.slice(4));
        if (to == null) file.status = 'deleted';
        else if (file.status !== 'renamed') file.path = to;
      }
    }
    const h = HUNK.exec(line);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      hunk = { header: line, lines: [] };
      if (lines < DIFF_MAX_FILE_LINES) file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const mark = line[0];
    if (mark !== ' ' && mark !== '+' && mark !== '-') continue;
    const text = line.slice(1);
    const keep = lines < DIFF_MAX_FILE_LINES;
    if (!keep) file.truncated = true;
    lines++;
    if (mark === '+') {
      file.additions++;
      if (keep) hunk.lines.push({ type: 'add', old: null, new: newNo, text });
      newNo++;
    } else if (mark === '-') {
      file.deletions++;
      if (keep) hunk.lines.push({ type: 'del', old: oldNo, new: null, text });
      oldNo++;
    } else {
      if (keep) hunk.lines.push({ type: 'ctx', old: oldNo, new: newNo, text });
      oldNo++;
      newNo++;
    }
  }
  return files.filter((f) => f.path);
}

async function out(run: GitRunner, cwd: string, ...args: string[]): Promise<string | null> {
  const r = await run(args, cwd);
  return r.code === 0 ? r.stdout.trim() : null;
}

async function baseRef(run: GitRunner, cwd: string, wanted: string | null): Promise<string | null> {
  const origin = await out(run, cwd, 'symbolic-ref', '--short', '--quiet', 'refs/remotes/origin/HEAD');
  for (const ref of [wanted, origin, 'main', 'master']) {
    if (ref && (await out(run, cwd, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) != null) return ref;
  }
  return null;
}

export interface DiffTarget {
  paths?: string[];
  folder: string;
  cwd: string;
  branch: string | null;
  head: string | null;
  base: string | null;
  scopes: DiffScope[];
  scope: DiffScope;
  against: string;
  newRev: string | null;
  range: { from: string; to: string } | null;
}

export function parseCommits(raw: string): DiffCommit[] {
  const commits: DiffCommit[] = [];
  for (const chunk of raw.split('\x1e')) {
    if (!chunk.trim()) continue;
    const [head, ...rest] = chunk.split('\n');
    const [sha, short, author, time, ...title] = head.split('\x1f');
    if (!sha || !short) continue;
    let additions = 0;
    let deletions = 0;
    for (const line of rest) {
      const m = /^(\d+|-)\t(\d+|-)\t/.exec(line);
      if (!m) continue;
      if (m[1] !== '-') additions += Number(m[1]);
      if (m[2] !== '-') deletions += Number(m[2]);
    }
    commits.push({ sha, short, title: title.join('\x1f'), author, time: Number(time) * 1000 || 0, additions, deletions });
  }
  return commits;
}

export async function branchCommits(run: GitRunner, cwd: string, mergeBase: string): Promise<{ commits: DiffCommit[]; truncated: boolean }> {
  const r = await run(['-c', 'core.quotepath=false', 'log', '--first-parent', '--no-color', '-M', '--numstat', `--max-count=${COMMITS_MAX + 1}`, '--format=%x1e%H%x1f%h%x1f%an%x1f%ct%x1f%s', `${mergeBase}..HEAD`, '--'], cwd);
  if (r.code !== 0) throw conflict('git log failed: the history is too big or git did not answer in time');
  const all = parseCommits(r.stdout);
  return { commits: all.slice(0, COMMITS_MAX), truncated: all.length > COMMITS_MAX };
}

const SHA = /^[0-9a-f]{7,40}$/i;

function pickCommit(commits: DiffCommit[], raw: string | null | undefined, name: string): number {
  const wanted = (raw ?? '').trim();
  if (!SHA.test(wanted)) throw badRequest(`${name} must be a commit sha of this branch`);
  const lower = wanted.toLowerCase();
  const hits = commits.map((c, i) => (c.sha.startsWith(lower) ? i : -1)).filter((i) => i >= 0);
  if (hits.length !== 1) throw badRequest(`${name} is not a commit of this branch`);
  return hits[0];
}

export interface DiffOpts {
  paths?: string[];
  scope?: string | null;
  base?: string | null;
  from?: string | null;
  to?: string | null;
  since?: string | null;
}

const OBJECT_ID = /^[0-9a-f]{40,64}$/;

function literalPaths(paths: string[]) {
  if (!paths.length) throw badRequest('no project files selected');
  return paths.map((path) => `:(top,literal)${path}`);
}

export async function hasChanges(run: GitRunner, cwd: string, paths: string[]): Promise<boolean> {
  const specs = literalPaths(paths);
  const allowed = new Set(paths);
  const results = await Promise.all([
    run(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...specs], cwd),
    run(['ls-files', '--others', '--exclude-standard', '-z', '--', ...specs], cwd),
  ]);
  return results.some((r) => r.code === 0 && r.stdout.split('\0').some((path) => allowed.has(path)));
}

export async function snapshotTree(run: GitRunner, top: string, paths?: string[]): Promise<string | null> {
  const gitIndex = await out(run, top, 'rev-parse', '--git-path', 'index');
  const tmp = join(tmpdir(), `agc-index-${process.pid}-${randomBytes(6).toString('hex')}`);
  const env = { GIT_INDEX_FILE: tmp };
  const clean = () => Promise.all([rm(tmp, { force: true }), rm(`${tmp}.lock`, { force: true })]);
  try {
    for (const copy of paths ? [false] : [true, false]) {
      await clean();
      if (copy) {
        if (!gitIndex || !(await copyFile(resolve(top, gitIndex), tmp).then(() => true, () => false))) continue;
      } else if ((await out(run, top, 'rev-parse', '--verify', '--quiet', 'HEAD')) != null && (await run(['read-tree', 'HEAD'], top, env)).code !== 0) return null;
      if (paths) {
        const names = await run(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...literalPaths(paths)], top, env);
        if (names.code !== 0) return null;
        const present = new Set(names.stdout.split('\0'));
        const selected = paths.filter((p) => present.has(p));
        if (selected.length && (await run(['--literal-pathspecs', 'add', '-A', '--', ...selected], top, env)).code !== 0) return null;
      } else if ((await run(['add', '-A'], top, env)).code !== 0) continue;
      const tree = await run(['write-tree'], top, env);
      const sha = tree.stdout.trim();
      if (tree.code === 0 && OBJECT_ID.test(sha)) return sha;
    }
    return null;
  } finally {
    await clean();
  }
}

async function mergeBaseOf(run: GitRunner, folder: string, base: string | null): Promise<{ cwd: string; head: string | null; branch: string | null; base: string | null; mergeBase: string | null }> {
  if ((await out(run, folder, 'rev-parse', '--is-inside-work-tree')) !== 'true') throw conflict('session folder is not a git repository');
  const cwd = (await out(run, folder, 'rev-parse', '--show-toplevel')) || folder;
  const [branch, head] = await Promise.all([out(run, cwd, 'branch', '--show-current'), out(run, cwd, 'rev-parse', '--verify', '--quiet', 'HEAD')]);
  const ref = head ? await baseRef(run, cwd, base) : null;
  const mergeBase = ref ? await out(run, cwd, 'merge-base', ref, 'HEAD') : null;
  return { cwd, head, branch: branch || null, base: ref, mergeBase: mergeBase && mergeBase !== head ? mergeBase : null };
}

export async function diffCommits(run: GitRunner, folder: string, opts: { base?: string | null } = {}): Promise<DiffCommits> {
  const { cwd, base, mergeBase } = await mergeBaseOf(run, folder, opts.base ?? null);
  if (!mergeBase) return { base, commits: [], truncated: false };
  return { base, ...(await branchCommits(run, cwd, mergeBase)) };
}

export async function locate(run: GitRunner, folder: string, opts: DiffOpts): Promise<DiffTarget> {
  if (opts.scope != null && opts.scope !== 'work' && opts.scope !== 'branch' && opts.scope !== 'commits') throw badRequest('scope must be work, branch or commits');
  if (opts.scope !== 'commits' && (opts.from != null || opts.to != null)) throw badRequest('from and to need scope=commits');
  const { cwd, branch, head, base, mergeBase } = await mergeBaseOf(run, folder, opts.base ?? null);
  const scopes: DiffScope[] = mergeBase ? ['branch', 'work'] : ['work'];
  if (opts.scope === 'commits') {
    if (!mergeBase) throw badRequest('this branch has no commits of its own');
    const { commits } = await branchCommits(run, cwd, mergeBase);
    const a = pickCommit(commits, opts.from, 'from');
    const b = pickCommit(commits, opts.to ?? opts.from, 'to');
    const oldest = commits[Math.max(a, b)].sha;
    const newest = commits[Math.min(a, b)].sha;
    const parent = await out(run, cwd, 'rev-parse', '--verify', '--quiet', `${oldest}^{commit}^`);
    return { folder, cwd, branch, head, base, scopes, scope: 'commits', against: parent ?? EMPTY_TREE, newRev: newest, range: { from: oldest, to: newest } };
  }
  const scope: DiffScope = opts.scope === 'work' || opts.scope === 'branch' ? (scopes.includes(opts.scope) ? opts.scope : 'work') : scopes[0];
  const against = scope === 'branch' ? (mergeBase as string) : (head ?? EMPTY_TREE);
  return { folder, cwd, branch, head, base, scopes, scope, against, newRev: null, range: null };
}

export async function cardDiff(run: GitRunner, folder: string, opts: DiffOpts = {}): Promise<CardDiff> {
  const target = await locate(run, folder, opts.since ? { ...opts, scope: 'work' } : opts);
  const { cwd, branch, base, scopes, range } = target;
  let { scope, against, newRev } = target;
  if (opts.since) {
    const tree = await snapshotTree(run, cwd, opts.paths);
    if (!tree) throw conflict('git could not take a snapshot of the working folder');
    scope = 'work';
    against = opts.since;
    newRev = tree;
  }

  const paths = opts.paths ? literalPaths(opts.paths) : [];
  const tracked = await run([...DIFF_ARGS, against, ...(newRev ? [newRev] : []), '--', ...paths], cwd);
  if (tracked.code !== 0) throw conflict('git diff failed: the diff is too big or git did not answer in time');
  const allowed = opts.paths && new Set(opts.paths);
  const files = parseDiff(tracked.stdout).filter((file) => !allowed || (allowed.has(file.path) && (!file.oldPath || allowed.has(file.oldPath))));

  const others = newRev ? [] : (await run(['-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard', '-z', ...(paths.length ? ['--', ...paths] : [])], cwd)).stdout.split('\0').filter((file) => file && (!allowed || allowed.has(file)));
  let truncated = others.length > UNTRACKED_MAX;
  for (const path of others.slice(0, UNTRACKED_MAX)) {
    const r = await run([...DIFF_ARGS, '--no-index', '--', '/dev/null', path], cwd);
    const parsed = r.code === 0 || r.code === 1 ? parseDiff(r.stdout)[0] : undefined;
    files.push({ ...(parsed ?? { oldPath: null, binary: false, additions: 0, deletions: 0, hunks: [], truncated: true }), path, status: 'added', untracked: true });
  }

  let lines = 0;
  const kept: DiffFile[] = [];
  for (const f of files) {
    if (kept.length >= DIFF_MAX_FILES) {
      truncated = true;
      break;
    }
    const size = f.hunks.reduce((n, h) => n + h.lines.length, 0);
    if (lines + size > DIFF_MAX_LINES) {
      truncated = true;
      kept.push({ ...f, hunks: [], truncated: true });
      continue;
    }
    lines += size;
    kept.push(f);
  }
  return {
    scope,
    scopes,
    ...(range ? { range } : {}),
    cwd: folder,
    branch,
    base: opts.since ? null : scope === 'branch' ? base : scope === 'commits' ? null : 'HEAD',
    files: kept,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    truncated: truncated || kept.some((f) => f.truncated),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function parseReview(body: unknown): { comments: ReviewComment[]; note: string } {
  if (!isObject(body)) throw badRequest('body must be an object');
  if (body.note != null && typeof body.note !== 'string') throw badRequest('note must be a string');
  const note = (body.note ?? '').trim();
  if (note.length > REVIEW_MAX_TEXT) throw badRequest(`note is longer than ${REVIEW_MAX_TEXT}`);
  const list = body.comments ?? [];
  if (!Array.isArray(list)) throw badRequest('comments must be a list');
  if (list.length > REVIEW_MAX_COMMENTS) throw badRequest(`more than ${REVIEW_MAX_COMMENTS} comments`);
  const comments = list.map((c, i): ReviewComment => {
    if (!isObject(c)) throw badRequest(`comment ${i + 1} must be an object`);
    const path = typeof c.path === 'string' ? c.path.trim() : '';
    if (!path || path.length > 500 || /[\n\r`]/.test(path)) throw badRequest(`comment ${i + 1}: bad path`);
    const text = typeof c.text === 'string' ? c.text.replace(/\r\n?/g, '\n').trim() : '';
    if (!text) throw badRequest(`comment ${i + 1}: text is required`);
    if (text.length > REVIEW_MAX_TEXT) throw badRequest(`comment ${i + 1}: text is longer than ${REVIEW_MAX_TEXT}`);
    if (c.line != null && (typeof c.line !== 'number' || !Number.isInteger(c.line) || c.line < 1)) throw badRequest(`comment ${i + 1}: line must be a positive integer`);
    if (c.side != null && c.side !== 'old' && c.side !== 'new') throw badRequest(`comment ${i + 1}: side must be old or new`);
    if (c.code != null && typeof c.code !== 'string') throw badRequest(`comment ${i + 1}: code must be a string`);
    if (c.from != null && (typeof c.from !== 'number' || !Number.isInteger(c.from) || c.from < 1)) throw badRequest(`comment ${i + 1}: from must be a positive integer`);
    const line = (c.line as number | null | undefined) ?? null;
    const from = typeof c.from === 'number' && line != null && c.from < line ? c.from : undefined;
    const code =
      typeof c.code !== 'string'
        ? ''
        : from == null
          ? c.code.replace(/[\n\r]+/g, ' ').trimEnd().slice(0, CODE_MAX)
          : c.code
              .replace(/\r\n?/g, '\n')
              .split('\n')
              .slice(0, RANGE_CODE_LINES)
              .map((l) => l.trimEnd().slice(0, CODE_MAX))
              .join('\n')
              .trimEnd();
    const side = c.side === 'old' ? 'old' : 'new';
    let suggestion: string | undefined;
    if (c.suggestion != null) {
      if (typeof c.suggestion !== 'string') throw badRequest(`comment ${i + 1}: suggestion must be a string`);
      if (side === 'old' || line == null) throw badRequest(`comment ${i + 1}: suggestion is only for lines of the new side`);
      suggestion = c.suggestion.replace(/\r\n?/g, '\n').trimEnd();
      if (CONTROL_CHARS.test(suggestion)) throw badRequest(`comment ${i + 1}: suggestion has control characters`);
      const rows = suggestion.split('\n');
      if (rows.length > RANGE_CODE_LINES) throw badRequest(`comment ${i + 1}: suggestion is longer than ${RANGE_CODE_LINES} lines`);
      if (rows.some((l) => l.length > SUGGESTION_LINE_MAX)) throw badRequest(`comment ${i + 1}: suggestion has a line longer than ${SUGGESTION_LINE_MAX}`);
    }
    return { path, line, ...(from != null ? { from } : {}), side, text, ...(code.trim() ? { code } : {}), ...(suggestion != null ? { suggestion } : {}) };
  });
  if (!comments.length && !note) throw badRequest('comments or note are required');
  return { comments, note };
}

const SHORT_CODE_LINES = 3;

export function reviewPrompt(body: unknown): string {
  const { comments, note } = parseReview(body);
  const full = buildReview(comments, note, null);
  if (full.length <= REVIEW_MAX) return full;
  const short = buildReview(comments, note, SHORT_CODE_LINES);
  if (short.length > REVIEW_MAX) throw badRequest(`review is longer than ${REVIEW_MAX} characters, send it in parts`);
  return short;
}

function buildReview(comments: ReviewComment[], note: string, codeLines: number | null): string {
  const parts: string[] = [];
  if (comments.length) parts.push(t('Замечания по диффу, всего {n}. По каждому: исправь код или ответь, почему не согласен.', { n: comments.length }));
  else parts.push(t('Замечание по диффу. Исправь код или ответь, почему не согласен.'));
  if (note) parts.push(comments.length ? t('Общее: {note}', { note }) : note);
  comments.forEach((c, i) => {
    const range = c.from != null && c.line != null;
    const where =
      c.line == null
        ? `\`${c.path}\``
        : c.side === 'old'
          ? `\`${c.path}\`, ${range ? t('удаленные строки {from}–{to}', { from: c.from as number, to: c.line }) : t('удаленная строка {line}', { line: c.line })}`
          : `\`${c.path}:${range ? `${c.from}-${c.line}` : c.line}\``;
    const rows = [`${i + 1}. ${where}`];
    if (c.code) {
      const code = c.code.split('\n');
      const cut = codeLines != null && code.length > codeLines;
      rows.push(...(cut ? code.slice(0, codeLines) : code).map((l) => `   > ${l}`));
      if (cut) rows.push(t('   > … еще {n} строк, смотри файл', { n: code.length - (codeLines as number) }));
    }
    if (c.suggestion != null) {
      if (c.suggestion) {
        const fence = fenceOf(c.suggestion);
        rows.push(t('   Предлагаю заменить на:'), `   ${fence}${fenceLang(c.path)}`, ...c.suggestion.split('\n').map((l) => `   ${l}`), `   ${fence}`);
      } else rows.push(t('   Предлагаю удалить эти строки.'));
    }
    rows.push(...c.text.split('\n').map((l) => `   ${l}`));
    parts.push(rows.join('\n'));
  });
  if (comments.length) parts.push(reviewReplyHint());
  return parts.join('\n\n');
}
