import type { DiffFile, DiffHunk, ReviewMark, ReviewRound, ReviewThread } from '../../../shared/types.ts';
import { plural } from '../format.ts';
import { t } from '../i18n.ts';

export interface Placed {
  lines: Map<number, ReviewThread[]>;
  hunks: Map<number, ReviewThread[]>;
  file: ReviewThread[];
  rest: ReviewThread[];
}

export function hunkSpan(h: DiffHunk): { from: number; to: number } {
  const nums = h.lines.filter((l) => l.type !== 'del' && l.new != null).map((l) => l.new as number);
  if (nums.length) return { from: nums[0], to: nums[nums.length - 1] };
  const start = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(h.header)?.[1] ?? 1);
  return { from: Math.max(1, start), to: Math.max(1, start) };
}

export function hunkCode(h: DiffHunk): string {
  return h.lines.map((l) => `${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.text}`).join('\n');
}

const push = <K>(m: Map<K, ReviewThread[]>, k: K, t: ReviewThread) => m.set(k, [...(m.get(k) ?? []), t]);

export function placeThreads(f: DiffFile, threads: ReviewThread[]): Placed {
  const out: Placed = { lines: new Map(), hunks: new Map(), file: [], rest: [] };
  const shown = new Set<number>();
  for (const h of f.hunks) for (const l of h.lines) if (l.type !== 'del' && l.new != null) shown.add(l.new);
  const spans = f.hunks.map(hunkSpan);
  for (const t of threads) {
    if (t.kind === 'question') {
      const at = t.at;
      const hi = at ? spans.findIndex((s) => s.from <= at.line && s.to >= at.from) : -1;
      if (hi >= 0) push(out.hunks, hi, t);
      else out.rest.push(t);
    } else if (t.line == null) {
      if (t.mark === 'gone') out.rest.push(t);
      else out.file.push(t);
    } else if (t.at && shown.has(t.at.line)) push(out.lines, t.at.line, t);
    else out.rest.push(t);
  }
  return out;
}

export const MARK_LABEL: Record<ReviewMark, string> = { changed: t('строка изменилась'), untouched: t('не тронута'), gone: t('строки больше нет') };
export const MARK_FILE_LABEL: Record<ReviewMark, string> = { changed: t('файл изменился'), untouched: t('файл не тронут'), gone: t('файла больше нет') };
export const MARK_CLASS: Record<ReviewMark, string> = { changed: 'ok', untouched: 'warn', gone: 'muted' };

export function roundSummary(r: ReviewRound): string {
  const count = (m: ReviewMark) => r.threads.filter((t) => t.mark === m).length;
  const n = r.threads.length;
  const parts = [`${n} ${plural(n, 'замечание', 'замечания', 'замечаний')}`];
  const changed = count('changed');
  const untouched = count('untouched');
  const gone = count('gone');
  if (changed) parts.push(`${changed} ${plural(changed, 'исправлено', 'исправлены', 'исправлено')}`);
  if (untouched) parts.push(t('{n} не тронуто', { n: untouched }));
  if (gone) parts.push(`${gone} ${plural(gone, 'строки нет', 'строк нет', 'строк нет')}`);
  return t('раунд {n}: {parts}', { n: r.n, parts: parts.join(', ') });
}

export function threadWhere(t: ReviewThread): string {
  const name = t.path.split('/').pop() ?? t.path;
  if (t.line == null) return name;
  const line = t.at?.line ?? t.line;
  const from = t.at ? t.at.from : (t.from ?? t.line);
  return from < line ? `${name}:${from}–${line}` : `${name}:${line}`;
}
