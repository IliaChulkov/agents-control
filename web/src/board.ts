import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import type { Activity, Card, HomeBoard } from '../../shared/types.ts';
import { onDefaultBoard } from '../../shared/board.ts';
import { OPEN_ACTION_MENU, clickByTestId, useHotkeys } from './hotkeys.ts';
import { ApiError, api } from './api.ts';
import { useFocusTab } from './components/FocusButton.tsx';
import { isTouch } from './viewport.ts';
import { setAllMode, storeAll, storedAll, updateHome, upsertCard, useAppState } from './store.ts';
import { showToast } from './toast.ts';
import { t } from './i18n.ts';
import type { LaunchMode } from './launchModel.ts';

const RANK: Record<Activity, number> = {
  attention: 0,
  running: 1,
  idle: 2,
  ended: 2,
};

export async function saveHome(run: () => Promise<HomeBoard>, what: string): Promise<boolean> {
  try {
    await updateHome(run);
    return true;
  } catch (e) {
    showToast(e instanceof ApiError ? `${what}: ${e.message}` : what);
    return false;
  }
}

export function byActivity(a: Card, b: Card): number {
  if ((a.pinnedAt != null) !== (b.pinnedAt != null)) return a.pinnedAt != null ? -1 : 1;
  if (a.pinnedAt != null && b.pinnedAt != null) return a.pinnedAt - b.pinnedAt;
  return RANK[a.activity] - RANK[b.activity] || b.lastEventAt - a.lastEventAt;
}

export function norm(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е'); // i18n-ok
}

function haystack(c: Card): string {
  return norm([c.title, c.summary, c.prompt, c.projectName, c.branch, c.agtermTabName, c.cwd, c.id].filter(Boolean).join('\n'));
}

export function useBoardFilters(now: number, extra?: (c: Card) => boolean) {
  const { cards, loaded } = useAppState();
  const [params, setParams] = useSearchParams();
  const all = params.has('all') ? params.get('all') === '1' : storedAll();
  const onlyOpen = params.get('open') === '1';

  useEffect(() => {
    setAllMode(all);
  }, [all]);

  const visible = useMemo(() => Object.values(cards).filter((c) => all || onDefaultBoard(c, now)), [cards, all, now]);

  const urlQuery = params.get('q') ?? '';
  const [query, setQuery] = useState(urlQuery);
  const typed = useRef(urlQuery);
  useEffect(() => {
    if (urlQuery !== typed.current) {
      typed.current = urlQuery;
      setQuery(urlQuery);
    }
  }, [urlQuery]);
  useEffect(() => {
    if (query === typed.current) return;
    typed.current = query;
    const next = new URLSearchParams(window.location.search);
    if (query) next.set('q', query);
    else next.delete('q');
    setParams(next, { replace: true });
  }, [query, setParams]);
  const terms = norm(query).split(/\s+/).filter(Boolean);
  const shown = visible.filter(
    (c) => (!extra || extra(c)) && (!onlyOpen || c.canMessage) && (!terms.length || terms.every((t) => haystack(c).includes(t))),
  );
  const openCount = useMemo(() => visible.filter((c) => c.canMessage).length, [visible]);

  const update = (mut: (p: URLSearchParams) => void) => {
    const next = new URLSearchParams(params);
    mut(next);
    setParams(next, { replace: true });
  };

  const toggleOpen = () =>
    update((p) => {
      if (onlyOpen) p.delete('open');
      else p.set('open', '1');
    });

  const toggleAll = () => {
    storeAll(!all);
    update((p) => {
      if (all) p.delete('all');
      else p.set('all', '1');
    });
  };

  const [launching, setLaunching] = useState<LaunchMode | false>(false);
  useEffect(() => {
    const mode = params.get('new');
    if (mode !== '1' && mode !== 'quick' && mode !== 'claude' && mode !== 'codex') return;
    setLaunching(mode === '1' ? 'default' : mode);
    const next = new URLSearchParams(params);
    next.delete('new');
    setParams(next, { replace: true });
  }, [params, setParams]);

  return { loaded, params, update, all, onlyOpen, query, setQuery, terms, visible, shown, openCount, toggleOpen, toggleAll, launching, setLaunching };
}

