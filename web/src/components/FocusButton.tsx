import { t } from '../i18n.ts';
import { useState } from 'react';
import { ApiError, api } from '../api.ts';
import { showToast } from '../toast.ts';
import { isTouch } from '../viewport.ts';
import { Icon } from './Icon.tsx';

type Variant = 'btn' | 'tile';

const TITLE = t('Перейти в чат: открыть вкладку agterm этой сессии');

export function useFocusTab(cardId: string, onError?: (message: string | null) => void) {
  const [busy, setBusy] = useState(false);
  const focus = async () => {
    if (busy) return;
    setBusy(true);
    onError?.(null);
    try {
      const r = await api.focusTab(cardId);
      if (!r.focused) {
        const message = r.error ? t('Не открылась: {error}', { error: r.error }) : t('Вкладка не открылась');
        if (onError) onError(message);
        else showToast(message);
      }
    } catch (e) {
      const message = e instanceof ApiError && e.status === 409 ? t('Сессия не открыта во вкладке agterm') : e instanceof ApiError ? e.message : t('Не получилось открыть');
      if (onError) onError(message);
      else showToast(message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, focus };
}

export function FocusButton({ cardId, variant = 'btn', onError, hidden }: { cardId: string; variant?: Variant; onError?: (message: string | null) => void; hidden?: boolean }) {
  const { busy, focus } = useFocusTab(cardId, onError);
  if (isTouch()) return null;
  if (variant === 'tile') {
    return (
      <button type="button" className="kc-act" disabled={busy} title={`${TITLE} (Shift+O)`} aria-label={t('В чат')} onClick={() => void focus()} data-testid={`card-focus-${cardId}`}>
        <Icon name="chat" />
      </button>
    );
  }
  return (
    <button type="button" className="btn btn-sm" hidden={hidden} disabled={busy} title={`${TITLE} (O)`} aria-keyshortcuts="o" onClick={() => void focus()} data-testid="card-focus-button">
      <Icon name="chat" />{t('В чат')}
    </button>
  );
}
