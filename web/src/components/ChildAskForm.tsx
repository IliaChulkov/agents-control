import { t } from '../i18n.ts';
import { useState } from 'react';
import type { ChildAsk } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { clock } from '../format.ts';
import { showToast } from '../toast.ts';
import { Md } from './Md.tsx';

export function ChildAskForm({ ask }: { ask: ChildAsk }) {
  const [pick, setPick] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = pick !== null || text.trim() !== '';

  const send = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.childAnswer(ask.id, text.trim() ? { answer: text.trim() } : { pick: pick! });
      showToast(ask.taskExtId ? t('Ответ ушел подзадаче {id}', { id: ask.taskExtId }) : t('Ответ ушел подзадаче'));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="aq child-ask"
      data-testid="child-ask"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void send();
        }
      }}
    >
      <div className="aq-item">
        <div className="aq-q">
          <span className="vtag">{ask.taskExtId ? t('подзадача {id}', { id: ask.taskExtId }) : t('подзадача')}</span>
          {ask.taskTitle && <span className="sub">{ask.taskTitle}</span>}
          <span className="sub" title={clock(ask.askedAt)}>
            {ask.note ? t('родитель: {note}', { note: ask.note }) : t('родитель передал вопрос тебе')}
          </span>
        </div>
        <Md text={ask.text} />
        {ask.options.length > 0 && (
          <div className="vchoices aq-options" role="radiogroup">
            {ask.options.map((o, i) => (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={pick === i}
                className={pick === i ? 'vchoice aq-row is-picked' : 'vchoice aq-row'}
                onClick={() => setPick(pick === i ? null : i)}
                data-testid={`child-ask-option-${i}`}
              >
                <div className="aq-label">
                  <span className="aq-n">{i + 1}</span>
                  <span className="aq-text">{o}</span>
                </div>
              </button>
            ))}
          </div>
        )}
        <textarea className="input aq-own" rows={2} placeholder={ask.options.length ? t('Или свой ответ') : t('Ответ подзадаче')} value={text} onChange={(e) => setText(e.target.value)} data-testid="child-ask-text" />
      </div>
      <div className="dside-foot">
        <span className="sub">{t('⌘Enter ответить. Ответ уйдет во вкладку подзадачи')}</span>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !ready} onClick={() => void send()} data-testid="child-ask-send">
          {t('Ответить')}
        </button>
      </div>
      {error && <div className="sent-err">{error}</div>}
    </div>
  );
}
