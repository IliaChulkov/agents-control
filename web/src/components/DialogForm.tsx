import { t } from '../i18n.ts';
import { useState } from 'react';
import type { TerminalDialog } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { useHotkeys } from '../hotkeys.ts';
import { showToast } from '../toast.ts';

export function DialogForm({ cardId, dialog }: { cardId: string; dialog: TerminalDialog }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (option: number) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.dialog(cardId, { option, text: dialog.text });
      if (res.delivered) showToast(t('Выбрано: {option}', { option: dialog.options[option] }));
      else setError(res.error ? t('Не дошло: {error}', { error: res.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? t('Диалог в терминале уже закрыт или изменился') : e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setBusy(false);
    }
  };

  useHotkeys(dialog.options.slice(0, 9).map((_, i) => ({ keys: String(i + 1), run: () => void choose(i) })));

  return (
    <div className="aq tdialog" data-testid="card-dialog">
      <div className="dside-title is-attn">{t('Агент ждет ответа в терминале')}</div>
      <div className="tdialog-text">{dialog.text}</div>
      <div className="vchoices aq-options">
        {dialog.options.map((o, i) => (
          <button
            key={i}
            type="button"
            className={['vchoice', 'aq-row', 'tdialog-opt', i === dialog.selected ? 'is-current' : ''].filter(Boolean).join(' ')}
            disabled={busy}
            onClick={() => void choose(i)}
            data-testid={`card-dialog-option-${i}`}
          >
            <span className="aq-label">
              <span className="aq-n">{i + 1}</span>
              <span className="aq-text">{o}</span>
            </span>
          </button>
        ))}
      </div>
      {error && <div className="sent-err">{error}</div>}
      <div className="dside-foot">
        <span className="sub">{t('Клик или цифра выбирает вариант прямо во вкладке agterm')}</span>
      </div>
    </div>
  );
}
