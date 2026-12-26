import { useSyncExternalStore } from 'react';

function booleanPreference(key: string, enabledValue = 'show') {
  const change = `${key}-change`;
  const read = () => {
    try {
      return localStorage.getItem(key) === enabledValue;
    } catch {
      return false;
    }
  };
  let enabled = read();

  function set(next: boolean) {
    enabled = next;
    try {
      if (next) localStorage.setItem(key, enabledValue);
      else localStorage.removeItem(key);
    } catch {}
    window.dispatchEvent(new Event(change));
  }

  function subscribe(fn: () => void) {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key && e.key !== null) return;
      enabled = read();
      fn();
    };
    window.addEventListener(change, fn);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(change, fn);
      window.removeEventListener('storage', onStorage);
    };
  }

  const snapshot = () => enabled;
  function useEnabled() {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
  }

  return { set, useEnabled };
}

const emptyColumns = booleanPreference('agc:empty-cols');
const agentIcons = booleanPreference('agc:agent-icons');
const autoCollapse = booleanPreference('agc:auto-collapse-progress', 'on');
const mobileCardHeader = booleanPreference('agc:mobile-card-header', 'collapsed');

export function setHideEmptyColumns(next: boolean) {
  emptyColumns.set(!next);
}

export function useHideEmptyColumns(): boolean {
  return !emptyColumns.useEnabled();
}

export const setShowAgentIcons = agentIcons.set;
export const useShowAgentIcons = agentIcons.useEnabled;
export const setAutoCollapseProgress = autoCollapse.set;
export const useAutoCollapseProgress = autoCollapse.useEnabled;
export const setMobileCardHeaderCollapsed = mobileCardHeader.set;
export const useMobileCardHeaderCollapsed = mobileCardHeader.useEnabled;
