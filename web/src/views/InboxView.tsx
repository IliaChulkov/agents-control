import { ActionMenu } from '../components/ActionForm.tsx';
import { ChildAskForm } from '../components/ChildAskForm.tsx';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { AttentionReason, Card, CardDetail } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { CardSignals } from '../components/CardSignals.tsx';
import { ChatInput } from '../components/ChatInput.tsx';
import { DialogForm } from '../components/DialogForm.tsx';
import { HintBubble, useSuggestionHint } from '../components/HintBubble.tsx';
import { Md } from '../components/Md.tsx';
import { VoiceButton, useVoiceInput } from '../components/VoiceButton.tsx';
import { QuestionForm, focusQuestion } from '../components/QuestionForm.tsx';
import { ATTENTION_LABEL, ago, clock, plural, relTime, repoOf } from '../format.ts';
import { useNow } from '../hooks.ts';
import { t } from '../i18n.ts';
import { blurActive, clickByTestId, focusByTestId, isTyping, useHotkeys } from '../hotkeys.ts';
import { rememberSent } from '../inputHistory.ts';
import { upsertCard, useAppState } from '../store.ts';
import { showToast } from '../toast.ts';
import { isTouch } from '../viewport.ts';
import { TicketTitle } from '../components/TicketTitle.tsx';

const RANK: Record<AttentionReason, number> = { permission: 0, question: 1, plan: 2, blocked: 3, vote: 4, answered: 5 };

const HEAD: Record<AttentionReason, string> = {
  question: t('Агент спрашивает'),
  plan: t('Агент предлагает план'),
  permission: t('Агент просит разрешение'),
  blocked: t('Агент ждет в терминале'),
  vote: t('Ждет твоего голосования'),
  answered: t('Агент ответил'),
};

function byUrgency(a: Card, b: Card): number {
  return RANK[a.attention ?? 'answered'] - RANK[b.attention ?? 'answered'] || a.lastEventAt - b.lastEventAt || a.id.localeCompare(b.id);
}

const SWIPE_MS = 320;

function swipe(stage: HTMLElement, gone: HTMLElement, next: HTMLElement) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  gone.classList.add('inbox-ghost');
  gone.setAttribute('inert', '');
  gone.setAttribute('aria-hidden', 'true');
  stage.append(gone);
  const timing = { duration: SWIPE_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' };
  gone.animate([{ transform: 'translateX(0)', opacity: 1 }, { transform: 'translateX(-105%)', opacity: 0.4 }], timing).finished.finally(() => gone.remove());
  next.animate([{ transform: 'translateX(105%)' }, { transform: 'translateX(0)' }], timing);
}

