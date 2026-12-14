import { t } from '../i18n.ts';
import { useState } from 'react';
import { ApiError, api } from '../api.ts';
import { showToast } from '../toast.ts';
import { Icon } from './Icon.tsx';

type Variant = 'btn' | 'tile' | 'row';

const TITLE = t('Остановить агента: в сессию уйдет Escape');
const CARD_TITLE = `${TITLE} (.)`;

export function StopButton({ cardId, variant = 'btn', onError }: { cardId: string; variant?: Variant; onError?: (message: string | null) => void }) {
  const [busy, setBusy] = useState(false);

  const stop = async () => {
    if (busy) return;
    setBusy(true);
    onError?.(null);
    try {
      const r = await api.stop(cardId);
      if (r.delivered) showToast(t('Отправил Escape в сессию'));
      else {
        const message = r.error ? t('Не дошло: {error}', { error: r.error }) : t('Не дошло до вкладки');
        if (onError) onError(message);
        else showToast(message);
      }
    } catch (e) {
      const message = e instanceof ApiError && e.status === 409 ? t('Сессия не открыта во вкладке agterm') : e instanceof ApiError ? e.message : t('Не получилось остановить');
      if (onError) onError(message);
      else showToast(message);
    } finally {
      setBusy(false);
    }
  };

  if (variant === 'tile') {
    return (
      <button type="button" className="kc-act kc-stop" disabled={busy} title={TITLE} aria-label={t('Стоп')} onClick={() => void stop()} data-testid={`card-stop-${cardId}`}>
        <Icon name="stop" />
      </button>
    );
  }

  if (variant === 'row') {
    return (
      <button type="button" className="btn btn-sm btn-stop task-stop" disabled={busy} title={TITLE} onClick={() => void stop()} data-testid={`task-stop-${cardId}`}>
        <Icon name="stop" />
        {t('Стоп')}
      </button>
    );
  }

  return (
    <button type="button" className="btn btn-sm btn-stop" disabled={busy} title={CARD_TITLE} aria-keyshortcuts="." onClick={() => void stop()} data-testid="card-stop-button">
      <Icon name="stop" />
      {t('Стоп')}
    </button>
  );
}
