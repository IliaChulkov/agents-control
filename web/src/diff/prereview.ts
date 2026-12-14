import { useCallback, useEffect, useRef, useState } from 'react';
import type { CardDiff, DiffFile, DiffScope, PrereviewItem, PrereviewStatus, ReviewComment } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { showToast } from '../toast.ts';
import { keyOf } from './draft.ts';
import { t } from '../i18n.ts';

const POLL_MS = 4000;

export type BotAction = 'accept' | 'edit' | 'drop';

export const botKey = (it: PrereviewItem) => keyOf(it.path, it.side, it.line);

export function botByKey(items: PrereviewItem[]): Record<string, PrereviewItem[]> {
  const out: Record<string, PrereviewItem[]> = {};
  for (const it of items) (out[botKey(it)] ??= []).push(it);
  return out;
}

export function sameScope(s: PrereviewStatus | null, diff: CardDiff | null): boolean {
  if (!s || !diff || s.scope !== diff.scope) return false;
  return s.scope !== 'commits' || (s.range?.from === diff.range?.from && s.range?.to === diff.range?.to);
}

export function toComment(it: PrereviewItem, f: DiffFile | undefined): ReviewComment {
  if (it.line == null) return { path: it.path, line: null, side: 'new', text: it.text };
  const lo = it.from ?? it.line;
  const code = (f?.hunks ?? [])
    .flatMap((h) => h.lines)
    .filter((l) => {
      const n = it.side === 'old' ? l.old : l.new;
      return n != null && n >= lo && n <= (it.line as number) && (it.side === 'old' ? l.type !== 'add' : l.type !== 'del');
    })
    .map((l) => l.text)
    .join('\n');
  return { path: it.path, line: it.line, ...(it.from != null ? { from: it.from } : {}), side: it.side, ...(code ? { code } : {}), text: it.text };
}

export function mergeInto(comments: Record<string, ReviewComment>, add: ReviewComment[]): Record<string, ReviewComment> {
  const next = { ...comments };
  for (const c of add) {
    const k = keyOf(c.path, c.side, c.line);
    const had = next[k];
    next[k] = had ? { ...had, text: `${had.text}\n\n${c.text}` } : c;
  }
  return next;
}

export function usePrereview(id: string) {
  const [status, setStatus] = useState<PrereviewStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const prev = useRef<PrereviewStatus['state'] | null>(null);

  useEffect(() => {
    setStatus(null);
    prev.current = null;
    if (!id) return;
    let dead = false;
    api.prereview(id).then(
      (s) => !dead && setStatus(s),
      () => undefined,
    );
    return () => {
      dead = true;
    };
  }, [id]);

  const running = status?.state === 'running';
  useEffect(() => {
    if (!id || !running) return;
    let dead = false;
    const t = window.setInterval(() => {
      api.prereview(id).then(
        (s) => !dead && setStatus(s),
        () => undefined,
      );
    }, POLL_MS);
    return () => {
      dead = true;
      window.clearInterval(t);
    };
  }, [id, running]);

  useEffect(() => {
    const was = prev.current;
    prev.current = status?.state ?? null;
    if (was !== 'running' || !status || status.state === 'running') return;
    if (status.state === 'error') showToast(t('Ревью не удалось: {error}', { error: status.error ?? t('ошибка') }));
    else if (status.count === 0) {
      showToast(status.dropped ? t('Ревьюер вернул замечания, но ни одно не подошло к диффу: {n}', { n: status.dropped }) : t('Ревьюер замечаний не нашел'));
      void api.prereviewResolve(id, []).then(setStatus, () => undefined);
    } else showToast(status.dropped ? t('Ревьюер закончил: черновиков {count}, не подошли к диффу и отброшены: {dropped}', { count: status.count, dropped: status.dropped }) : t('Ревьюер закончил: черновиков {count}', { count: status.count }));
  }, [status, id]);

  const start = useCallback(
    async (scope: DiffScope, range?: { from: string; to: string } | null) => {
      setStarting(true);
      try {
        setStatus(await api.prereviewStart(id, scope, range));
        prev.current = 'running';
      } catch (e) {
        showToast(e instanceof ApiError ? t('Ревьюер не запустился: {error}', { error: e.message }) : t('Ревьюер не запустился'));
      } finally {
        setStarting(false);
      }
    },
    [id],
  );

  const resolve = useCallback(
    (ids: string[]) => {
      const drop = new Set(ids);
      setStatus((s) => (s ? { ...s, items: s.items.filter((it) => !drop.has(it.id)), count: s.items.filter((it) => !drop.has(it.id)).length } : s));
      api.prereviewResolve(id, ids).then(setStatus, (e: unknown) => showToast(e instanceof ApiError ? e.message : t('Не удалось убрать черновик ревьюера')));
    },
    [id],
  );

  return { status, starting, start, resolve };
}
