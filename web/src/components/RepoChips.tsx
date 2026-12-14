import { t } from '../i18n.ts';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import type { Card } from '../../../shared/types.ts';
import { repoOf } from '../format.ts';
import { useHotkeys } from '../hotkeys.ts';

type Update = (fn: (p: URLSearchParams) => void) => void;

export function useRepoParam(): { repos: Set<string>; match: (c: Card) => boolean } {
  const [params] = useSearchParams();
  const repoParam = params.get('repo');
  const repos = useMemo(() => new Set(repoParam ? repoParam.split(',').filter(Boolean) : []), [repoParam]);
  return { repos, match: (c) => repos.size === 0 || repos.has(repoOf(c)) };
}

export function RepoChips({ cards, repos, update }: { cards: Card[]; repos: Set<string>; update: Update }) {
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards) m.set(repoOf(c), (m.get(repoOf(c)) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [cards]);

  const toggle = (name: string) =>
    update((p) => {
      const next = new Set(repos);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      if (next.size === 0) p.delete('repo');
      else p.set('repo', [...next].join(','));
    });

  useHotkeys([
    { keys: '0', run: () => update((p) => p.delete('repo')) },
    ...counts.slice(0, 9).map(([name], i) => ({ keys: String(i + 1), run: () => toggle(name) })),
  ]);

  if (counts.length < 2) return null;
  return (
    <div className="kb-chips" role="group" aria-label={t('Фильтр по репо')}>
      {counts.map(([name, n]) => (
        <button
          key={name}
          type="button"
          className={repos.has(name) ? 'fchip is-on' : 'fchip'}
          aria-pressed={repos.has(name)}
          onClick={() => toggle(name)}
          data-testid={`repo-chip-${name}`}
        >
          {name}
          <span className="fchip-n">{n}</span>
        </button>
      ))}
      {repos.size > 0 && (
        <button type="button" className="linkbtn" onClick={() => update((p) => p.delete('repo'))} data-testid="repo-chip-reset">
          {t('сбросить')}
        </button>
      )}
    </div>
  );
}
