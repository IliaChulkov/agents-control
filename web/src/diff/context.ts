import { useCallback, useRef, useState } from 'react';
import type { CardDiff, DiffFile, DiffHunk, DiffLine } from '../../../shared/types.ts';
import { showToast } from '../toast.ts';
import { fetchNewText, type FileLines } from './fileText.ts';
import { t } from '../i18n.ts';

export const STEP = 20;

export type Dir = 'up' | 'down' | 'all';

export interface Expand {
  before: number;
  after: number;
}

export interface GapInfo {
  index: number;
  at: number;
  hidden: number | null;
  up: boolean;
  down: boolean;
}

export interface Expanded {
  file: DiffFile;
  gaps: GapInfo[];
}

interface Span {
  os: number;
  oc: number;
  ns: number;
  nc: number;
}

const HEAD = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const ZERO: Expand = { before: 0, after: 0 };

export function canExpand(f: DiffFile): boolean {
  return !f.binary && !f.untracked && f.status !== 'deleted' && f.status !== 'added' && f.hunks.length > 0 && f.hunks.every((h) => HEAD.test(h.header));
}

function side(lines: DiffLine[], key: 'old' | 'new', hs: number, hc: number): { start: number; count: number } {
  const nums = lines.map((l) => l[key]).filter((n): n is number => n != null);
  return nums.length ? { start: nums[0], count: nums.length } : { start: hc === 0 ? hs + 1 : hs, count: 0 };
}

function span(h: DiffHunk): Span {
  const m = HEAD.exec(h.header);
  const num = (s: string | undefined, d: number) => (s == null ? d : Number(s));
  const hos = num(m?.[1], 0);
  const hoc = num(m?.[2], 1);
  const hns = num(m?.[3], 0);
  const hnc = num(m?.[4], 1);
  const o = side(h.lines, 'old', hos, hoc);
  const n = side(h.lines, 'new', hns, hnc);
  return { os: o.start, oc: o.count, ns: n.start, nc: n.count };
}

const fmt = (s: { start: number; count: number }) => (s.count === 0 ? `${s.start - 1},0` : s.count === 1 ? `${s.start}` : `${s.start},${s.count}`);

function rewrite(header: string, lines: DiffLine[]): string {
  const m = HEAD.exec(header);
  if (!m) return header;
  return `@@ -${fmt(side(lines, 'old', 0, 0))} +${fmt(side(lines, 'new', 0, 0))} @@${header.slice(m[0].length)}`;
}

function fullGap(sp: Span[], g: number, total: number | null): number | null {
  const n = sp.length;
  if (g === 0) return sp[0].ns - 1;
  if (g < n) return sp[g].ns - (sp[g - 1].ns + sp[g - 1].nc);
  return total == null ? null : total - (sp[n - 1].ns + sp[n - 1].nc - 1);
}

function remaining(sp: Span[], exp: Expand[], total: number | null, g: number): number | null {
  const full = fullGap(sp, g, total);
  if (full == null) return null;
  return Math.max(0, full - (g > 0 ? exp[g - 1].after : 0) - (g < sp.length ? exp[g].before : 0));
}

export function expandFile(f: DiffFile, text: FileLines | null, exp: Expand[] | undefined): Expanded {
  if (!canExpand(f)) return { file: f, gaps: [] };
  const sp = f.hunks.map(span);
  const n = sp.length;
  const e = (i: number): Expand => (text ? (exp?.[i] ?? ZERO) : ZERO);
  const lines = (from: number, to: number, delta: number): DiffLine[] => {
    const out: DiffLine[] = [];
    if (!text) return out;
    for (let num = Math.max(from, 1); num <= Math.min(to, text.length); num++) out.push({ type: 'ctx', old: num - delta, new: num, text: text[num - 1] });
    return out;
  };
  const hunks: DiffHunk[] = [];
  const gaps: GapInfo[] = [];
  const changed = new Set<number>();
  for (let i = 0; i < n; i++) {
    const s = sp[i];
    const { before, after } = e(i);
    const lastNew = s.ns + s.nc - 1;
    const lastOld = s.os + s.oc - 1;
    const up = lines(s.ns - before, s.ns - 1, s.ns - s.os);
    const down = lines(lastNew + 1, lastNew + after, lastNew - lastOld);
    const merged = [...up, ...f.hunks[i].lines, ...down];
    const open = (fullGap(sp, i, null) ?? 0) - (i > 0 ? e(i - 1).after : 0) - before;
    if (i > 0 && open <= 0) {
      const prev = hunks[hunks.length - 1];
      hunks[hunks.length - 1] = { header: prev.header, lines: [...prev.lines, ...merged] };
      changed.add(hunks.length - 1);
      continue;
    }
    if (open > 0) gaps.push({ index: i, at: hunks.length, hidden: open, up: true, down: i > 0 });
    hunks.push({ header: f.hunks[i].header, lines: merged });
    if (up.length || down.length) changed.add(hunks.length - 1);
  }
  if (!f.truncated) {
    const total = text ? text.length : null;
    const last = sp[n - 1];
    const lastNew = last.ns + last.nc - 1;
    const left = total == null ? null : total - lastNew - e(n - 1).after;
    if (left == null || left > 0) gaps.push({ index: n, at: hunks.length, hidden: left, up: false, down: true });
  }
  if (changed.size === 0) return { file: f, gaps };
  for (const i of changed) hunks[i] = { header: rewrite(hunks[i].header, hunks[i].lines), lines: hunks[i].lines };
  return { file: { ...f, hunks }, gaps };
}

