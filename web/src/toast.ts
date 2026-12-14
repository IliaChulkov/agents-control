import { useSyncExternalStore } from 'react';

let current: { text: string; id: number } | null = null;
let seq = 0;
let timer: number | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function showToast(text: string, ms = 2600) {
  current = { text, id: ++seq };
  emit();
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    current = null;
    emit();
  }, ms);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useToast() {
  return useSyncExternalStore(subscribe, () => current);
}
