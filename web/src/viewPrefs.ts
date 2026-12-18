import { useSyncExternalStore } from 'react';

function visibilityPreference(key: string) {
  const change = `${key}-change`;
  const read = () => {
    try {
      return localStorage.getItem(key) === 'show';
    } catch {
      return false;
    }
  };
  let shown = read();

  function set(next: boolean) {
    shown = next;
    try {
      if (next) localStorage.setItem(key, 'show');
      else localStorage.removeItem(key);
    } catch {}
    window.dispatchEvent(new Event(change));
  }

  function subscribe(fn: () => void) {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key && e.key !== null) return;
      shown = read();
      fn();
    };
    window.addEventListener(change, fn);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(change, fn);
      window.removeEventListener('storage', onStorage);
    };
  }

  const snapshot = () => shown;
  function useShown() {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
  }

  return { set, useShown };
}

const emptyColumns = visibilityPreference('agc:empty-cols');
const agentIcons = visibilityPreference('agc:agent-icons');

export function setHideEmptyColumns(next: boolean) {
  emptyColumns.set(!next);
}

export function useHideEmptyColumns(): boolean {
  return !emptyColumns.useShown();
}

export const setShowAgentIcons = agentIcons.set;
export const useShowAgentIcons = agentIcons.useShown;
