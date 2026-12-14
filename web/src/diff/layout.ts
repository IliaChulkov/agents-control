import { useEffect, useState } from 'react';

const SPLIT_KEY = 'agc:diff:split';
export const NARROW = '(max-width: 900px)';

export function readSplit(): boolean {
  try {
    return localStorage.getItem(SPLIT_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeSplit(on: boolean) {
  try {
    localStorage.setItem(SPLIT_KEY, on ? '1' : '0');
  } catch {
    return;
  }
}

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(NARROW).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}
