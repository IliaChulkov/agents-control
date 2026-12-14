import { describe, expect, it } from 'vitest';
import { PrCache, githubOwner, parsePrList, pickIssuePr } from './pr.js';
import { issueUrl, titleIssue } from '../../shared/issue.js';

describe('parsePrList', () => {
  it('reads the first PR of gh pr list', () => {
    expect(parsePrList('[{"number":12,"url":"https://github.com/o/r/pull/12","state":"MERGED","isDraft":false}]')).toEqual({ number: 12, url: 'https://github.com/o/r/pull/12', state: 'merged', draft: false });
    expect(parsePrList('[{"number":5,"url":"https://github.com/o/r/pull/5","state":"OPEN","isDraft":true}]')).toMatchObject({ state: 'open', draft: true });
  });

  it('returns null for no PR or bad output', () => {
    expect(parsePrList('[]')).toBeNull();
    expect(parsePrList('not json')).toBeNull();
    expect(parsePrList('[{"number":1,"url":"javascript:alert(1)","state":"OPEN"}]')).toBeNull();
  });
});

describe('pickIssuePr', () => {
  const rows = (...r: object[]) => JSON.stringify(r);
  const pr = (number: number, state: string, title: string) => ({ number, state, title, url: `https://github.com/acme/backend/pull/${number}`, isDraft: false });

  it('takes the PR whose title names the issue, an open one first', () => {
    expect(pickIssuePr(rows(pr(1, 'merged', 'ABC-12 first try'), pr(8, 'open', 'ABC-12 Fix the total')), 'ABC-12')?.number).toBe(8);
    expect(pickIssuePr(rows(pr(9, 'merged', 'XY-3 Add a filter')), 'XY-3')).toMatchObject({ number: 9, state: 'merged' });
  });

  it('skips titles where the id is only a prefix of another id', () => {
    expect(pickIssuePr(rows(pr(5, 'open', 'ABC-120 other'), pr(6, 'open', 'XABC-12 other')), 'ABC-12')).toBeNull();
    expect(pickIssuePr('not json', 'WEB-1')).toBeNull();
  });

  it('reads the GitHub owner from git remote -v', () => {
    expect(githubOwner('github\tgit@github.com:acme/core-tools.git (fetch)\n')).toBe('acme');
    expect(githubOwner('origin\thttps://github.com/o/r.git (fetch)')).toBe('o');
    expect(githubOwner('origin\tgit@gitlab.com:o/r.git (fetch)')).toBeNull();
  });
});

describe('PrCache', () => {
  const ref = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open' as const, draft: false };

  it('skips base branches and caches per folder, branch and issue', async () => {
    const calls: string[] = [];
    const cache = new PrCache(async ({ cwd, branch, issue }) => {
      calls.push(`${cwd}:${branch}:${issue}`);
      return ref;
    }, 1000);
    expect(await cache.get('/r', 'master', 'master', null, 0)).toBeNull();
    expect(await cache.get('/r', 'main', null, null, 0)).toBeNull();
    expect(await cache.get('/r', 'release', 'release', null, 0)).toBeNull();
    expect(await cache.get('/r', null, null, null, 0)).toBeNull();
    expect(calls).toEqual([]);
    expect((await cache.get('/r', 'dev/WEB-1', 'master', 'WEB-1', 0))?.number).toBe(7);
    await cache.get('/r', 'dev/WEB-1', 'master', 'WEB-1', 500);
    expect(calls).toEqual(['/r:dev/WEB-1:WEB-1']);
    await cache.get('/r', 'dev/WEB-1', 'master', 'WEB-1', 1500);
    expect(calls).toHaveLength(2);
  });

  it('on a base branch looks the PR up by the issue alone', async () => {
    const calls: string[] = [];
    const cache = new PrCache(async ({ branch, issue }) => {
      calls.push(`${branch}:${issue}`);
      return ref;
    });
    expect((await cache.get('/core', 'master', 'master', 'ABC-12'))?.number).toBe(7);
    expect(calls).toEqual(['null:ABC-12']);
  });

  it('turns a failed lookup into null', async () => {
    const cache = new PrCache(async () => {
      throw new Error('no gh');
    });
    expect(await cache.get('/r', 'feature', 'master')).toBeNull();
  });
});

describe('titleIssue', () => {
  it('finds the issue id in the title', () => {
    expect(titleIssue('ABC-12')).toEqual({ id: 'ABC-12', start: 0, end: 6 });
    expect(titleIssue('Fix tax WEB-12, then deploy')).toEqual({ id: 'WEB-12', start: 8, end: 14 });
    expect(titleIssue('utf-8 encoding')).toBeNull();
    expect(titleIssue('no issue here')).toBeNull();
  });

  it('prefers the known issue of the card, any case', () => {
    expect(titleIssue('see CORE-1 and web-7', 'WEB-7')).toEqual({ id: 'WEB-7', start: 15, end: 20 });
    expect(titleIssue('WEB-70 work', 'WEB-7')).toEqual({ id: 'WEB-70', start: 0, end: 6 });
  });

  it('builds the issue URL', () => {
    expect(issueUrl('https://youtrack.example.com/', 'WEB-1')).toBe('https://youtrack.example.com/issue/WEB-1');
  });
});
