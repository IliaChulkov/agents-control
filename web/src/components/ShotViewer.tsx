import { useEffect, useRef, useState } from 'react';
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
  const [compare, setCompare] = useState(false);
  const comparing = compare && before != null && after != null;
  const shown = comparing ? [before, after] : [shot];
  const phase = shot.phase === 'before' ? t('до') : t('после');
  const showBefore = () => before && onSelect(before);
  const showAfter = () => after && onSelect(after);
  useModalLock(true);
  useHotkeys([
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
          <div className="shot-viewer-actions">
            {before && after && !comparing && (
              <>
                <button type="button" className="icon-btn shot-viewer-prev" onClick={showBefore} disabled={shot.phase === 'before'} aria-label={t('Предыдущий снимок')} aria-keyshortcuts="ArrowLeft">
                  <Icon name="chevron" />
                </button>
                <button type="button" className="icon-btn" onClick={showAfter} disabled={shot.phase === 'after'} aria-label={t('Следующий снимок')} aria-keyshortcuts="ArrowRight">
                  <Icon name="chevron" />
                </button>
              </>
            )}
            {before && after && (
              <button
                type="button"
                className={comparing ? 'btn btn-sm is-on' : 'btn btn-sm'}
                aria-pressed={comparing}
                onClick={() => setCompare(!comparing)}
              >
                {t('Сравнить')}
              </button>
            )}
            <button type="button" className="icon-btn" onClick={onClose} aria-label={t('Закрыть')} autoFocus>
              <Icon name="close" />
            </button>
          </div>
        </div>
        <div className={comparing ? 'shot-viewer-panes is-comparing' : 'shot-viewer-panes'}>
          {shown.map((image) => {
            const label = image.phase === 'before' ? t('до') : t('после');
            return (
              <figure key={image.id} className="shot-viewer-image">
                {comparing && <figcaption className="sub">{label}</figcaption>}
                <img src={image.url} alt={`${image.label}, ${label}`} />
              </figure>
            );
          })}
        </div>
      </div>
    </dialog>
  );
}
