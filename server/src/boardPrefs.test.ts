import { afterEach, describe, expect, it, vi } from 'vitest';
import { boardMode, boardRepos, setBoardMode, setBoardRepos, toggleBoardAll } from '../../web/src/boardPrefs.ts';

function browser(mobile: boolean) {
  const items = new Map<string, string>();
  vi.stubGlobal('window', { matchMedia: () => ({ matches: mobile }) });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: items.set.bind(items),
    removeItem: items.delete.bind(items),
  });
  return items;
}

describe('board filters', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts on open sessions on phones and recent sessions on desktop', () => {
    browser(true);
    expect(boardMode(new URLSearchParams())).toBe('open');
    browser(false);
    expect(boardMode(new URLSearchParams())).toBe('recent');
  });

  it('remembers the selected mode on navigation, including an explicit mobile opt-out', () => {
    const items = browser(true);
    items.set('agc.board.all', '1');
    const params = new URLSearchParams('q=foo');
    expect(boardMode(params)).toBe('all');
    for (const mode of ['open', 'all', 'recent'] as const) {
      setBoardMode(params, mode);
      expect(boardMode(params)).toBe(mode);
      expect(boardMode(new URLSearchParams())).toBe(mode);
      expect(params.has('open') && params.has('all')).toBe(false);
      expect(params.get('q')).toBe('foo');
    }
    expect(boardMode(new URLSearchParams('open=1'))).toBe('open');
    expect(boardMode(new URLSearchParams())).toBe('recent');
  });

  it('returns from All to the previous mode even after navigation', () => {
    browser(true);
    for (const mode of ['open', 'recent'] as const) {
      const params = new URLSearchParams('repo=app');
      setBoardMode(params, mode);
      toggleBoardAll(params);
      expect(boardMode(params)).toBe('all');
      expect(params.get('repo')).toBe('app');
      toggleBoardAll(new URLSearchParams());
      expect(boardMode(new URLSearchParams())).toBe(mode);
    }
  });

  it('restores repo filters, respects links and clears the saved selection on reset', () => {
    browser(true);
    const params = new URLSearchParams('open=1');
    setBoardRepos(params, new Set(['app', 'server']));
    expect(boardRepos(new URLSearchParams())).toBe('app,server');
    expect(boardRepos(new URLSearchParams('repo=web'))).toBe('web');
    setBoardRepos(params, new Set());
    expect(boardRepos(new URLSearchParams())).toBe('');
    expect(params.toString()).toBe('open=1');
  });
});
