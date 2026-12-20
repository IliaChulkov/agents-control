import { isMobile } from './viewport.ts';

export type BoardMode = 'open' | 'recent' | 'all';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {}
}

export function boardMode(params: URLSearchParams): BoardMode {
  if (params.get('open') === '1') return 'open';
  if (params.get('all') === '1') return 'all';
  if (params.get('all') === '0' || params.get('open') === '0') return 'recent';
  const stored = read('agc.board.mode');
  if (stored === 'all' || stored === 'open' || stored === 'recent') return stored;
  if (read('agc.board.all') === '1') return 'all';
  return isMobile() ? 'open' : 'recent';
}

export function setBoardMode(params: URLSearchParams, mode: BoardMode) {
  if (mode === 'all') {
    const previous = boardMode(params);
    if (previous !== 'all') save('agc.board.beforeAll', previous);
  }
  save('agc.board.mode', mode);
  params.delete('open');
  params.delete('all');
  if (mode === 'recent') params.set('all', '0');
  else params.set(mode, '1');
}

export function toggleBoardAll(params: URLSearchParams) {
  if (boardMode(params) !== 'all') return setBoardMode(params, 'all');
  const previous = read('agc.board.beforeAll');
  setBoardMode(params, previous === 'open' || previous === 'recent' ? previous : isMobile() ? 'open' : 'recent');
}

export function boardRepos(params: URLSearchParams): string {
  return params.get('repo') ?? read('agc.board.repo') ?? '';
}

export function setBoardRepos(params: URLSearchParams, repos: Set<string>) {
  const value = [...repos].join(',');
  save('agc.board.repo', value);
  if (value) params.set('repo', value);
  else params.delete('repo');
}
