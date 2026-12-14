import { execFile } from 'node:child_process';
import type { PullRequestRef } from '../../shared/types.js';

export interface PrQuery {
  cwd: string;
  /** Branch of the card; null when it is a base branch like master: a PR never comes from there. */
  branch: string | null;
  /** Issue of the card: the PR whose title names it, when the branch has no PR (the work went to another repo). */
  issue: string | null;
}

/** The pull request of the card, or null: no PR, not a GitHub repo, no gh. */
export type PrLookup = (q: PrQuery) => Promise<PullRequestRef | null>;

export const PR_CACHE_MS = 120_000;
const NO_PR_BRANCHES = new Set(['main', 'master', 'develop', 'HEAD']);
const GH_ENV = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' };

function toRef(raw: Record<string, unknown> | undefined): PullRequestRef | null {
  if (!raw || typeof raw.number !== 'number' || typeof raw.url !== 'string' || !/^https:\/\/github\.com\//.test(raw.url)) return null;
  const state = String(raw.state ?? '').toLowerCase();
  return {
    number: raw.number,
    url: raw.url,
    state: state === 'merged' || state === 'closed' ? state : 'open',
    draft: raw.isDraft === true,
  };
}

function parseJsonList(stdout: string): Record<string, unknown>[] {
  try {
    const list = JSON.parse(stdout) as unknown;
    return Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => x != null && typeof x === 'object') : [];
  } catch {
    return [];
  }
}

/** First PR of `gh pr list --head <branch>`. */
export function parsePrList(stdout: string): PullRequestRef | null {
  return toRef(parseJsonList(stdout)[0]);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** PR of `gh search prs`, newest first: the title must name the issue as a whole word, an open PR wins. */
export function pickIssuePr(stdout: string, issue: string): PullRequestRef | null {
  const word = new RegExp(`(?<![A-Za-z0-9-])${escapeRe(issue)}(?![0-9])`, 'i');
  const refs = parseJsonList(stdout)
    .filter((r) => typeof r.title === 'string' && word.test(r.title))
    .map(toRef)
    .filter((r): r is PullRequestRef => r != null);
  return refs.find((r) => r.state === 'open') ?? refs[0] ?? null;
}

/** GitHub owner of the first github.com remote: the issue search stays inside it. */
export function githubOwner(remotes: string): string | null {
  const m = /github\.com[:/]([\w.-]+)\/[\w.-]+/.exec(remotes);
  return m ? m[1] : null;
}

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, env: { ...process.env, ...GH_ENV, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout) =>
      resolve(err ? null : String(stdout)),
    );
  });
}

export function ghPrLookup(timeoutMs = 8_000): PrLookup {
  return async ({ cwd, branch, issue }) => {
    if (branch) {
      const out = await run('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,url,state,isDraft'], cwd, timeoutMs);
      const pr = out ? parsePrList(out) : null;
      if (pr) return pr;
    }
    if (!issue) return null;
    const owner = githubOwner((await run('git', ['remote', '-v'], cwd, timeoutMs)) ?? '');
    if (!owner) return null;
    const out = await run('gh', ['search', 'prs', `${issue} in:title`, '--owner', owner, '--sort', 'updated', '--limit', '10', '--json', 'number,url,state,isDraft,title'], cwd, timeoutMs);
    return out ? pickIssuePr(out, issue) : null;
  };
}

export const noPr: PrLookup = async () => null;

/** Caches the lookup per folder, branch and issue: the card page asks on every open. */
export class PrCache {
  private readonly cache = new Map<string, { at: number; value: Promise<PullRequestRef | null> }>();

  constructor(
    private readonly lookup: PrLookup,
    private readonly ttlMs = PR_CACHE_MS,
  ) {}

  get(cwd: string | null, branch: string | null, base: string | null, issue: string | null = null, now = Date.now()): Promise<PullRequestRef | null> {
    const own = branch && branch !== base && !NO_PR_BRANCHES.has(branch) ? branch : null;
    if (!cwd || (!own && !issue)) return Promise.resolve(null);
    const key = `${cwd}\0${own ?? ''}\0${issue ?? ''}`;
    const hit = this.cache.get(key);
    if (hit && now - hit.at < this.ttlMs) return hit.value;
    const value = this.lookup({ cwd, branch: own, issue }).catch(() => null);
    this.cache.set(key, { at: now, value });
    return value;
  }
}
