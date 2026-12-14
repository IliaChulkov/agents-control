import type { DiffScope } from '../../../shared/types.ts';
import { t } from '../i18n.ts';

export type FileLines = string[];

export const splitLines = (text: string): FileLines => {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
};

export async function fetchNewText(cardId: string, scope: DiffScope, path: string, range?: { from: string; to: string } | null, since?: number | null): Promise<FileLines> {
  const q = new URLSearchParams({ path, rev: 'new', scope });
  if (since) q.set('since', String(since));
  if (scope === 'commits' && range) {
    q.set('from', range.from);
    q.set('to', range.to);
  }
  const res = await fetch(`/api/cards/${encodeURIComponent(cardId)}/file?${q}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(res.status === 404 ? t('файла нет в этой версии') : body?.error || res.statusText || `HTTP ${res.status}`);
  }
  return splitLines(await res.text());
}
