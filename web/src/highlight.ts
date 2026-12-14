import { useSyncExternalStore } from 'react';

const KEY = 'agc:mark';
const CHANGE = 'agc:mark-change';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

let on = read();

function apply() {
  const root = document.documentElement;
  if (on) delete root.dataset.mark;
  else root.dataset.mark = 'off';
  window.dispatchEvent(new Event(CHANGE));
}

/** Turns the highlight of **bold** text in markdown on or off. */
export function setHighlight(next: boolean) {
  on = next;
  try {
    if (next) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch {
    // the choice still works until reload
  }
  apply();
}

export function initHighlight() {
  apply();
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    on = read();
    apply();
  });
}

function subscribe(fn: () => void) {
  window.addEventListener(CHANGE, fn);
  return () => window.removeEventListener(CHANGE, fn);
}

export function useHighlight(): boolean {
  return useSyncExternalStore(subscribe, () => on);
}
