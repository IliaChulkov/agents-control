import { useEffect, useRef, useState } from 'react';
import { HANDOFF_QUOTE_LIMIT, type HandoffTarget } from '../../../shared/types.ts';
import { api, ApiError } from '../api.ts';
import { useHotkeys, useModalLock } from '../hotkeys.ts';
import { plural, t } from '../i18n.ts';
import { rolesLabel } from '../format.ts';
import { showToast } from '../toast.ts';
import { Icon } from './Icon.tsx';

function label(target: HandoffTarget) {
  const state = target.blocked ? t('недоступна') : target.busy ? t('в работе') : '';
  const shortId = target.id.replace(/^agterm:/, '').slice(0, 8);
  const side = target.pane === 'right' ? t('справа') : t('слева');
  const role = target.role && rolesLabel([target.role]);
  const tab = target.tab !== target.title ? target.tab : null;
  return [target.project, target.title, tab, side, role, target.agent, shortId, state].filter(Boolean).join(' · ');
}

export function HandoffForm({ cardId, quote, onDelivered, onClose }: {
  cardId: string;
  quote: string;
  onDelivered: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [targets, setTargets] = useState<HandoffTarget[] | null>(null);
  const [key, setKey] = useState('');
  const [editedTask, setEditedTask] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [draft, setDraft] = useState<{ task: string; generated: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState(false);
  const task = editedTask ?? draft?.task ?? '';
  const target = targets?.find((item) => item.key === key);
  const overLimit = Math.max(0, quote.length - HANDOFF_QUOTE_LIMIT);
  const ready = !!target && !target.blocked && !!task.trim() && !busy && !loadError && !overLimit;
  const needsDraft = !!targets?.length && editedTask === null && !draft && !overLimit;

  useEffect(() => {
    const box = dialog.current!;
    box.showModal();
    let closed = false;
    let timer: number;
    const load = async () => {
      try {
        const list = await api.handoffTargets(cardId);
        if (closed) return;
        setLoadError(false);
        setTargets(list);
      } catch {
        if (!closed) setLoadError(true);
      }
      if (!closed) timer = window.setTimeout(load, 5000);
    };
    void load();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      box.close();
    };
  }, [cardId]);

  useEffect(() => {
    if (!needsDraft) return;
    const controller = new AbortController();
    void api.handoffDraft(cardId, quote, controller.signal)
      .catch(() => ({ task: '', generated: false }))
      .then((result) => {
        if (!controller.signal.aborted) setDraft(result);
      });
    return () => controller.abort();
  }, [cardId, quote, needsDraft]);

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const sent = await api.handoff(cardId, key, task, note);
      if (!sent.delivered) {
        setError(sent.error || t('Не дошло до вкладки'));
        return;
      }
      onDelivered();
      showToast(t('Поручение отправлено в «{title}»', { title: target.title }));
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setBusy(false);
    }
  };

  useModalLock(true);
  useHotkeys([
    { keys: 'escape', run: () => !busy && onClose(), modal: true, typing: true },
    { keys: 'mod+enter', run: () => void submit(), modal: true, typing: true, once: true },
  ]);

  return (
    <dialog ref={dialog} className="lf-overlay handoff" aria-label={t('Передать поручение')} data-testid="handoff-dialog"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      onMouseDown={(e) => { if (!busy && e.target === e.currentTarget) onClose(); }}>
      <form className="lf" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="lf-head">
          <span className="lf-title">{t('Поручение другой сессии')}</span>
          <button type="button" className="lf-x" aria-label={t('Закрыть')} disabled={busy} onClick={onClose} tabIndex={-1}>×</button>
        </div>
        {!targets?.length ? (
          <div className="empty">{targets ? t('Других открытых сессий нет') : !loadError && t('Загрузка')}</div>
        ) : (
          <>
            <label>
              {t('Получатель')}
              <select autoFocus className="input" value={target ? key : ''} disabled={busy} data-testid="handoff-target"
                onChange={(e) => { setKey(e.target.value); setError(''); }}>
                <option value="" disabled>{t('Выбери сессию')}</option>
                {targets.map((item) => <option key={item.key} value={item.key} disabled={item.blocked}>{label(item)}</option>)}
              </select>
            </label>
            {key && (!target || target.blocked) && <span className="sent-err">{t('Сессия недоступна. Выбери другого получателя.')}</span>}
            {target?.busy && <span className="sub">{t('Агент занят. Сообщение поступит в текущий диалог сразу.')}</span>}
            {quote && <blockquote className="handoff-quote" data-testid="handoff-quote">{quote}</blockquote>}
            {overLimit > 0 && (
              <div role="alert" className="sent-err" data-testid="handoff-quote-limit">
                {t('Лимит цитаты — {limit} символов. Убери в чате ещё {extra} {unit}.', {
                  limit: HANDOFF_QUOTE_LIMIT, extra: overLimit, unit: plural(overLimit, 'символ', 'символа', 'символов'),
                })}
              </div>
            )}
            <label>
              {quote ? t('ТЗ по цитате') : t('ТЗ по последнему ответу агента')}
              <textarea className="input" rows={8} maxLength={5000} value={task} disabled={busy || overLimit > 0}
                placeholder={needsDraft ? t('Готовлю ТЗ. Можно написать вручную.') : t('Что нужно сделать?')}
                data-testid="handoff-task" onChange={(e) => setEditedTask(e.target.value)} />
            </label>
            {draft && !draft.generated && editedTask === null && <span className="sub">{draft.task ? t('Не удалось составить ТЗ. Проверь исходный текст перед отправкой.') : t('Не удалось выделить поручение. Напиши его вручную.')}</span>}
            <label>
              {t('Уточнение')}
              <textarea className="input" rows={2} maxLength={2000} value={note} disabled={busy || overLimit > 0}
                placeholder={t('Необязательно')} data-testid="handoff-note" onChange={(e) => setNote(e.target.value)} />
            </label>
          </>
        )}
        {loadError && <div role="alert" className="sent-err">{t('Не удалось загрузить сессии')}</div>}
        {error && <div role="alert" className="sent-err">{error}</div>}
        <div className="lf-foot">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('Отмена')}</button>
          <button type="submit" className="btn btn-primary" disabled={!ready} data-testid="handoff-send" aria-keyshortcuts="Meta+Enter Control+Enter">
            <Icon name="handoff" />
            {busy ? t('Отправляю') : t('Передать')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
