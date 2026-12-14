import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';

const KEY = 'agc:chat-layout';
export const CHAT_MIN = 320;
export const CHAT_STEP = 24;
const NARROW = '(max-width: 1000px)';

interface Saved {
  width: number | null;
  collapsed: boolean;
  wide: boolean;
}

function read(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Saved> | null;
    const width = typeof raw?.width === 'number' && raw.width >= CHAT_MIN ? raw.width : null;
    const collapsed = raw?.collapsed === true;
    return { width, collapsed, wide: !collapsed && raw?.wide === true };
  } catch {
    return { width: null, collapsed: false, wide: false };
  }
}

function write(saved: Saved) {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    return;
  }
}

export function clampWidth(width: number, total: number): number {
  const max = Math.max(CHAT_MIN, Math.min(1400, total - 360));
  return Math.round(Math.min(Math.max(width, CHAT_MIN), max));
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(NARROW).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

export interface ChatLayout {
  rootRef: RefObject<HTMLDivElement | null>;
  width: number | null;
  collapsed: boolean;
  wide: boolean;
  className: string;
  style: CSSProperties | undefined;
  setWidth: (width: number | null) => void;
  toggle: () => void;
  expand: () => void;
  toggleWide: () => void;
}

export function useChatLayout(): ChatLayout {
  const [saved, setSaved] = useState(read);
  const narrow = useNarrow();
  const rootRef = useRef<HTMLDivElement>(null);

  const update = useCallback((patch: Partial<Saved>) => {
    setSaved((prev) => {
      const next = { ...prev, ...patch };
      write(next);
      return next;
    });
  }, []);

  const collapsed = saved.collapsed && !narrow;
  const wide = saved.wide && !narrow;
  const className = ['detail', 'detail-split', saved.width != null ? 'has-chat-w' : '', collapsed ? 'is-chat-collapsed' : '', wide ? 'is-chat-wide' : ''].filter(Boolean).join(' ');
  return {
    rootRef,
    width: saved.width,
    collapsed,
    wide,
    className,
    style: saved.width != null ? ({ '--chat-w': `${saved.width}px` } as CSSProperties) : undefined,
    setWidth: (width) => update({ width }),
    toggle: () => update({ collapsed: !saved.collapsed, wide: false }),
    expand: () => update({ collapsed: false }),
    toggleWide: () => update({ wide: !saved.wide, collapsed: false }),
  };
}
