import { useSyncExternalStore } from 'react';
import { t } from './i18n.ts';

/** Buttons in the card header that the user can show or hide. Stop and Resume are not here: they show by session state. */
export type CardButton =
  | 'review'
  | 'handoff'
  | 'test'
  | 'commit'
  | 'kb'
  | 'releaseNote'
  | 'compact'
  | 'remote'
  | 'focus'
  | 'diff'
  | 'finder'
  | 'code'
  | 'subtask'
  | 'question'
  | 'pin'
  | 'hide'
  | 'closeTab'
  | 'delete';

export interface CardButtonGroup {
  title: string;
  items: { id: CardButton; name: string; keys: string; desktop?: boolean }[];
}

export const CARD_BUTTON_GROUPS: CardButtonGroup[] = [
  {
    title: t('Агенту'),
    items: [
      { id: 'review', name: t('На ревью'), keys: 'R R' },
      { id: 'test', name: t('На тест'), keys: 'T' },
      { id: 'commit', name: t('Коммит'), keys: 'C C' },
      { id: 'handoff', name: t('Передать поручение'), keys: 'T R' },
      { id: 'kb', name: t('Обновить KB'), keys: 'B' },
      { id: 'releaseNote', name: t('Релиз-ноут'), keys: 'R N' },
      { id: 'compact', name: t('Компакт'), keys: 'C P' },
      { id: 'remote', name: 'Remote', keys: 'R C' },
    ],
  },
  {
    title: t('Открыть'),
    items: [
      { id: 'focus', name: t('В чат'), keys: 'O', desktop: true },
      { id: 'diff', name: t('Дифф'), keys: 'I' },
      { id: 'finder', name: 'Finder', keys: 'F', desktop: true },
      { id: 'code', name: t('Редактор'), keys: 'V', desktop: true },
    ],
  },
  {
    title: t('Новая вкладка'),
    items: [
      { id: 'subtask', name: t('Подзадача'), keys: 'S' },
      { id: 'question', name: t('Вопрос'), keys: 'Q' },
    ],
  },
  {
    title: t('Карточка'),
    items: [
      { id: 'pin', name: t('Закрепить'), keys: 'P' },
      { id: 'hide', name: t('Скрыть с доски'), keys: 'H' },
      { id: 'closeTab', name: t('Закрыть вкладку'), keys: 'X' },
      { id: 'delete', name: t('Удалить'), keys: 'D D' },
    ],
  },
];

const ALL: CardButton[] = CARD_BUTTON_GROUPS.flatMap((g) => g.items.map((i) => i.id));
const DEFAULTS: CardButton[] = ['focus', 'diff', 'review', 'commit', 'handoff'];

const KEY = 'agc:card-buttons';
const CHANGE = 'agc:card-buttons-change';

function read(): ReadonlySet<CardButton> {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return new Set(DEFAULTS);
    const ids: unknown = JSON.parse(raw);
    if (!Array.isArray(ids)) return new Set(DEFAULTS);
    return new Set(ALL.filter((id) => ids.includes(id)));
  } catch {
    return new Set(DEFAULTS);
  }
}

let shown = read();

function save(next: ReadonlySet<CardButton> | null) {
  shown = next ?? new Set(DEFAULTS);
  try {
    if (next == null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify([...next]));
  } catch {
    // the choice still works until reload
  }
  window.dispatchEvent(new Event(CHANGE));
}

export function toggleCardButton(id: CardButton) {
  const next = new Set(shown);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  save(next);
}

export function showAllCardButtons() {
  save(new Set(ALL));
}

export function resetCardButtons() {
  save(null);
}

export function isDefaultCardButtons(set: ReadonlySet<CardButton>): boolean {
  return set.size === DEFAULTS.length && DEFAULTS.every((id) => set.has(id));
}

function subscribe(fn: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    shown = read();
    fn();
  };
  window.addEventListener(CHANGE, fn);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE, fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** Header buttons the user chose to see, kept per browser. New buttons start hidden. */
export function useCardButtons(): ReadonlySet<CardButton> {
  return useSyncExternalStore(subscribe, () => shown);
}
