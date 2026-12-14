import { useSyncExternalStore } from 'react';
import { t } from './i18n.ts';

export type ThemeId = 'light' | 'white' | 'dark';
export type ThemeChoice = ThemeId | 'auto';

export const THEMES: { id: ThemeId; name: string; hint: string; dark: boolean }[] = [
  { id: 'light', name: t('Светлая'), hint: t('Теплая, мягче для глаз'), dark: false },
  { id: 'white', name: t('Белая'), hint: t('Белые карточки, синие акценты'), dark: false },
  { id: 'dark', name: t('Темная'), hint: t('Графит, для вечера'), dark: true },
];

const KEY = 'agc:theme';
const SYSTEM_DARK = '(prefers-color-scheme: dark)';
const CHANGE = 'agc:theme-change';

/** Themes that were removed, a saved choice of one maps to the closest kept theme. */
const RENAMED: Record<string, ThemeId> = { paper: 'light', midnight: 'dark', dusk: 'dark' };

function isTheme(v: unknown): v is ThemeId {
  return THEMES.some((t) => t.id === v);
}

function read(): ThemeChoice {
  try {
    const saved = localStorage.getItem(KEY);
    const v = (saved && RENAMED[saved]) ?? saved;
    return isTheme(v) ? v : 'auto';
  } catch {
    return 'auto';
  }
}

let choice: ThemeChoice = read();

/** Shows a theme without saving it, the menu uses it for hover preview. */
export function applyTheme(next: ThemeChoice) {
  const root = document.documentElement;
  const want = next === 'auto' ? undefined : next;
  if (root.dataset.theme === want) return;
  if (want) root.dataset.theme = want;
  else delete root.dataset.theme;
  emit();
}

function emit() {
  window.dispatchEvent(new Event(CHANGE));
}

export function setTheme(next: ThemeChoice) {
  choice = next;
  try {
    if (next === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    // the choice still works until reload
  }
  applyTheme(next);
  emit();
}

export function themeChoice(): ThemeChoice {
  return choice;
}

export function initTheme() {
  applyTheme(choice);
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    choice = read();
    applyTheme(choice);
    emit();
  });
}

export function isDarkTheme(): boolean {
  const shown = document.documentElement.dataset.theme;
  const theme = THEMES.find((t) => t.id === shown);
  if (theme) return theme.dark;
  return window.matchMedia?.(SYSTEM_DARK).matches ?? false;
}

function subscribe(fn: () => void) {
  const mq = window.matchMedia?.(SYSTEM_DARK);
  window.addEventListener(CHANGE, fn);
  mq?.addEventListener('change', fn);
  return () => {
    window.removeEventListener(CHANGE, fn);
    mq?.removeEventListener('change', fn);
  };
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, themeChoice);
}

export function useDarkTheme(): boolean {
  return useSyncExternalStore(subscribe, isDarkTheme);
}
