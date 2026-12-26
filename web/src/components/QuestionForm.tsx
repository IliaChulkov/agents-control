import { t } from '../i18n.ts';
import { useEffect, useState } from 'react';
import type { AgentQuestion, QuestionAnswer, SentMessage } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { showToast } from '../toast.ts';
import { spokenQuestion } from '../speech.ts';
import { SpeechButton } from './Speech.tsx';
import { Md } from './Md.tsx';

type Draft = { picks: number[]; text: string };

export function focusQuestion() {
  const items = [...document.querySelectorAll<HTMLElement>('[data-testid="card-question"] .aq-item')];
  if (!items.length) {
    showToast(t('Сейчас агент ни о чем не спрашивает'));
    return;
  }
  const current = items.findIndex((el) => el.contains(document.activeElement));
  const item = items[(current + 1) % items.length];
  const target = item.querySelector<HTMLElement>('.vchoice[aria-checked="true"]') ?? item.querySelector<HTMLElement>('.vchoice') ?? item.querySelector<HTMLElement>('input');
  item.scrollIntoView({ block: 'center' });
  target?.focus({ preventScroll: true });
}

function conflictText(e: ApiError): string {
  if (e.status !== 409) return e.message;
  if (e.message.includes('no longer waiting')) return t('Агент уже не ждет этот ответ, обнови карточку');
  if (e.message.includes('dialog is not open')) return t('Не вижу диалог вопроса во вкладке agterm. Ответь там или обнови карточку');
  if (e.message.includes('already being sent')) return t('Ответ уже отправляется');
  if (e.message.includes('not reachable')) return t('Вкладка агента недоступна в agterm');
  return e.message;
}

const empty = (questions: AgentQuestion[]): Draft[] => questions.map(() => ({ picks: [], text: '' }));

function ready(d: Draft): boolean {
  return d.picks.length > 0 || d.text.trim() !== '';
}

export function QuestionForm({
  cardId,
  at,
  questions,
  onSent,
}: {
  cardId: string;
  at: number | null;
  questions: AgentQuestion[];
  onSent: (m: SentMessage) => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() => empty(questions));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sig = JSON.stringify(questions);
  useEffect(() => {
    setDrafts(empty(JSON.parse(sig) as AgentQuestion[]));
    setError(null);
  }, [cardId, at, sig]);

  const edit = (i: number, next: (d: Draft) => Draft) => setDrafts((all) => all.map((d, n) => (n === i ? next(d) : d)));

  const pick = (i: number, p: number) =>
    edit(i, (d) => {
      if (!questions[i].multiSelect) return { picks: d.picks[0] === p ? [] : [p], text: '' };
      return { picks: d.picks.includes(p) ? d.picks.filter((x) => x !== p) : [...d.picks, p], text: '' };
    });

  const send = async () => {
    if (busy || !drafts.every(ready)) return;
    setBusy(true);
    setError(null);
    const answers: QuestionAnswer[] = drafts.map((d) => (d.text.trim() ? { text: d.text.trim() } : { picks: d.picks }));
    try {
      const m = await api.answerQuestion(cardId, { at, answers });
      onSent(m);
      if (m.delivered) showToast(t('Ответ отправлен агенту'));
      else setError(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      setError(e instanceof ApiError ? conflictText(e) : t('Не удалось отправить'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="aq"
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        if (drafts.every(ready)) void send();
        else setError(t('Выбери ответ на каждый вопрос'));
      }}
      data-testid="card-question"
    >
      {questions.map((q, i) => (
        <div key={i} className="aq-item" data-testid={`card-question-${i}`}>
          <div className="aq-q">
            <SpeechButton text={spokenQuestion(q)} />
            {q.header && <span className="vtag">{q.header}</span>}
            <Md text={q.question} />
            {q.multiSelect && <span className="sub">{t('можно несколько')}</span>}
          </div>
          <div className="vchoices aq-options">
            {q.options.map((o, p) => {
              const picked = drafts[i]?.picks.includes(p) ?? false;
              return (
                <div
                  key={p}
                  className={['vchoice', o.preview ? '' : 'aq-row', picked ? 'is-picked' : ''].filter(Boolean).join(' ')}
                  role={q.multiSelect ? 'checkbox' : 'radio'}
                  aria-checked={picked}
                  tabIndex={0}
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest('a')) pick(i, p);
                  }}
                  onKeyDown={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      pick(i, p);
                    }
                  }}
                  data-testid={`card-question-${i}-option-${p}`}
                >
                  <div className="aq-label">
                    <span className="aq-n">{p + 1}</span>
                    <span className="aq-text">
                      <b>{o.label}</b>
                      {o.description && (
                        <span className="aq-desc">
                          <Md text={o.description} />
                        </span>
                      )}
                    </span>
                  </div>
                  {o.preview && (
                    <div className="vchoice-body">
                      <Md text={o.preview} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {!q.multiSelect && !q.options.some((o) => o.preview) && (
            <input
              className="input aq-own"
              enterKeyHint="send"
              placeholder={t('Или свой ответ')}
              value={drafts[i]?.text ?? ''}
              onChange={(e) => edit(i, () => ({ picks: [], text: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              data-testid={`card-question-${i}-own`}
            />
          )}
        </div>
      ))}
      <div className="dside-foot">
        <span className="sub">{t('A следующий вопрос, ⌘Enter ответить. Ответ уйдет в диалог агента, как будто ты выбрал его в терминале. Не хочешь отвечать - напиши в чат: вопрос закроется, сообщение уйдет агенту')}</span>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !drafts.every(ready)} onClick={() => void send()} data-testid="card-question-send">
          {busy ? t('Отправляю') : t('Ответить')}
        </button>
      </div>
      {error && <div className="sent-err">{error}</div>}
    </div>
  );
}
