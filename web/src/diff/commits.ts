import type { DiffCommit } from '../../../shared/types.ts';
import { plural } from '../format.ts';

export interface CommitRange {
  from: string;
  to: string;
}

const SHA = /^[0-9a-f]{7,40}$/i;

export function readRange(params: URLSearchParams): CommitRange | null {
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? from;
  return SHA.test(from) && SHA.test(to) ? { from, to } : null;
}

const indexOf = (commits: DiffCommit[], sha: string) => commits.findIndex((c) => c.sha.startsWith(sha.toLowerCase()));

export function pickRange(commits: DiffCommit[], anchor: string | null, sha: string, extend: boolean): CommitRange {
  const a = extend && anchor ? indexOf(commits, anchor) : -1;
  const b = indexOf(commits, sha);
  if (a < 0 || b < 0) return { from: sha, to: sha };
  return { from: commits[Math.max(a, b)].sha, to: commits[Math.min(a, b)].sha };
}

export function selectedIn(commits: DiffCommit[], range: CommitRange | null): Set<string> {
  const picked = new Set<string>();
  if (!range) return picked;
  const a = indexOf(commits, range.from);
  const b = indexOf(commits, range.to);
  if (a < 0 || b < 0) return picked;
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) picked.add(commits[i].sha);
  return picked;
}

export function rangeLabel(commits: DiffCommit[], range: CommitRange): string {
  const a = indexOf(commits, range.from);
  const b = indexOf(commits, range.to);
  const short = (sha: string) => sha.slice(0, 7);
  if (a >= 0 && a === b) return `${commits[a].short} ${commits[a].title}`;
  if (a < 0 || b < 0) return range.from === range.to ? short(range.from) : `${short(range.from)}..${short(range.to)}`;
  const n = Math.abs(a - b) + 1;
  return `${n} ${plural(n, 'коммит', 'коммита', 'коммитов')}: ${commits[Math.max(a, b)].short}..${commits[Math.min(a, b)].short}`;
}
