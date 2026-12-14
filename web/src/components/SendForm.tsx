import { t } from '../i18n.ts';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { SentMessage } from '../../../shared/types.ts';
import { ApiError } from '../api.ts';
import { showToast } from '../toast.ts';

export interface SendFormProps {
  send: (text: string) => Promise<SentMessage>;
  initial?: string;
  label: string;
  placeholder?: string;
  submitLabel: string;
  hint: string;
  toast: string;
  testId: string;
  fieldTestId: string;
  submitTestId: string;
  /** Extra rows between the text field and the submit button. */
  extra?: ReactNode;
  onDone?: () => void;
}

export function SendForm({ send, initial = '', label, placeholder, submitLabel, hint, toast, testId, fieldTestId, submitTestId, extra, onDone }: SendFormProps) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await send(text.trim());
      if (!sent.delivered) {
        setError(sent.error ? t('Не дошло: {error}', { error: sent.error }) : t('Не дошло до вкладки'));
        return;
      }
      showToast(toast);
      setText(initial);
      onDone?.();
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409
          ? t('Сессия сейчас не принимает сообщения: вкладка agterm закрыта или сессия завершена')
          : e instanceof ApiError
            ? e.message
            : t('Не удалось отправить'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="af"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void submit();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-testid={testId}
    >
      <div className="af-row af-row-top">
        <label className="af-label" htmlFor={id}>
          {label}
        </label>
        <textarea
          id={id}
          ref={ref}
          className="input af-note"
          rows={3}
          placeholder={placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          data-testid={fieldTestId}
        />
      </div>
      {extra}
      <div className="af-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy} data-testid={submitTestId}>
          {busy ? t('Отправляю') : submitLabel}
        </button>
        <span className="sub">{hint}</span>
        {error && <span className="sent-err">{error}</span>}
      </div>
    </form>
  );
}