function Reply({ card, onDone }: { card: Card; onDone: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voice = useVoiceInput({ inputRef, onChange: setText, onError: setError });
  const dialog = (card.attention === 'question' && !card.childAsk) || card.attention === 'plan' || card.attention === 'permission';
  const { hint, markUsed, suggestionFor } = useSuggestionHint(card, 'inbox-message-input', (h) => void send(h));

  const send = async (picked?: string) => {
    const value = picked ?? text.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      const m = await api.message(card.id, value, [], picked ? suggestionFor : undefined);
      if (m.delivered) {
        rememberSent(value);
        if (picked) markUsed(picked);
        else setText('');
        showToast(t('Отправлено в сессию'));
        onDone();
      } else setError(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      if (picked && suggestionFor && e instanceof ApiError && e.status === 409) {
        markUsed(picked);
        setError(t('Подсказка устарела'));
      } else setError(e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="inbox-reply"
      data-agent={card.agent}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label className="dside-title" htmlFor={inputId}>
        {t('Написать агенту')}
      </label>
      {dialog && <div className="dside-warn">{t('Агент сейчас в диалоге выбора, текст уйдет прямо в него')}</div>}
      <ChatInput id={inputId} inputRef={inputRef} source={{ card: card.id, agent: card.agent }} value={text} onChange={setText} onSend={() => void send()} testid="inbox-message-input" />
      <div className="dside-foot">
        {hint ? (
          <HintBubble hint={hint} busy={busy} onSend={(h) => void send(h)} testid="inbox-suggestion" />
        ) : (
          <span className="sub">{t('Enter отправить, Shift+Enter новая строка')}</span>
        )}
        <VoiceButton voice={voice} testid="inbox-voice" />
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !text.trim()} data-testid="inbox-message-send">
          {busy ? t('Отправляю') : t('Отправить')}
        </button>
      </div>
      {error && <div className="sent-err">{error}</div>}
    </form>
  );
}

export function InboxView() {
  const { cards, cardRev, loaded } = useAppState();
  const now = useNow();
  const navigate = useNavigate();
  const queue = useMemo(() => Object.values(cards).filter((c) => c.activity === 'attention' && !c.hidden).sort(byUrgency), [cards]);
  const [curId, setCurId] = useState<string | null>(null);
  const lastIndex = useRef(0);
  const [detail, setDetail] = useState<CardDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(0);

  const found = curId ? queue.findIndex((c) => c.id === curId) : -1;
  const cur = found >= 0 ? queue[found] : (queue[Math.min(lastIndex.current, queue.length - 1)] ?? null);
  const index = cur ? queue.indexOf(cur) : -1;

  useEffect(() => {
    if (found >= 0) {
      lastIndex.current = found;
      return;
    }
    if (curId != null) setDone((n) => n + 1);
    setCurId(cur?.id ?? null);
  }, [found, cur, curId]);

  const stageRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const shown = useRef<{ id: string; node: HTMLElement } | null>(null);
  const queueIds = useRef(new Set<string>());
  queueIds.current = new Set(queue.map((c) => c.id));
  useLayoutEffect(() => {
    const node = paneRef.current;
    const before = shown.current;
    shown.current = node && cur ? { id: cur.id, node } : null;
    if (!before || !node || !stageRef.current || before.node === node || queueIds.current.has(before.id)) return;
    swipe(stageRef.current, before.node, node);
  }, [cur?.id]);

  const curKey = cur?.id ?? null;
  const rev = curKey ? cardRev[curKey] || 0 : 0;
  useEffect(() => {
    if (!curKey) {
      setDetail(null);
      return;
    }
    let dead = false;
    setError(null);
    const timer = window.setTimeout(() => {
      api.card(curKey).then(
        (d) => !dead && setDetail(d),
        (e) => !dead && setError(e instanceof ApiError ? e.message : t('Не удалось загрузить карточку')),
      );
    }, 80);
    return () => {
      dead = true;
      window.clearTimeout(timer);
    };
  }, [curKey, rev]);

  const move = (d: number) => {
    if (!queue.length) return;
    const n = index < 0 ? 0 : (index + d + queue.length) % queue.length;
    setCurId(queue[n].id);
    blurActive();
  };
  const seen = () => {
    if (!cur) return;
    api.seen(cur.id).then(upsertCard, () => showToast(t('Не получилось отметить')));
  };
  const open = () => cur && navigate(`/cards/${encodeURIComponent(cur.id)}`);
  const focusTab = () => {
    if (!cur?.canMessage) return;
    api.focusTab(cur.id).then(
      (r) => !r.focused && showToast(r.error ? t('Не открылась: {error}', { error: r.error }) : t('Вкладка не открылась')),
      () => showToast(t('Не получилось открыть вкладку')),
    );
  };

  useHotkeys([
    { keys: 'j', run: () => move(1) },
    { keys: 'arrowdown', run: () => move(1) },
    { keys: 'k', run: () => move(-1) },
    { keys: 'arrowup', run: () => move(-1) },
    { keys: 'v', run: seen, when: cur?.attention === 'answered' },
    { keys: 'm', run: () => focusByTestId('inbox-message-input'), when: !!cur?.canMessage },
    { keys: '/', run: () => focusByTestId('inbox-message-input'), when: !!cur?.canMessage },
    { keys: 'a', run: focusQuestion, when: cur?.attention === 'question' },
    { keys: 'enter', run: (e) => !(e.target as HTMLElement | null)?.closest?.('[role="radio"], [role="checkbox"]') && open(), when: !!cur },
    { keys: 'o', run: open, when: !!cur },
    { keys: 'shift+o', run: focusTab, when: !!cur?.canMessage },
    { keys: 'i', run: () => cur && navigate(`/cards/${encodeURIComponent(cur.id)}/diff`), when: !!cur },
    { keys: 'r r', run: () => clickByTestId('inbox-review'), when: !!cur?.canMessage },
    { keys: 't', run: () => clickByTestId('inbox-test'), when: !!cur?.canMessage },
    {
      keys: 'escape',
      typing: true,
      run: () => (isTyping(document.activeElement) ? blurActive() : navigate('/')),
    },
  ]);

  if (!cur) {
    return (
      <div className="inbox inbox-empty" data-testid="inbox">
        <div className="empty empty-big" data-testid="inbox-empty">
          {!loaded
            ? t('Загрузка')
            : done > 0
              ? t('Очередь разобрана: {n} {cards}. Никто не ждет', { n: done, cards: plural(done, 'карточка', 'карточки', 'карточек') })
              : t('Никто не ждет. Когда агент спросит или ответит, карточка появится здесь')}
          <div>
            <Link to="/" className="linkbtn">
              {t('На доску')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const fresh = detail && detail.id === cur.id ? detail : null;
  const last = fresh?.lastMessage ?? null;
  const reason = cur.attention ?? 'answered';
  const openVotes = (fresh?.votes ?? []).filter((v) => v.status === 'open');

  return (
    <div className="inbox" data-testid="inbox">
      <aside className="inbox-list" aria-label={t('Очередь')}>
        <div className="inbox-count" data-testid="inbox-count">
          <b>{queue.length}</b> {plural(queue.length, 'ждет тебя', 'ждут тебя', 'ждут тебя')}
          {done > 0 && <span className="sub">{t(', разобрано {done}', { done })}</span>}
        </div>
        {queue.map((c) => (
          <button key={c.id} type="button" className={c.id === cur.id ? 'inbox-row is-current' : 'inbox-row'} onClick={() => setCurId(c.id)} data-testid={`inbox-row-${c.id}`}>
            <span className="inbox-row-top">
              <span className="kc-reason">{ATTENTION_LABEL[c.attention ?? 'answered']}</span>
              <span className="kc-repo">{repoOf(c)}</span>
              <span className="kc-time" title={clock(c.lastEventAt)}>
                {relTime(c.lastEventAt, now)}
              </span>
            </span>
            <span className="inbox-row-title">{c.ask ?? <TicketTitle title={c.title} />}</span>
            {c.ask && (
              <span className="inbox-row-sub">
                <TicketTitle title={c.title} />
              </span>
            )}
          </button>
        ))}
      </aside>

      <div className="inbox-stage" ref={stageRef}>
        <section key={cur.id} ref={paneRef} className="inbox-pane" data-testid="inbox-pane">
          <header className="inbox-head">
            <div className="inbox-where">
              <span className="kc-reason">{HEAD[reason]}</span>
              <span className="kc-repo">{repoOf(cur)}</span>
              {cur.branch && <span className="kc-branch">{cur.branch}</span>}
              <span className="sub" title={clock(cur.lastEventAt)}>
                {ago(cur.lastEventAt, now)}
              </span>
              <CardSignals card={cur} now={now} />
            </div>
            <h1 className="inbox-title">
              {cur.emoji && <span aria-hidden="true">{cur.emoji} </span>}
              <Link to={`/cards/${encodeURIComponent(cur.id)}`} data-testid="inbox-card-link">
                {cur.title}
              </Link>
            </h1>
            {cur.prompt && !cur.prompt.startsWith('/') && (
              <div className="inbox-prompt" title={cur.prompt}>
                <span className="sub">{t('Ты просил:')}</span> {cur.prompt}
              </div>
            )}
          </header>

          <div className="inbox-body" data-testid="inbox-body">
            {cur.dialog ? (
              <DialogForm cardId={cur.id} dialog={cur.dialog} />
            ) : cur.childAsk && reason === 'question' ? (
              <ChildAskForm key={cur.childAsk.id} ask={cur.childAsk} />
            ) : reason === 'vote' ? (
              <div className="inbox-votes">
                {openVotes.map((v) => (
                  <Link key={v.id} to={`/votes/${encodeURIComponent(v.id)}`} className="vrow vrow-open" data-testid={`inbox-vote-${v.id}`}>
                    <span className="vrow-main">
                      <span className="vrow-title">{v.title}</span>
                      <span className="vrow-sub">
                        <span>{t('{n} пунктов', { n: v.items })}</span>
                      </span>
                    </span>
                    <span className="btn btn-primary btn-sm">{t('Голосовать')}</span>
                  </Link>
                ))}
                {fresh && openVotes.length === 0 && <div className="empty">{t('Голосование у служебного агента, открой карточку')}</div>}
              </div>
            ) : last?.kind === 'question' && last.questions?.length && cur.canMessage ? (
              <QuestionForm cardId={cur.id} at={last.at} questions={last.questions} onSent={() => undefined} />
            ) : last ? (
              <div className="inbox-msg" data-testid="inbox-message">
                <Md text={last.text} />
              </div>
            ) : (
              <div className="empty">{error ?? (fresh ? t('Агент ничего не написал, открой его вкладку') : t('Загрузка'))}</div>
            )}
          </div>

          {cur.canMessage ? <Reply key={cur.id} card={cur} onDone={() => undefined} /> : <div className="empty dside-off">{t('Сессия не открыта во вкладке agterm, написать в нее отсюда нельзя')}</div>}

          <footer className="inbox-foot">
            {reason === 'answered' && (
              <button type="button" className="btn btn-sm btn-primary" onClick={seen} title={t('Убрать из очереди (V)')} aria-keyshortcuts="v" data-testid="inbox-seen">
                {t('Видел')}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => move(1)} disabled={queue.length < 2} title={t('Следующая карточка (J)')} aria-keyshortcuts="j" data-testid="inbox-next">
              {t('Дальше')}
            </button>
            <button type="button" className="btn btn-sm" onClick={open} title={t('Открыть карточку (Enter)')} data-testid="inbox-open">
              {t('Карточка')}
            </button>
            <Link to={`/cards/${encodeURIComponent(cur.id)}/diff`} className="btn btn-sm" title={t('Дифф сессии (I)')} data-testid="inbox-diff">
              {t('Дифф')}
            </Link>
            {cur.canMessage && (
              <>
                <ActionMenu cardId={cur.id} agent={cur.agent} kind="review" label={t('Ревью')} keys="r r" testid="inbox-review" />
                <ActionMenu cardId={cur.id} agent={cur.agent} kind="test" label={t('Тест')} keys="t" testid="inbox-test" />
              </>
            )}
            {cur.canMessage && !isTouch() && (
              <button type="button" className="btn btn-sm" onClick={focusTab} title={t('Перейти во вкладку agterm (Shift+O)')} data-testid="inbox-focus">
                {t('В чат')}
              </button>
            )}
            <span className="sub inbox-pos">
              {t('{n} из {total}', { n: index + 1, total: queue.length })}
            </span>
          </footer>
        </section>
      </div>
    </div>
  );
}
