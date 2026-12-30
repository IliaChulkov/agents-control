import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react';
import type { Card, QueuedMessage, SentMessage } from '../../../shared/types.ts';
import { isFolderTrust } from '../../../shared/dialog.ts';
import { ApiError, api } from '../api.ts';
import { t } from '../i18n.ts';
import { appendQuote, splitQuotes } from '../chatTurns.ts';
import { inputHistory, rememberSent } from '../inputHistory.ts';
import { showToast } from '../toast.ts';
import { isMobile, MOBILE } from '../viewport.ts';
import { MessageQueue } from './MessageQueue.tsx';
import { ChatInput } from './ChatInput.tsx';
import { HintBubble, useSuggestionHint } from './HintBubble.tsx';
import { Icon } from './Icon.tsx';
import { AttachButton, AttachStrip, useImageAttach } from './ImageAttach.tsx';
import { VoiceButton, useVoiceInput } from './VoiceButton.tsx';

const DRAFT_KEY = 'agc:draft:';

function readDraft(id: string): string {
  try {
    return localStorage.getItem(DRAFT_KEY + id) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(id: string, text: string) {
  try {
    if (text) localStorage.setItem(DRAFT_KEY + id, text);
    else localStorage.removeItem(DRAFT_KEY + id);
  } catch {
    return;
  }
}

export type MessageDraft = { cardId: string; text: string; replace: (value: string) => void };

export function captureQuotes(cardId: string, draft: RefObject<MessageDraft | null>) {
  const original = draft.current?.cardId === cardId ? draft.current.text : readDraft(cardId);
  const { quote } = splitQuotes(original);
  return {
    cardId, quote,
    consume() {
      if (!quote) return;
      if (draft.current?.cardId === cardId) {
        const current = splitQuotes(draft.current.text);
        if (current.quote === quote) draft.current.replace(current.rest);
      }
      const stored = splitQuotes(readDraft(cardId));
      if (stored.quote === quote) writeDraft(cardId, stored.rest);
    },
  };
}

function whyNot(card: Card): string {
  if (card.activity === 'ended') return t('Сессия завершена, написать в нее нельзя');
  return t('Сессия не открыта во вкладке agterm, написать в нее отсюда нельзя');
}

export function MessageForm({ card, scope, onSent, ref, draftRef }: {
  ref: Ref<(line: string) => void>;
  draftRef?: Ref<MessageDraft>;
  card: Card;
  scope: 'card' | 'inbox';
  onSent?: (message: SentMessage) => void;
}) {
  const [updated, setUpdated] = useState<{ base: Card['queue']; items: QueuedMessage[] } | null>(null);
  const base = card.queue;
  const updateQueue = (items: QueuedMessage[]) => setUpdated({ base, items });
  if (updated && updated.base === base) card = { ...card, queue: updated.items };
  const inbox = scope === 'inbox';
  const [text, setText] = useState(() => inbox ? '' : readDraft(card.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(isMobile);
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const att = useImageAttach();
  const inputTestId = `${scope}-message-input`;
  const { hint, markUsed, suggestionFor } = useSuggestionHint(card, inputTestId, (h) => void send(h));

  useEffect(() => {
    const media = window.matchMedia(MOBILE);
    const sync = () => {
      setMobile(media.matches);
      if (!media.matches) setCollapsed(false);
    };
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  const change = (v: string) => {
    setText(v);
    if (!inbox) writeDraft(card.id, v);
  };
  const focusQuote = useRef(false);
  useImperativeHandle(draftRef, () => ({ cardId: card.id, text, replace: setText }), [card.id, text]);
  useImperativeHandle(ref, () => (line: string) => {
    if (busy || !card.canMessage) return;
    inputHistory().reset();
    focusQuote.current = true;
    setCollapsed(false);
    change(appendQuote(text, line));
  });

  useLayoutEffect(() => {
    if (!focusQuote.current) return;
    focusQuote.current = false;
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(text.length, text.length);
    input.scrollTop = input.scrollHeight;
  }, [text]);

  const trust = card.agent === 'claude' && isFolderTrust(card.dialog);
  const voice = useVoiceInput({ inputRef, onChange: change, onError: setError, hotkey: card.canMessage && !collapsed && !trust });

  if (trust) return null;

  const allowHint = !mobile || (!text && !att.items.length && voice.state === 'idle');

  const send = async (picked?: string, now = false) => {
    if (picked && !allowHint) return;
    const value = picked ?? text.trim();
    if (collapsed || (!value && !att.ids.length) || busy) return;
    if (!picked && att.pending) {
      setError(t('Картинка еще загружается, секунду'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const m = await api.compose(card.id, value, picked ? [] : att.ids, now || picked || card.waitingForInput ? 'now' : 'auto', picked ? suggestionFor : undefined);
      if ('queued' in m) updateQueue(m.queue);
      if ('queued' in m || m.delivered) {
        rememberSent(value);
        inputRef.current?.blur();
        if (picked) markUsed(picked);
        else {
          if (mobile && hint) markUsed(hint);
          change('');
          att.clear();
        }
        showToast('queued' in m ? t('Добавлено в очередь') : t('Отправлено в сессию'));
      } else {
        setError(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
      }
      if (!('queued' in m)) onSent?.(m);
    } catch (e) {
      if (picked && suggestionFor && e instanceof ApiError && e.status === 409) {
        markUsed(picked);
        setError(t('Подсказка устарела'));
      } else setError(e instanceof ApiError && e.status === 409 && !inbox && !card.canMessage ? whyNot(card) : e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setBusy(false);
    }
  };

  const dialog = card.waitingForInput || (card.attention === 'question' && (!inbox || !card.childAsk)) || card.attention === 'plan' || card.attention === 'permission';
  const queueing = !!card.queue && !card.waitingForInput && (card.busy || card.pipeline?.status === 'running' || card.queue.length > 0);
  const disabled = busy || att.pending || (!text.trim() && !att.ids.length);
  const toggleLabel = collapsed ? t('Развернуть поле ввода') : t('Свернуть поле ввода');

  return (
    <form
      className={`message-form${att.dragging ? ' is-drop' : ''}${collapsed && card.canMessage ? ' is-collapsed' : ''}`}
      {...(card.canMessage && !collapsed ? att.dropProps : {})}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      data-testid={`${scope}-message-form`}
      data-agent={card.agent}
      aria-busy={busy}
    >
      <label className="dside-title" htmlFor={inputId}>
        {inbox ? t('Написать агенту') : t('Написать в сессию')}
      </label>
      <MessageQueue card={card} onChange={updateQueue} />
      {card.canMessage ? (
        <>
          {dialog && <div className="dside-warn">{t('Агент сейчас в диалоге выбора, текст уйдет прямо в него')}</div>}
          <ChatInput id={inputId} inputRef={inputRef} source={{ card: card.id, agent: card.agent }} value={text} onChange={change} onSend={() => void send()} onPaste={att.onPaste} testid={inputTestId} />
          <AttachStrip items={att.items} onRemove={att.remove} testid={`${scope}-message-images`} />
          {att.hint && <div className="sub">{att.hint}</div>}
          <div className="dside-foot">
            {hint && allowHint ? (
              <HintBubble hint={hint} busy={busy} onSend={(h) => void send(h)} testid={`${scope}-suggestion`} />
            ) : (
              <span className="sub">
                {queueing ? t('Enter в очередь, Shift+Enter новая строка') : t('Enter отправить, Shift+Enter новая строка, ↑ прошлое сообщение, ⌘V вставит скриншот')}
              </span>
            )}
            <AttachButton onFiles={att.add} testid={`${scope}-message-attach`} />
            <VoiceButton voice={voice} testid={`${scope}-voice`} />
            {voice.state === 'idle' && (
              <button
                type="button"
                className="icon-btn message-toggle"
                aria-label={toggleLabel}
                aria-expanded={!collapsed}
                aria-controls={inputId}
                title={toggleLabel}
                onClick={() => {
                  inputRef.current?.blur();
                  setCollapsed(!collapsed);
                }}
                data-testid={`${scope}-message-toggle`}
              >
                <Icon name="chevron" />
                {collapsed && toggleLabel}
              </button>
            )}
            {queueing && (
              <button type="button" className="btn btn-sm mq-now" title={t('Отправить сейчас')} aria-label={t('Отправить сейчас')} disabled={disabled} onClick={() => void send(undefined, true)} data-testid={`${scope}-message-now`}>
                {t('Сейчас')}
              </button>
            )}
            <button type="submit" className="btn btn-primary btn-sm" disabled={disabled} data-testid={`${scope}-message-send`}>
              {busy ? t('Отправляю') : queueing ? t('В очередь') : t('Отправить')}
            </button>
          </div>
          {error && <div className="sent-err">{error}</div>}
        </>
      ) : (
        <div className="empty dside-off">{whyNot(card)}</div>
      )}
    </form>
  );
}
