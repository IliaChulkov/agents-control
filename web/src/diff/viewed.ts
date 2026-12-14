import type { DiffFile } from '../../../shared/types.ts';

const STORE_KEY = 'agc:viewed:';

export type Viewed = Record<string, string>;

export function hashFile(f: DiffFile): string {
  let h = 0x811c9dc5;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 10;
    h = Math.imul(h, 0x01000193);
  };
  feed(`${f.status} ${f.binary ? 'bin' : 'txt'} ${f.additions} ${f.deletions}`);
  for (const hunk of f.hunks) for (const l of hunk.lines) feed(l.type + l.text);
  return (h >>> 0).toString(36);
}

export function readViewed(id: string): Viewed {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY + id) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Viewed = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export function writeViewed(id: string, viewed: Viewed) {
  try {
    if (Object.keys(viewed).length) localStorage.setItem(STORE_KEY + id, JSON.stringify(viewed));
    else localStorage.removeItem(STORE_KEY + id);
  } catch {
    return;
  }
}
