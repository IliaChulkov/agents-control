import { t } from '../i18n.ts';
import { useEffect, useRef, type Ref } from 'react';
import type { Card, CardLastMessage, CardMessageKind, SentMessage } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { ago, clock, relTime } from '../format.ts';
import { MessageForm, type MessageDraft } from './MessageForm.tsx';
import { SentImages } from './ImageAttach.tsx';
import { useNow, useScreenPoll } from '../hooks.ts';
import { Md } from './Md.tsx';
import { QuestionForm } from './QuestionForm.tsx';
import { DialogForm } from './DialogForm.tsx';
import { SpeechProvider } from './Speech.tsx';
import { AgentMessage } from './AgentMessage.tsx';
import { Chat } from './Chat.tsx';
import { ChatResizer } from './ChatResizer.tsx';
import { Icon } from './Icon.tsx';
import type { ChatLayout } from '../chatLayout.ts';

const QUEUE_STALE_MS = 2 * 60 * 1000;

const KIND_LABEL: Record<CardMessageKind, string> = {
  answer: t('Последний ответ агента'),
  question: t('Агент спрашивает'),
  plan: t('Агент предлагает план'),
  permission: t('Агент просит разрешение'),
};

function taskText(text: string): string {
  const image = ` ${t('[картинка]')}`;
  return text.replace(/\s*\((?:скриншоты?|screenshots?), [^:()]+:[^)]*\)\s*$/, image).trim(); // i18n-ok
}

function currentWork(card: Card, last: CardLastMessage | null, sent: SentMessage[]) {
  if (card.activity === 'ended') return null;
  if (last && last.kind !== 'answer') return null;
  const stoppedAt = card.stoppedAt ?? 0;
  const promptAt = card.promptAt ?? 0;
  const queued = sent.find((m) => m.delivered && m.createdAt > Math.max(stoppedAt, promptAt, card.agent === 'claude' ? 0 : (last?.at ?? 0)) + 1000);
  if (queued) {
    const text = queued.text || t('[картинка]');
    if (card.agent !== 'claude') return card.busy ? { text, since: queued.createdAt, queued: false } : null;
    if (card.busy || Date.now() - queued.createdAt < QUEUE_STALE_MS) return { text, since: queued.createdAt, queued: true };
  }
  if (card.prompt && promptAt > stoppedAt && card.activity !== 'idle') return { text: taskText(card.prompt), since: promptAt, queued: false };
  return null;
}

function TabScreen({ cardId }: { cardId: string }) {
  const text = useScreenPoll(() => api.screen(cardId), 3000, [cardId]);

  return (
    <section className="dside-last" data-testid="card-screen">
      <div className="dside-head">
        <span className="dside-title">{t('Экран вкладки')}</span>
      </div>
      <div className="sub">{t('Агент еще не подключился к доске. Если вкладка что то спрашивает, ответь из формы ниже')}</div>
      <pre className="dside-screen">{text == null ? t('загружаю') : text || t('пусто')}</pre>
    </section>
  );
}

