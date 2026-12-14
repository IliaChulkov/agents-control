import { useSyncExternalStore } from 'react';

const KEY = 'agc:empty-cols';
const CHANGE = 'agc:empty-cols-change';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'show';
  } catch {
    return true;
  }
}

let hide = read();

function emit() {
  window.dispatchEvent(new Event(CHANGE));
}

/** Hides or shows empty columns on the stages board. Hidden by default. */
export function setHideEmptyColumns(next: boolean) {
  hide = next;
  try {
    if (next) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'show');
  } catch {
    // the choice still works until reload
  }
  emit();
}

function subscribe(fn: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    hide = read();
    fn();
  };
  window.addEventListener(CHANGE, fn);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE, fn);
    window.removeEventListener('storage', onStorage);
  };
}

export function useHideEmptyColumns(): boolean {
  return useSyncExternalStore(subscribe, () => hide);
}
