import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ReviewRound, ReviewThread } from '../../../shared/types.ts';
import { MARK_CLASS, MARK_FILE_LABEL, MARK_LABEL, roundSummary, threadWhere } from './threads.ts';
import { t } from '../i18n.ts';

export interface ThreadActions {
  canReply: boolean;
  onReply: (t: ReviewThread, text: string) => Promise<boolean>;
  onClose: (t: ReviewThread) => void;
  onAsk?: (path: string, span: { from: number; to: number }, code: string, text: string) => Promise<boolean>;
}

function ReplyBox({ placeholder, initial = '', submit, onCancel, label, testId }: { placeholder: string; initial?: string; submit: (text: string) => Promise<boolean>; onCancel: () => void; label: string; testId: string }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await submit(text.trim()).catch(() => false);
    setBusy(false);
    if (ok) onCancel();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      void send();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <div className="dv-reply-box" onClick={(e) => e.stopPropagation()}>
      <textarea ref={ref} className="input" rows={2} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} data-testid={`${testId}-input`} />
      <div className="dv-reply-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={!text.trim() || busy} onClick={() => void send()} title="⌘Enter" data-testid={`${testId}-send`}>
          {busy ? t('Отправляю') : label}
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          {t('Отмена')}
        </button>
      </div>
    </div>
  );
}

export function ThreadView({ t: th, actions, where = false }: { t: ReviewThread; actions: ThreadActions; where?: boolean }) {
  const [replying, setReplying] = useState(false);
  const mark = th.mark ? (th.line == null ? MARK_FILE_LABEL : MARK_LABEL)[th.mark] : null;
  return (
    <div className={`dv-thread dv-thread-${th.kind}`} onClick={(e) => e.stopPropagation()} data-testid="diff-thread">
      <div className="dv-thread-head">
        <span className="dv-thread-tag">{th.kind === 'question' ? t('вопрос {ref}', { ref: th.ref }) : t('раунд {round}, №{n}', { round: String(th.round), n: String(th.n) })}</span>
        {mark && th.mark && <span className={`tpill dv-pill ${MARK_CLASS[th.mark]}`} data-testid="diff-thread-mark">{mark}</span>}
        {where && <code className="dv-thread-where">{threadWhere(th)}</code>}
        <button type="button" className="linkbtn dv-thread-close" onClick={() => actions.onClose(th)} title={t('Спрятать тред из диффа')} data-testid="diff-thread-close">
          {t('закрыть')}
        </button>
      </div>
      <div className="dv-thread-text">{th.text}</div>
      {th.suggestion != null && <div className="dv-thread-sub">{th.suggestion ? t('с предложенной правкой') : t('предложил удалить строки')}</div>}
      {th.replies.map((r) => (
        <div key={r.id} className={`dv-reply dv-reply-${r.author}`} data-testid="diff-thread-reply">
          <span className="dv-reply-who">{r.author === 'agent' ? t('агент') : t('ты')}</span>
          <span className="dv-reply-text">{r.text}</span>
        </div>
      ))}
      {replying ? (
        <ReplyBox placeholder={t('Ответ уйдет агенту сообщением')} submit={(text) => actions.onReply(th, text)} onCancel={() => setReplying(false)} label={t('Ответить')} testId="diff-thread-reply" />
      ) : (
        actions.canReply && (
          <button type="button" className="linkbtn" onClick={() => setReplying(true)} data-testid="diff-thread-answer">
            {t('ответить')}
          </button>
        )
      )}
    </div>
  );
}

export const ASK_DEFAULT = t('Зачем это изменение?');

export function AskBox({ submit, onCancel }: { submit: (text: string) => Promise<boolean>; onCancel: () => void }) {
  return (
    <div className="dv-thread dv-thread-ask" onClick={(e) => e.stopPropagation()}>
      <div className="dv-thread-head">
        <span className="dv-thread-tag">{t('Вопрос агенту про этот кусок. Код куска уйдет вместе с вопросом')}</span>
      </div>
      <ReplyBox placeholder={ASK_DEFAULT} initial={ASK_DEFAULT} submit={submit} onCancel={onCancel} label={t('Спросить')} testId="diff-ask" />
    </div>
  );
}

export function RoundSummary({ round, since, onSince, onCloseRound }: { round: ReviewRound; since: number | null; onSince: (n: number | null) => void; onCloseRound: (n: number) => void }) {
  const open = round.threads.some((t) => !t.closed);
  return (
    <div className="dv-rounds" data-testid="diff-rounds">
      <span className="dv-rounds-line" data-testid="diff-round-summary">
        {roundSummary(round)}
      </span>
      <div className="dv-rounds-actions">
        {round.since && (
          <button type="button" className={since === round.n ? 'fchip is-on' : 'fchip'} aria-pressed={since === round.n} onClick={() => onSince(since === round.n ? null : round.n)} title={t('Дифф только правок агента после отправки этого раунда')} data-testid="diff-since">
            {t('что поменялось с прошлого ревью')}
          </button>
        )}
        {open && (
          <button type="button" className="linkbtn" onClick={() => onCloseRound(round.n)} title={t('Спрятать из диффа все замечания раунда')} data-testid="diff-round-close">
            {t('закрыть раунд')}
          </button>
        )}
      </div>
    </div>
  );
}
