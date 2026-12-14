import type { DiffLine } from '../../../shared/types.ts';

export interface Seg {
  text: string;
  changed: boolean;
}

const MAX_LEN = 500;
const MIN_COMMON = 0.4;
const TOKEN = /\s+|[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu;

function tokens(s: string): string[] {
  return s.match(TOKEN) ?? [];
}

const blank = (t: string) => /^\s+$/.test(t);

function lcs(a: string[], b: string[]): { a: boolean[]; b: boolean[] } {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const ka = new Array<boolean>(n).fill(false);
  const kb = new Array<boolean>(m).fill(false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ka[i++] = true;
      kb[j++] = true;
    } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
    else j++;
  }
  return { a: ka, b: kb };
}

function segs(toks: string[], kept: boolean[]): Seg[] {
  const marks = toks.map((_, i) => !kept[i]);
  for (let i = 1; i < toks.length - 1; i++) if (!marks[i] && blank(toks[i]) && marks[i - 1] && marks[i + 1]) marks[i] = true;
  const out: Seg[] = [];
  toks.forEach((tok, i) => {
    const last = out[out.length - 1];
    if (last && last.changed === marks[i]) last.text += tok;
    else out.push({ text: tok, changed: marks[i] });
  });
  return out;
}

export function wordDiff(a: string, b: string): { a: Seg[]; b: Seg[] } | null {
  if (a === b || a.length > MAX_LEN || b.length > MAX_LEN) return null;
  const ta = tokens(a);
  const tb = tokens(b);
  const words = (x: string[]) => x.filter((t) => !blank(t)).length;
  const most = Math.max(words(ta), words(tb));
  if (!most) return null;
  const k = lcs(ta, tb);
  const common = ta.filter((t, i) => k.a[i] && !blank(t)).length;
  if (common / most < MIN_COMMON) return null;
  return { a: segs(ta, k.a), b: segs(tb, k.b) };
}

export function hunkWordDiff(lines: DiffLine[]): Map<number, Seg[]> {
  const out = new Map<number, Seg[]>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type !== 'del') {
      i++;
      continue;
    }
    const d0 = i;
    while (i < lines.length && lines[i].type === 'del') i++;
    const a0 = i;
    while (i < lines.length && lines[i].type === 'add') i++;
    for (let k = 0; k < Math.min(a0 - d0, i - a0); k++) {
      const r = wordDiff(lines[d0 + k].text, lines[a0 + k].text);
      if (!r) continue;
      out.set(d0 + k, r.a);
      out.set(a0 + k, r.b);
    }
  }
  return out;
}
