import { useEffect, useState, type DependencyList } from 'react';

export function useNow(intervalMs = 20000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function useArmed(ms = 3000): [boolean, () => void, () => void] {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), ms);
    return () => window.clearTimeout(t);
  }, [armed, ms]);
  return [armed, () => setArmed(true), () => setArmed(false)];
}

export function useScreenPoll(load: () => Promise<{ text: string }>, intervalMs: number, deps: DependencyList): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let busy = false;
    const tick = () => {
      if (document.hidden || busy) return;
      busy = true;
      load()
        .then(
          (r) => alive && setText(r.text),
          () => alive && setText(null),
        )
        .finally(() => {
          busy = false;
        });
    };
    tick();
    const timer = window.setInterval(tick, intervalMs);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, deps);
  return text;
}