export type BoardFilters = ReturnType<typeof useBoardFilters>;

export interface NavColumn {
  key: string;
  cards: Card[];
}

export interface BoardSel {
  col: string;
  id: string;
}

export function useBoardNav(columns: NavColumn[]) {
  const [sel, setSel] = useState<BoardSel | null>(null);
  const navigate = useNavigate();

  const ci = sel ? columns.findIndex((l) => l.key === sel.col && l.cards.some((c) => c.id === sel.id)) : -1;
  const at = ci >= 0 ? ci : sel ? columns.findIndex((l) => l.cards.some((c) => c.id === sel.id)) : -1;
  const selected = at >= 0 && sel ? (columns[at].cards.find((c) => c.id === sel.id) ?? null) : null;
  const { focus } = useFocusTab(selected?.id);
  const selCol = at >= 0 ? columns[at].key : null;

  const selectFirst = () => {
    const first = columns.find((l) => l.cards.length > 0);
    if (first) setSel({ col: first.key, id: first.cards[0].id });
  };

  const move = (dc: number, dr: number) => {
    if (!selected || at < 0) {
      selectFirst();
      return;
    }
    const ri = columns[at].cards.findIndex((c) => c.id === selected.id);
    if (dc !== 0) {
      let n = at + dc;
      while (n >= 0 && n < columns.length && columns[n].cards.length === 0) n += dc;
      if (n < 0 || n >= columns.length) return;
      const list = columns[n].cards;
      setSel({ col: columns[n].key, id: list[Math.min(ri, list.length - 1)].id });
      return;
    }
    const list = columns[at].cards;
    setSel({ col: columns[at].key, id: list[Math.max(0, Math.min(list.length - 1, ri + dr))].id });
  };

  const openMenu = (kind: 'review' | 'test') => {
    if (!selected?.canMessage) return;
    window.dispatchEvent(new CustomEvent(OPEN_ACTION_MENU, { detail: { cardId: selected.id, kind } }));
  };

  const togglePin = (card: Card) =>
    api.pin(card.id, card.pinnedAt == null).then(
      (next) => {
        upsertCard(next);
        showToast(next.pinnedAt != null ? t('Карточка закреплена') : t('Карточка откреплена'));
      },
      () => showToast(t('Не удалось закрепить карточку')),
    );

  const open = () => selected && navigate(`/cards/${encodeURIComponent(selected.id)}`);

  useHotkeys([
    { keys: 'j', run: () => move(0, 1) },
    { keys: 'arrowdown', run: () => move(0, 1) },
    { keys: 'k', run: () => move(0, -1) },
    { keys: 'arrowup', run: () => move(0, -1) },
    { keys: 'h', run: () => move(-1, 0) },
    { keys: 'arrowleft', run: () => move(-1, 0) },
    { keys: 'l', run: () => move(1, 0) },
    { keys: 'arrowright', run: () => move(1, 0) },
    { keys: 'enter', run: open, when: !!selected },
    { keys: 'o', run: open, when: !!selected },
    { keys: 'shift+o', run: focus, when: !!selected?.canMessage && !isTouch() },
    { keys: 'r r', run: () => openMenu('review'), when: !!selected },
    { keys: 't', run: () => openMenu('test'), when: !!selected },
    { keys: '.', run: () => selected && clickByTestId(`card-stop-${selected.id}`), when: !!selected },
    { keys: 'p', run: () => selected && togglePin(selected), when: !!selected },
    { keys: 'escape', run: () => setSel(null), when: !!selected },
  ]);

  const isSelected = (col: string, id: string) => selCol === col && selected?.id === id;

  return { selected, selCol, setSel, selectFirst, isSelected };
}
