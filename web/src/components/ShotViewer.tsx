import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { CardShot } from '../../../shared/types.ts';
import { useHotkeys, useModalLock } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { Icon } from './Icon.tsx';

export function ShotViewer({
  shot,
  before,
  after,
  onSelect,
  onClose,
}: {
  shot: CardShot;
  before: CardShot | null;
  after: CardShot | null;
  onSelect: (shot: CardShot) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const swipeStart = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [compare, setCompare] = useState(false);
  const hasPair = before != null && after != null;
  const comparing = compare && hasPair;
  const canSwipe = hasPair && !comparing;
  const shown = comparing ? [before, after] : [shot];
  const phase = shot.phase === 'before' ? t('до') : t('после');
  const showBefore = () => before && onSelect(before);
  const showAfter = () => after && onSelect(after);
  const startSwipe = (event: PointerEvent<HTMLDivElement>) => {
    if (canSwipe && event.isPrimary && event.pointerType === 'touch') {
      swipeStart.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    }
  };
  const endSwipe = (event: PointerEvent<HTMLDivElement>) => {
    const start = swipeStart.current;
    if (start?.pointerId !== event.pointerId) return;
    swipeStart.current = null;
    if (!canSwipe) return;

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
    if (dx < 0) showAfter();
    else showBefore();
  };
  useModalLock(true);
  useHotkeys([
    { keys: 'escape', run: onClose, modal: true, typing: true },
    { keys: 'arrowleft', run: showBefore, modal: true, when: !comparing },
    { keys: 'arrowright', run: showAfter, modal: true, when: !comparing },
  ]);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="shot-viewer"
      aria-label={t('Просмотр снимка')}
      data-testid="shot-viewer"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="shot-viewer-body">
        <div className="lf-head shot-viewer-head">
          <div className="shot-viewer-caption">
            <span className="lf-title">{shot.label}</span>
            {!comparing && <span className="sub" aria-live="polite">{phase}</span>}
          </div>
          {hasPair && (
            <div className="shot-viewer-actions">
              {!comparing && (
                <>
                  <button type="button" className="icon-btn shot-viewer-prev" onClick={showBefore} disabled={shot.phase === 'before'} aria-label={t('Предыдущий снимок')} aria-keyshortcuts="ArrowLeft">
                    <Icon name="chevron" />
                  </button>
                  <button type="button" className="icon-btn" onClick={showAfter} disabled={shot.phase === 'after'} aria-label={t('Следующий снимок')} aria-keyshortcuts="ArrowRight">
                    <Icon name="chevron" />
                  </button>
                </>
              )}
              <button
                type="button"
                className={comparing ? 'btn btn-sm is-on' : 'btn btn-sm'}
                aria-pressed={comparing}
                onClick={() => setCompare(!comparing)}
              >
                {t('Сравнить')}
              </button>
            </div>
          )}
          <button type="button" className="icon-btn shot-viewer-close" onClick={onClose} aria-label={t('Закрыть')} aria-keyshortcuts="Escape" autoFocus>
            <Icon name="close" />
          </button>
        </div>
        <div
          className={`shot-viewer-panes${comparing ? ' is-comparing' : ''}${canSwipe ? ' can-swipe' : ''}`}
          onPointerDown={startSwipe}
          onPointerUp={endSwipe}
          onPointerCancel={(event) => {
            if (swipeStart.current?.pointerId === event.pointerId) swipeStart.current = null;
          }}
        >
          {shown.map((image) => {
            const label = image.phase === 'before' ? t('до') : t('после');
            return (
              <figure key={image.id} className="shot-viewer-image">
                {comparing && <figcaption className="sub">{label}</figcaption>}
                <img src={image.url} alt={`${image.label}, ${label}`} draggable={false} />
              </figure>
            );
          })}
        </div>
      </div>
    </dialog>
  );
}
