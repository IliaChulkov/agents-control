import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useModalLock } from './hotkeys.ts';
import { isTouch } from './viewport.ts';

function swallowClick(pointerId: number): void {
  let timer = 0;
  const done = () => {
    window.clearTimeout(timer);
    document.removeEventListener('click', swallow, true);
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('pointercancel', cancel, true);
  };
  const swallow = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    done();
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    document.removeEventListener('pointerup', up, true);
    timer = window.setTimeout(done, 300);
  };
  const cancel = (e: PointerEvent) => {
    if (e.pointerId === pointerId) done();
  };
  document.addEventListener('click', swallow, true);
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', cancel, true);
}

export function usePopover(
  maxWidth: number,
  guessHeight: number,
  { ignoreTriggerParentScroll = false }: { ignoreTriggerParentScroll?: boolean } = {},
) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({});
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useModalLock(open);

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const w = Math.min(maxWidth, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    const below = r.bottom + 6;
    const h = popRef.current?.offsetHeight ?? guessHeight;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below;
    setPos({ left, top, width: w });
  }, [open, maxWidth, guessHeight]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
      if (e.button === 0 && !(t instanceof Element && t.closest('[aria-haspopup]'))) swallowClick(e.pointerId);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    const onScroll = (e: Event) => {
      if (popRef.current?.contains(e.target as Node)) return;
      if (ignoreTriggerParentScroll && e.target === btnRef.current?.parentElement) return;
      setOpen(false);
    };
    const width = window.innerWidth;
    const onResize = () => (!isTouch() || window.innerWidth !== width) && setOpen(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, ignoreTriggerParentScroll]);

  return { open, setOpen, pos, btnRef, popRef };
}