interface State {
  diff: CardDiff | null;
  exp: Record<string, Expand[]>;
  text: Record<string, FileLines>;
  loading: Record<string, true>;
}

const NONE: State = { diff: null, exp: {}, text: {}, loading: {} };

export function useContextLines(cardId: string, diff: CardDiff | null) {
  const [state, setState] = useState<State>(NONE);
  const cur = state.diff === diff && diff != null ? state : NONE;
  const ref = useRef(cur);
  ref.current = cur;
  const live = useRef(diff);
  live.current = diff;
  const inflight = useRef(new WeakMap<CardDiff, Set<string>>());

  const view = useCallback((f: DiffFile): Expanded => expandFile(f, cur.text[f.path] ?? null, cur.exp[f.path]), [cur]);

  const commit = useCallback((forDiff: CardDiff, fn: (s: State) => State) => {
    if (live.current !== forDiff) return;
    const base = ref.current.diff === forDiff ? ref.current : { ...NONE, diff: forDiff };
    const next = fn(base);
    ref.current = next;
    setState(next);
  }, []);

  const expand = useCallback(
    (f: DiffFile, g: number, dir: Dir) => {
      if (!diff || !canExpand(f)) return;
      const base = ref.current.diff === diff ? ref.current : { ...NONE, diff };
      const sp = f.hunks.map(span);
      const n = sp.length;
      const exp = (base.exp[f.path] ?? sp.map(() => ZERO)).map((x) => ({ ...x }));
      const total = base.text[f.path]?.length ?? null;
      const hid = remaining(sp, exp, total, g);
      const take = (want: number) => (hid == null ? want : Math.min(want, hid));
      if (hid === 0) return;
      if (dir === 'up' && g < n) exp[g].before += take(STEP);
      else if (dir === 'down' && g > 0) exp[g - 1].after += take(STEP);
      else if (dir === 'all' && hid != null) {
        if (g > 0) exp[g - 1].after += hid;
        else exp[g].before += hid;
      } else return;
      commit(diff, (s) => ({ ...s, exp: { ...s.exp, [f.path]: exp } }));
      if (base.text[f.path]) return;
      const pending = inflight.current.get(diff) ?? new Set<string>();
      inflight.current.set(diff, pending);
      if (pending.has(f.path)) return;
      pending.add(f.path);
      commit(diff, (s) => ({ ...s, loading: { ...s.loading, [f.path]: true } }));
      fetchNewText(cardId, diff.scope, f.path, diff.range, diff.since)
        .then((lines) =>
          commit(diff, (s) => {
            const { [f.path]: _, ...loading } = s.loading;
            return { ...s, text: { ...s.text, [f.path]: lines }, loading };
          }),
        )
        .catch((err: unknown) => {
          showToast(t('Не удалось загрузить строки: {error}', { error: err instanceof Error ? err.message : t('ошибка') }));
          commit(diff, (s) => {
            const { [f.path]: _, ...loading } = s.loading;
            const { [f.path]: __, ...rest } = s.exp;
            return { ...s, exp: rest, loading };
          });
        })
        .finally(() => pending.delete(f.path));
    },
    [cardId, diff, commit],
  );

  return { view, expand, isLoading: (path: string) => cur.loading[path] === true, version: cur };
}
