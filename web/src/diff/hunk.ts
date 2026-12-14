import type { DiffFile, DiffHunk } from '../../../shared/types.ts';
import { t } from '../i18n.ts';

export function hunkTitle(h: DiffHunk): { range: string; ctx: string } {
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(h.header);
  if (!m) return { range: h.header, ctx: '' };
  const from = Number(m[1]);
  const n = m[2] == null ? 1 : Number(m[2]);
  return { range: n <= 1 ? t('строка {n}', { n: Math.max(from, 1) }) : t('строки {from}–{to}', { from, to: from + n - 1 }), ctx: m[3].trim() };
}

export function lineCount(f: DiffFile): number {
  return f.hunks.reduce((n, h) => n + h.lines.length, 0);
}
