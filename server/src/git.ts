import { execFile } from 'node:child_process';
import type { BoardGit, BranchInfo } from '../../shared/types.js';
import { t } from '../../shared/i18n.js';

export interface RunResult {
  code: number;
  stdout: string;
}

export type GitRunner = (args: string[], cwd: string, env?: Record<string, string>) => Promise<RunResult>;

export function execGit(timeoutMs = 10_000): GitRunner {
  return (args, cwd, env) =>
    new Promise((resolve) => {
      execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env } }, (err, stdout) => {
        if (err) {
          const code = typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1;
          resolve({ code: code === 0 ? -1 : code, stdout: String(stdout ?? '') });
          return;
        }
        resolve({ code: 0, stdout: String(stdout) });
      });
    });
}

export interface BlobResult {
  code: number;
  data: Buffer;
}

export type BlobReader = (args: string[], cwd: string, maxBytes: number) => Promise<BlobResult>;

export function execGitBlob(timeoutMs = 10_000): BlobReader {
  return (args, cwd, maxBytes) =>
    new Promise((resolve) => {
      execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: maxBytes, encoding: 'buffer', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (err, stdout) => {
        resolve({ code: err ? -1 : 0, data: err ? Buffer.alloc(0) : stdout });
      });
    });
}

async function out(run: GitRunner, cwd: string, ...args: string[]): Promise<string | null> {
  const r = await run(args, cwd);
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function resolveProjectPath(run: GitRunner, cwd: string): Promise<string> {
  const common = await out(run, cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (common && common.endsWith('/.git')) return common.slice(0, -'/.git'.length) || '/';
  const top = await out(run, cwd, 'rev-parse', '--show-toplevel');
  if (top) return top;
  return cwd;
}

export function parseWorktrees(porcelain: string): BoardGit['worktrees'] {
  const result: BoardGit['worktrees'] = [];
  let cur: { path?: string; branch?: string | null; head?: string | null } = {};
  for (const line of [...porcelain.split('\n'), '']) {
    if (!line) {
      if (cur.path) result.push({ path: cur.path, branch: cur.branch ?? null, head: cur.head ?? null });
      cur = {};
    } else if (line.startsWith('worktree ')) {
      cur.path = line.slice(9);
    } else if (line.startsWith('branch ')) {
      cur.branch = line.slice(7).replace('refs/heads/', '');
    } else if (line.startsWith('HEAD ')) {
      const sha = line.slice(5);
      cur.head = /^0+$/.test(sha) ? null : sha.slice(0, 7);
    }
  }
  return result;
}

const LOG_FORMAT = '--format=%h\t%H\t%ct\t%s';

export function commitUrl(remote: string | null, sha: string): string | undefined {
  const m = remote ? /^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim()) : null;
  return m ? `https://github.com/${m[1]}/${m[2]}/commit/${sha}` : undefined;
}

function parseLog(raw: string | null, remote: string | null): BoardGit['log'] {
  return (raw ?? '')
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((p) => p.length >= 4)
    .map(([hash, full, time, ...subject]) => {
      const url = commitUrl(remote, full);
      return { hash, subject: subject.join('\t'), at: Number(time) * 1000, ...(url ? { url } : {}) };
    });
}

export interface SessionScope {
  cwd: string;
  since: number;
  childRepos?: string[];
  inferTarget?: boolean;
}

/** Base branch when a folder has none to find: not a repository, or no origin/HEAD, main or master. */
export const FALLBACK_BASE = 'main';

/**
 * Base branch of a repo when nobody named one: the default branch of origin (origin/HEAD, e.g. `origin/main`),
 * else `main`, else `master`. The diff of a card picks its base in the same order. Null when none of them exists.
 */
export async function defaultBase(run: GitRunner, cwd: string): Promise<string | null> {
  const origin = await out(run, cwd, 'symbolic-ref', '--short', '--quiet', 'refs/remotes/origin/HEAD');
  for (const ref of [origin, 'main', 'master']) {
    if (ref && (await out(run, cwd, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) != null) return ref;
  }
  return null;
}

export async function behindBase(run: GitRunner, cwd: string): Promise<BoardGit['behind']> {
  const origin = await out(run, cwd, 'symbolic-ref', '--short', '--quiet', 'refs/remotes/origin/HEAD');
  for (const ref of [origin, 'origin/main', 'origin/master']) {
    if (!ref || (await out(run, cwd, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) == null) continue;
    const count = await out(run, cwd, 'rev-list', '--count', `HEAD..${ref}`);
    return count != null && /^\d+$/.test(count) ? { base: ref, count: Number(count) } : null;
  }
  return null;
}

async function branchInfo(run: GitRunner, repo: string, branches: string[], target: string | null, base: string, session: SessionScope | null): Promise<Map<string, BranchInfo>> {
  const result = new Map<string, BranchInfo>();
  if (!branches.length) return result;
  const primary = target ? [target] : [...new Set([base, base.replace(/^origin\//, '')])];
  const targets = new Set(primary);
  if (!target && session?.inferTarget) for (const name of ['dev', 'origin/dev', 'develop', 'origin/develop']) targets.add(name);
  const refs = new Map<string, { sha: string; short: string }>();
  const patterns = [...new Set([...branches, ...targets])].flatMap((name) =>
    name.startsWith('origin/') ? [`refs/remotes/${name}`] : [`refs/heads/${name}`, `refs/remotes/origin/${name}`],
  );
  const raw = await out(run, repo, 'for-each-ref', '--format=%(refname) %(objectname) %(objectname:short)', ...patterns);
  for (const line of (raw ?? '').split('\n')) {
    const [ref, sha, short] = line.split(' ');
    if (sha) refs.set(ref.replace(/^refs\/(heads|remotes)\//, ''), { sha, short });
  }
  const present = branches.filter((b) => refs.has(b) || refs.has(`origin/${b}`));
  if (!present.length) return result;
  const histories = await Promise.all([...targets].filter((name) => refs.has(name)).map(async (name) => {
    const sha = refs.get(name)!.sha;
    const range = session && session.since > 0 ? `--since=@${Math.floor(session.since / 1000)}` : '-150';
    const history = await out(run, repo, 'log', '--first-parent', range, '--format=%ct %P', sha);
    const merges = new Map<string, number>();
    for (const line of (history ?? '').split('\n')) {
      const [time, , ...parents] = line.split(' ');
      for (const parent of parents) if (!merges.has(parent)) merges.set(parent, Number(time) * 1000);
    }
    return { name, sha, merges };
  }));
  await Promise.all(present.map(async (b) => {
    const { sha, short: head } = refs.get(b) ?? refs.get(`origin/${b}`)!;
    const info: BranchInfo = { exists: true, head };
    result.set(b, info);
    if (primary.includes(b)) return;
    for (const { name, merges } of histories) {
      const mergedAt = merges.get(sha);
      if (mergedAt && name !== b) {
        Object.assign(info, { merged: true, mergedInto: name, mergedAt });
        return;
      }
    }
    for (const { name, sha: dest } of histories) {
      if (!primary.includes(name)) continue;
      const { code } = await run(['merge-base', '--is-ancestor', sha, dest], repo);
      if (code === 0) {
        info.merged = true;
        info.mergedInto = name;
        return;
      }
      if (code === 1) info.merged = false;
    }
  }));
  return result;
}

export async function computeBoardGit(run: GitRunner, repo: string, target: string | null, base: string, branches: string[], session: SessionScope | null = null): Promise<BoardGit | null> {
  if ((await out(run, repo, 'rev-parse', '--git-dir')) == null) return null;
  const git = (...args: string[]) => out(run, repo, ...args);
  const remote = await git('remote', 'get-url', 'origin');

  const targetHead = target ? await git('rev-parse', '--short', target) : null;
  let targetCount: number | null = null;
  let pushState: string | null = null;
  let log: BoardGit['log'] = [];
  let logScope: BoardGit['logScope'] = null;
  let logBranch: string | null = null;
  if (target && targetHead) {
    logScope = 'target';
    logBranch = target;
    const [count, upstream, rawLog] = await Promise.all([
      git('rev-list', '--count', `${base}..${target}`),
      git('rev-parse', '--abbrev-ref', `${target}@{u}`),
      git('log', '--first-parent', LOG_FORMAT, '-30', `${base}..${target}`),
    ]);
    targetCount = count != null && /^\d+$/.test(count) ? Number(count) : null;
    if (upstream) {
      const ahead = await git('rev-list', '--count', `${upstream}..${target}`);
      pushState = t('запушена ({upstream}), не запушено коммитов: {ahead}', { upstream, ahead: ahead ?? '?' });
    } else {
      pushState = t('не запушена');
    }
    log = parseLog(rawLog, remote);
  } else if (session && Number.isFinite(session.since) && session.since > 0) {
    const cwd = session.cwd || repo;
    const [branch, rawLog] = await Promise.all([
      out(run, cwd, 'branch', '--show-current'),
      out(run, cwd, 'log', '--first-parent', `--since=@${Math.floor(session.since / 1000)}`, LOG_FORMAT, '-30', 'HEAD'),
    ]);
    if (rawLog != null) {
      logScope = 'session';
      logBranch = branch || null;
      log = parseLog(rawLog, remote);
    }
  }

  const unique = [...new Set(branches.filter((b) => b))];
  const infos = await branchInfo(run, repo, unique, target, base, session);
  const missing = unique.filter((b) => !infos.has(b));
  if (missing.length) {
    const others = await Promise.all((session?.childRepos ?? []).map(async (path) => {
      const childBase = (await defaultBase(run, path)) ?? FALLBACK_BASE;
      const found = await branchInfo(run, path, missing, target, childBase, session);
      return { path, found };
    }));
    for (const b of missing) {
      const matches = others.filter(({ found }) => found.has(b));
      if (matches.length === 1) infos.set(b, { ...matches[0].found.get(b)!, repo: matches[0].path });
      else if (!matches.length) infos.set(b, { exists: false });
    }
  }

  const [current, worktreesRaw, behind] = await Promise.all([
    git('branch', '--show-current'),
    git('worktree', 'list', '--porcelain'),
    session ? behindBase(run, session.cwd || repo) : Promise.resolve(null),
  ]);

  return {
    repo,
    currentBranch: current || null,
    targetHead,
    targetCount,
    pushState,
    log,
    logScope,
    logBranch,
    branches: Object.fromEntries(infos),
    worktrees: parseWorktrees(worktreesRaw ?? ''),
    behind,
  };
}
