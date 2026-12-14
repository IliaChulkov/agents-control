import type { DiffFile, DiffLine } from '../../../shared/types.ts';
import { keyOf } from './draft.ts';

export type Side = 'old' | 'new';

export interface Row {
  id: string;
  path: string;
  side: Side;
  line: number;
  type: DiffLine['type'];
  hunk: number;
  lines: DiffLine[];
  at: number;
}

export interface Sel {
  path: string;
  side: Side;
  anchor: number;
  from: number;
  to: number;
}

export const sideOfLine = (l: DiffLine): Side => (l.type === 'del' ? 'old' : 'new');
export const rowId: (path: string, side: Side, line: number | null) => string = keyOf;

export function buildRows(files: DiffFile[]): Row[] {
  const rows: Row[] = [];
  let hunk = 0;
  for (const f of files) {
    if (f.binary) continue;
    for (const h of f.hunks) {
      if (h.lines.length === 0) continue;
      h.lines.forEach((l, at) => {
        const side = sideOfLine(l);
        const line = side === 'old' ? l.old : l.new;
        if (line == null) return;
        rows.push({ id: rowId(f.path, side, line), path: f.path, side, line, type: l.type, hunk, lines: h.lines, at });
      });
      hunk += 1;
    }
  }
  return rows;
}

export function indexRows(rows: Row[]): Map<string, number> {
  return new Map(rows.map((r, i) => [r.id, i]));
}

export function nextHunk(rows: Row[], from: number, dir: 1 | -1): number {
  if (rows.length === 0) return -1;
  if (from < 0) return dir > 0 ? 0 : rows.length - 1;
  const target = rows[from].hunk + dir;
  if (target < 0 || target > rows[rows.length - 1].hunk) return from;
  if (dir > 0) {
    let i = from;
    while (i < rows.length && rows[i].hunk !== target) i += 1;
    return i;
  }
  let i = from;
  while (i > 0 && rows[i].hunk !== target) i -= 1;
  while (i > 0 && rows[i - 1].hunk === target) i -= 1;
  return i;
}

export function nextOnSide(rows: Row[], from: number, dir: 1 | -1, path: string, side: Side): number {
  for (let i = from + dir; i >= 0 && i < rows.length; i += dir) {
    if (rows[i].path !== path) return from;
    if (rows[i].side === side) return i;
  }
  return from;
}

export function openTarget(r: Row): number | null {
  const l = r.lines[r.at];
  if (l.new != null) return l.new;
  const after = r.lines.slice(r.at + 1).find((x) => x.new != null);
  const before = [...r.lines.slice(0, r.at)].reverse().find((x) => x.new != null);
  return (after ?? before)?.new ?? null;
}

export function extend(sel: Sel | null, row: Row, target: Row): Sel {
  const s = sel && sel.path === row.path && sel.side === row.side ? sel : { path: row.path, side: row.side, anchor: row.line, from: row.line, to: row.line };
  return { ...s, from: Math.min(s.anchor, target.line), to: Math.max(s.anchor, target.line) };
}

const esc = (s: string) => s.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ');

const ATTR = 'data-rk';

export function rowEl(root: ParentNode, id: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[${ATTR}="${esc(id)}"]`);
}

export function paintCursor(root: ParentNode, id: string | null) {
  const had = root.querySelectorAll('[data-cursor]');
  const el = id ? rowEl(root, id) : null;
  for (const n of had) if (n !== el) n.removeAttribute('data-cursor');
  if (el && !el.hasAttribute('data-cursor')) el.setAttribute('data-cursor', '');
}

export function paintSel(root: ParentNode, rows: Row[], sel: Sel | null) {
  const had = root.querySelectorAll('[data-sel]');
  const want = new Set<HTMLElement>();
  if (sel && sel.from < sel.to) {
    for (const r of rows) {
      if (r.path !== sel.path || r.side !== sel.side || r.line < sel.from || r.line > sel.to) continue;
      const el = rowEl(root, r.id);
      if (el) want.add(el);
    }
  }
  for (const n of had) if (!want.has(n as HTMLElement)) n.removeAttribute('data-sel');
  for (const el of want) if (!el.hasAttribute('data-sel')) el.setAttribute('data-sel', '');
}

export function findScroller(el: HTMLElement | null): HTMLElement | null {
  return el?.closest<HTMLElement>('.page') ?? null;
}

export function revealRow(el: HTMLElement, scroller: HTMLElement, barH: number) {
  const box = scroller.getBoundingClientRect();
  const head = el.closest('.dv-file')?.querySelector<HTMLElement>('.dv-file-head');
  const headH = head && getComputedStyle(head).position === 'sticky' ? head.offsetHeight : 0;
  const top = box.top + barH + headH + 8;
  const bottom = box.bottom - 12;
  const r = el.getBoundingClientRect();
  if (r.top < top) scroller.scrollBy({ top: r.top - top });
  else if (r.bottom > bottom) scroller.scrollBy({ top: r.bottom - bottom });
}

export function firstVisible(root: ParentNode, scroller: HTMLElement, barH: number): string | null {
  const limit = scroller.getBoundingClientRect().top + barH + 40;
  for (const el of root.querySelectorAll<HTMLElement>(`[${ATTR}]`)) {
    if (el.getBoundingClientRect().top >= limit) return el.getAttribute(ATTR);
  }
  return null;
}