export function SessionSide({
  card,
  draftRef,
  last,
  sent,
  now,
  onSent,
  layout,
}: {
  card: Card & { chat?: boolean; chatThread?: string };
  draftRef: Ref<MessageDraft>;
  last: CardLastMessage | null;
  sent: SentMessage[];
  now: number;
  onSent: (m: SentMessage) => void;
  layout: ChatLayout;
}) {
  const quote = useRef<(line: string) => void>(null);
  const onQuote = card.canMessage ? (line: string) => quote.current?.(line) : undefined;
  const msgRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    msgRef.current?.scrollTo({ top: 0 });
  }, [last?.text]);

  const work = currentWork(card, last, sent);
  const tick = useNow(5000);
  const liveNow = Math.max(now, tick);

  return (
    <aside className="dside" data-testid="card-side">
      <ChatResizer layout={layout} />
      <div className="dside-bar">
        <span className="dside-bar-title">{card.chat ? t('Диалог') : t('Сообщения')}</span>
        <span className="dside-bar-btns">
          <button
            type="button"
            className="icon-btn"
            onClick={layout.toggleWide}
            title={layout.wide ? t('Вернуть карточку слева (W)') : t('Свернуть карточку: чат на всю ширину, кнопки в полосе сверху (W)')}
            aria-label={layout.wide ? t('Вернуть карточку') : t('Чат на всю ширину')}
            aria-pressed={layout.wide}
            aria-keyshortcuts="w"
            data-testid="chat-wide"
          >
            <Icon name={layout.wide ? 'unwide' : 'wide'} />
          </button>
          {!layout.wide && (
            <button type="button" className="icon-btn" onClick={layout.toggle} title={t('Свернуть чат, карточка займет всю ширину')} aria-label={t('Свернуть панель чата')} data-testid="chat-collapse">
              <Icon name="chevron" />
            </button>
          )}
        </span>
      </div>
      <SpeechProvider key={card.id}>
        {card.chat ? (
          <Chat key={card.chatThread ?? card.id} card={card} last={last} sent={sent} onSent={onSent} onQuote={onQuote} />
        ) : card.dialog ? (
          <section className="dside-last">
            <DialogForm cardId={card.id} dialog={card.dialog} />
          </section>
        ) : card.id.startsWith('agterm:') && card.canMessage && !last ? (
          <TabScreen cardId={card.id} />
        ) : work ? (
          <section className="dside-last" data-testid="card-working">
            <div className="dside-head">
              <span className="dside-title is-run">
                <span className="adot adot-running" />
                {work.queued ? (card.busy ? t('Агент доделывает прошлое, твое сообщение в очереди') : t('Отправлено, ждем агента')) : t('Агент работает')}
              </span>
              <span className="sub nowrap" title={clock(work.since)}>
                {relTime(work.since, liveNow)}
              </span>
            </div>
            <div className="dside-task" title={work.text}>
              {work.text}
            </div>
            {!work.queued && card.agent === 'claude' && (
              <div className="dside-step" data-testid="card-step">
                {card.step ? (
                  <>
                    <span className="dside-step-text">{card.step}</span>
                    {card.stepAt && <span className="sub nowrap">{ago(card.stepAt, liveNow)}</span>}
                  </>
                ) : (
                  <span className="sub">{t('думает')}</span>
                )}
              </div>
            )}
            {last && (
              <details className="dside-prev">
                <summary>
                  {last.at ? t('Предыдущее сообщение агента, {ago}', { ago: ago(last.at, now) }) : t('Предыдущее сообщение агента')}
                </summary>
                <div className="dside-msg">
                  <AgentMessage text={last.kind === 'permission' ? undefined : last.text}>
                    <Md text={last.text} onQuote={onQuote} />
                  </AgentMessage>
                </div>
              </details>
            )}
          </section>
        ) : last?.kind === 'question' && last.questions?.length && card.canMessage ? (
          <section className="dside-last">
            <div className="dside-head">
              <span className="dside-title is-attn">{KIND_LABEL.question}</span>
              {last.at && (
                <span className="sub" title={clock(last.at)}>
                  {ago(last.at, now)}
                </span>
              )}
            </div>
            <div className="dside-msg">
              <QuestionForm cardId={card.id} at={last.at} questions={last.questions} onSent={onSent} />
            </div>
          </section>
        ) : (
        <section className="dside-last">
          <div className="dside-head">
            <span className={last && last.kind !== 'answer' ? 'dside-title is-attn' : 'dside-title'}>{last ? KIND_LABEL[last.kind] : t('Сообщения агента')}</span>
            {last?.at && (
              <span className="sub" title={clock(last.at)}>
                {ago(last.at, now)}
              </span>
            )}
          </div>
          <div className="dside-msg" ref={msgRef} data-testid="card-last-message">
            {last ? (
              <AgentMessage text={last.kind === 'permission' ? undefined : last.text}>
                <Md text={last.text} onQuote={onQuote} />
              </AgentMessage>
            ) : <div className="empty">{t('Агент пока ничего не написал')}</div>}
          </div>
        </section>
        )}

        {!card.chat && sent.length > 0 && (
          <section className="dside-sent" data-testid="card-sent">
            <div className="dside-title">{t('Ты писал')}</div>
            {sent
              .slice(0, 3)
              .reverse()
              .map((m) => (
                <div key={m.id} className={m.delivered ? 'sent-row' : 'sent-row is-err'} title={m.error ?? clock(m.createdAt)}>
                  <span className="sent-text">{m.text}</span>
                  <SentImages ids={m.images ?? []} />
                  <span className="sub nowrap">{m.delivered ? ago(m.createdAt, now) : t('не дошло')}</span>
                </div>
              ))}
          </section>
        )}
      </SpeechProvider>
      <MessageForm ref={quote} draftRef={draftRef} key={card.id} card={card} scope="card" onSent={onSent} />
    </aside>
  );
}
