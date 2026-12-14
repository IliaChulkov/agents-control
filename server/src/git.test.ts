import { describe, expect, it } from 'vitest';
import { behindBase, defaultBase, type GitRunner } from './git.js';

function fake(answers: Record<string, string>): GitRunner {
  return async (args) => {
    const key = args.join(' ');
    return key in answers ? { code: 0, stdout: answers[key] } : { code: 1, stdout: '' };
  };
}

describe('behind the remote base', () => {
  it('counts commits on origin/HEAD that HEAD does not have', async () => {
    const run = fake({
      'symbolic-ref --short --quiet refs/remotes/origin/HEAD': 'origin/develop\n',
      'rev-parse --verify --quiet origin/develop^{commit}': 'abc\n',
      'rev-list --count HEAD..origin/develop': '7\n',
    });
    expect(await behindBase(run, '/r')).toEqual({ base: 'origin/develop', count: 7 });
  });

  it('falls back to origin/main, then origin/master', async () => {
    expect(await behindBase(fake({ 'rev-parse --verify --quiet origin/master^{commit}': 'a', 'rev-list --count HEAD..origin/master': '0' }), '/r')).toEqual({
      base: 'origin/master',
      count: 0,
    });
    expect(await behindBase(fake({ 'rev-parse --verify --quiet origin/main^{commit}': 'a', 'rev-list --count HEAD..origin/main': '3' }), '/r')).toEqual({ base: 'origin/main', count: 3 });
  });

  it('is null without a remote base', async () => {
    expect(await behindBase(fake({}), '/r')).toBeNull();
  });
});

describe('default base branch', () => {
  it('takes the default branch of origin, then main, then master', async () => {
    const origin = fake({
      'symbolic-ref --short --quiet refs/remotes/origin/HEAD': 'origin/trunk\n',
      'rev-parse --verify --quiet origin/trunk^{commit}': 'a',
      'rev-parse --verify --quiet main^{commit}': 'b',
    });
    expect(await defaultBase(origin, '/r')).toBe('origin/trunk');
    expect(await defaultBase(fake({ 'rev-parse --verify --quiet main^{commit}': 'a', 'rev-parse --verify --quiet master^{commit}': 'b' }), '/r')).toBe('main');
    expect(await defaultBase(fake({ 'rev-parse --verify --quiet master^{commit}': 'b' }), '/r')).toBe('master');
  });

  it('skips an origin/HEAD that points nowhere and is null without any of them', async () => {
    const stale = fake({ 'symbolic-ref --short --quiet refs/remotes/origin/HEAD': 'origin/gone\n', 'rev-parse --verify --quiet master^{commit}': 'b' });
    expect(await defaultBase(stale, '/r')).toBe('master');
    expect(await defaultBase(fake({}), '/r')).toBeNull();
  });
});
