import { t } from '../i18n.ts';
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { CHAT_MIN, CHAT_STEP, clampWidth, type ChatLayout } from '../chatLayout.ts';

interface Drag {
  startX: number;
  startW: number;
  total: number;
  width: number;
  moved: boolean;
}

export function ChatResizer({ layout }: { layout: ChatLayout }) {
  const drag = useRef<Drag | null>(null);
  const root = () => layout.rootRef.current;

  const start = (e: PointerEvent<HTMLDivElement>) => {
    const box = root();
    const side = e.currentTarget.parentElement;
    if (e.button !== 0 || !box || !side) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const startW = side.getBoundingClientRect().width;
    drag.current = { startX: e.clientX, startW, total: box.clientWidth, width: startW, moved: false };
    box.classList.add('is-resizing');
  };

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const box = root();
    if (!d || !box) return;
    d.width = clampWidth(d.startW + d.startX - e.clientX, d.total);
    d.moved ||= Math.abs(d.width - d.startW) > 1;
    if (!d.moved) return;
    box.classList.add('has-chat-w');
    box.style.setProperty('--chat-w', `${d.width}px`);
  };

  const end = () => {
    const d = drag.current;
    drag.current = null;
    root()?.classList.remove('is-resizing');
    if (d?.moved) layout.setWidth(d.width);
  };

  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const side = e.currentTarget.parentElement;
    const box = root();
    if (!side || !box) return;
    const current = layout.width ?? side.getBoundingClientRect().width;
    const step = e.shiftKey ? CHAT_STEP * 4 : CHAT_STEP;
    if (e.key === 'ArrowLeft') layout.setWidth(clampWidth(current + step, box.clientWidth));
    else if (e.key === 'ArrowRight') layout.setWidth(clampWidth(current - step, box.clientWidth));
    else if (e.key === 'Home') layout.setWidth(CHAT_MIN);
    else if (e.key === 'Escape') layout.setWidth(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      className="dside-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Ширина чата')}
      aria-valuemin={CHAT_MIN}
      aria-valuenow={layout.width ?? undefined}
      tabIndex={0}
      title={t('Потяни, чтобы изменить ширину. Двойной клик - сбросить. Стрелки меняют ширину, Esc сбрасывает')}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => layout.setWidth(null)}
      onKeyDown={key}
      data-testid="chat-resizer"
    />
  );
}
