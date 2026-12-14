import { t } from '../i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { kbCloseNeedsConfirm } from '../../../shared/kb.ts';
import { ApiError, api } from '../api.ts';
import { useHotkeys, useModalLock } from '../hotkeys.ts';
import { useAppState } from '../store.ts';
import { showToast } from '../toast.ts';
import { Icon } from './Icon.tsx';

const TITLE = t('Закрыть вкладку agterm этой сессии, агент в ней завершится (X)');

interface Props {
  card: { id: string; kbRequestedAt: number | null; projectPath: string | null; cwd: string };
  onError?: (message: string | null) => void;
  onKb?: () => void;
  hidden?: boolean;
}

export function CloseTabButton({ card, onError, onKb, hidden }: Props) {
  const { home } = useAppState();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);

  const close = async () => {
    if (busy) return;
    setBusy(true);
    onError?.(null);
    try {
      const r = await api.closeTab(card.id);
      if (r.closed) showToast(t('Вкладка закрыта'));
      else {
        const message = r.error ? t('Не закрылась: {error}', { error: r.error }) : t('Вкладка не закрылась');
        if (onError) onError(message);
        else showToast(message);
      }
    } catch (e) {
      const message = e instanceof ApiError && e.status === 409 ? t('Сессия не открыта во вкладке agterm') : e instanceof ApiError ? e.message : t('Не получилось закрыть');
      if (onError) onError(message);
      else showToast(message);
    } finally {
      setBusy(false);
    }
  };

  const click = () => {
    if (busy) return;
    if (kbCloseNeedsConfirm(card, home)) setAsking(true);
    else void close();
  };

  return (
    <>
      <button type="button" className="btn btn-sm btn-stop" hidden={hidden} disabled={busy} title={TITLE} onClick={click} data-testid="card-close-button">
        <Icon name="close" />
        {t('Закрыть вкладку')}
      </button>
      {asking && (
        <KbCloseConfirm
          onCancel={() => setAsking(false)}
          onClose={() => {
            setAsking(false);
            void close();
          }}
          onKb={
            onKb &&
            (() => {
              setAsking(false);
              onKb();
            })
          }
        />
      )}
    </>
  );
}

function KbCloseConfirm({ onCancel, onClose, onKb }: { onCancel: () => void; onClose: () => void; onKb?: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalLock(true);
  useHotkeys([{ keys: 'escape', run: onCancel, modal: true, typing: true }]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => prev?.focus?.();
  }, []);

  return (
    <div className="lf-overlay" onMouseDown={(e) => e.target === e.currentTarget && onCancel()} data-testid="kb-close-confirm">
      <div className="lf kb-confirm" role="alertdialog" aria-modal="true" aria-labelledby="kb-confirm-title" aria-describedby="kb-confirm-text">
        <div className="lf-head">
          <span className="lf-title" id="kb-confirm-title">
            {t('Закрыть без обновления KB?')}
          </span>
          <button type="button" className="lf-x" aria-label={t('Отмена')} onClick={onCancel} tabIndex={-1}>
            ×
          </button>
        </div>
        <p id="kb-confirm-text">{t('Точно хочешь закрыть сессию без обновления KB? Кнопку «Обновить KB» в этой сессии еще не нажимали.')}</p>
        <div className="kb-confirm-actions">
          {onKb && (
            <button type="button" className="btn btn-sm btn-primary" onClick={onKb} data-testid="kb-confirm-update">
              <Icon name="books" />
              {t('Обновить KB')}
            </button>
          )}
          <button type="button" className="btn btn-sm btn-stop" onClick={onClose} data-testid="kb-confirm-close">
            <Icon name="close" />
            {t('Закрыть без KB')}
          </button>
          <button ref={cancelRef} type="button" className="btn btn-sm" onClick={onCancel} data-testid="kb-confirm-cancel">
            {t('Отмена')}
          </button>
        </div>
      </div>
    </div>
  );
}
