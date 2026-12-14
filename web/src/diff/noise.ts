import type { DiffFile } from '../../../shared/types.ts';
import { lineCount } from './hunk.ts';

export const NOISE = {
  names: ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'],
  suffixes: ['.lock', '.min.js', '.min.css', '.map', '.log'],
  dirs: ['.idea', '.playwright-mcp', 'node_modules', 'dist', 'build'],
  untrackedLines: 300,
  untrackedKinds: ['.txt', '.csv', '.tsv', '.json', '.xml', '.html', '.svg', '.jsonl', '.ndjson', '.out', '.dump'],
};

const HIDE_KEY = 'agc:diff:hide-noise';

export function isNoise(f: DiffFile): boolean {
  const parts = f.path.split('/');
  const name = parts[parts.length - 1];
  if (NOISE.names.includes(name)) return true;
  if (NOISE.suffixes.some((s) => name.endsWith(s))) return true;
  if (parts.slice(0, -1).some((p) => NOISE.dirs.includes(p))) return true;
  return f.untracked && NOISE.untrackedKinds.some((s) => name.endsWith(s)) && (f.truncated || lineCount(f) > NOISE.untrackedLines);
}

export function readHideNoise(): boolean {
  try {
    return localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeHideNoise(on: boolean) {
  try {
    localStorage.setItem(HIDE_KEY, on ? '1' : '0');
  } catch {
    return;
  }
}
