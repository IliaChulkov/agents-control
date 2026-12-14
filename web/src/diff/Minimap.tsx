import { useEffect, useRef, type PointerEvent } from 'react';
import { findScroller } from './cursor.ts';

const W = 10;
const NARROW = '(max-width: 900px)';

interface Mark {
  kind: 'add' | 'del' | 'note';
  y: number;
  h: number;
}

function merge(list: Mark[]): Mark[] {
  const out: Mark[] = [];
  for (const m of list) {
    const last = out[out.length - 1];
    if (last && m.y <= last.y + last.h + 1) last.h = Math.max(last.h, m.y + m.h - last.y);
    else out.push({ ...m });
  }
  return out;
}

export function Minimap({ root, version }: { root: HTMLElement | null; version: unknown[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const drawRef = useRef<() => void>(() => undefined);
  const frame = useRef(0);

  useEffect(() => {
    const scroller = findScroller(root);
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const thumb = thumbRef.current;
    if (!root || !scroller || !wrap || !canvas || !thumb) return;
    const narrow = window.matchMedia(NARROW);

    const place = () => {
      const box = scroller.getBoundingClientRect();
      const bar = root.querySelector('.dv-bar')?.getBoundingClientRect();
      const top = Math.max(box.top, bar?.bottom ?? 0);
      wrap.style.top = `${top}px`;
      wrap.style.height = `${Math.max(0, box.bottom - top)}px`;
      wrap.style.right = `${Math.max(0, window.innerWidth - box.left - scroller.clientWidth)}px`;
      return { top, h: Math.max(0, box.bottom - top), boxTop: box.top };
    };

    const move = () => {
      const total = scroller.scrollHeight;
      const g = wrap.getBoundingClientRect();
      if (!total || !g.height) return;
      thumb.style.transform = `translateY(${(scroller.scrollTop / total) * g.height}px)`;
      thumb.style.height = `${Math.max(8, (scroller.clientHeight / total) * g.height)}px`;
    };

    const draw = () => {
      if (narrow.matches) return;
      const g = place();
      const total = scroller.scrollHeight;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.max(1, Math.round(g.h * dpr));
      canvas.style.height = `${g.h}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx || !total || g.h <= 0) return;
      ctx.scale(dpr, dpr);
      const css = getComputedStyle(root);
      const color = { add: css.getPropertyValue('--ok').trim() || '#2da44e', del: css.getPropertyValue('--bad').trim() || '#cf222e', note: css.getPropertyValue('--accent').trim() || '#0969da' };
      const k = g.h / total;
      const st = scroller.scrollTop;
      const nodes = root.querySelectorAll<HTMLElement>('tr.dv-add, tr.dv-del, tr.has-note, .dv-file-note, .dv-cell.dv-sc.dv-add, .dv-cell.dv-sc.dv-del, .dv-cell.dv-sc.has-note');
      const by: Record<Mark['kind'], Mark[]> = { add: [], del: [], note: [] };
      for (const el of nodes) {
        const kind = el.classList.contains('has-note') || el.classList.contains('dv-file-note') ? 'note' : el.classList.contains('dv-add') ? 'add' : 'del';
        const r = el.getBoundingClientRect();
        by[kind].push({ kind, y: (r.top - g.boxTop + st) * k, h: r.height * k });
      }
      for (const kind of ['add', 'del'] as const) {
        ctx.fillStyle = color[kind];
        ctx.globalAlpha = 0.85;
        for (const m of merge(by[kind])) ctx.fillRect(0, m.y, W - 3, Math.max(1, m.h));
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = color.note;
      for (const m of by.note) ctx.fillRect(1, m.y - 1, W - 1, Math.max(3, m.h) + 1);
      move();
    };

    const schedule = () => {
      if (frame.current) return;
      frame.current = window.requestAnimationFrame(() => {
        frame.current = 0;
        draw();
      });
    };
    let moving = 0;
    const onScroll = () => {
      if (moving) return;
      moving = window.requestAnimationFrame(() => {
        moving = 0;
        move();
      });
    };

    drawRef.current = draw;
    const ro = new ResizeObserver(schedule);
    ro.observe(scroller);
    ro.observe(root);
    const list = root.querySelector('.dv-list');
    if (list) ro.observe(list);
    const mo = new MutationObserver(schedule);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    const dark = window.matchMedia('(prefers-color-scheme: dark)');
    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', schedule);
    dark.addEventListener('change', schedule);
    narrow.addEventListener('change', schedule);
    schedule();
    return () => {
      ro.disconnect();
      mo.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', schedule);
      dark.removeEventListener('change', schedule);
      narrow.removeEventListener('change', schedule);
      window.cancelAnimationFrame(frame.current);
      window.cancelAnimationFrame(moving);
      frame.current = 0;
    };
  }, [root]);

  useEffect(() => {
    if (frame.current) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = 0;
      drawRef.current();
    });
  }, version);

  const seek = (e: PointerEvent<HTMLDivElement>) => {
    const scroller = findScroller(root);
    const wrap = wrapRef.current;
    if (!scroller || !wrap) return;
    const g = wrap.getBoundingClientRect();
    if (!g.height) return;
    const y = Math.min(g.height, Math.max(0, e.clientY - g.top));
    scroller.scrollTo({ top: (y / g.height) * scroller.scrollHeight - scroller.clientHeight / 2 });
  };

  return (
    <div
      ref={wrapRef}
      className="dv-mm"
      aria-hidden="true"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        seek(e);
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && seek(e)}
      onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
      data-testid="diff-minimap"
    >
      <canvas ref={canvasRef} className="dv-mm-canvas" />
      <div ref={thumbRef} className="dv-mm-view" />
    </div>
  );
}
