import { t } from '../i18n.ts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { Card, CardLastMessage, ChatItem, MessageOrigin, SentMessage } from '../../../shared/types.ts';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { spokenQuestion } from '../speech.ts';
import { chatMessageRoles, chatRows } from '../chatTurns.ts';
import { useAutoCollapseProgress } from '../viewPrefs.ts';
import { ago, clock, rolesLabel } from '../format.ts';
import { useNow } from '../hooks.ts';
import { SentImages } from './ImageAttach.tsx';
import { showToast } from '../toast.ts';
import { CopyButton, Md, OpenPathContext } from './Md.tsx';
import { QuestionForm } from './QuestionForm.tsx';
import { AgentMessage } from './AgentMessage.tsx';
import { DialogForm } from './DialogForm.tsx';

const PAGE = 60;
const PENDING_MS = 10 * 60 * 1000;
const GAP_MS = 45 * 60 * 1000;
const IMAGES_SUFFIX = /\s*\((?:скриншоты?|screenshots?), [^:()]+: ([^)]*)\)\s*$/; // i18n-ok

function toolName(name: string): string {
  return name.startsWith('mcp__') ? name.split('__').pop() || name : name;
}

function textPoint(event: MouseEvent<HTMLDivElement>) {
  const { target, clientX: x, clientY: y } = event;
  if (event.button !== 0 || event.detail !== 1 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return null;
  if (!(target instanceof Element) || !target.closest('.md') || target.closest('a, button, img, summary')) return null;
  const caret = document.caretPositionFromPoint?.(x, y);
  if (!caret || !(caret.offsetNode instanceof Text) || !event.currentTarget.contains(caret.offsetNode)) return null;
  return { node: caret.offsetNode, offset: caret.offset, x, y };
}

function Tools({ tools }: { tools: { name: string; count: number }[] }) {
  const shown = tools.slice(0, 6);
  const rest = tools.length - shown.length;
  const total = tools.reduce((n, t) => n + t.count, 0);
  const more = t('еще {n}', { n: rest });
  return (
    <div className="chat-tools" title={tools.map((t) => `${t.name} ×${t.count}`).join('\n')}>
      <span className="chat-tools-n">{total}</span>
      <span className="chat-tools-list">
        {shown.map((t) => (t.count > 1 ? `${toolName(t.name)} ×${t.count}` : toolName(t.name))).join(' · ')}
        {rest > 0 ? ` · ${more}` : ''}
      </span>
    </div>
  );
}

function userMd(text: string): string {
  const m = IMAGES_SUFFIX.exec(text);
  if (!m) return text;
  const paths = m[1].split(/\s+/).filter(Boolean);
  return [text.slice(0, m.index).trim(), paths.map((p) => `![](<${p}>)`).join(' ')].filter(Boolean).join('\n');
}

/** Who sent a prompt through the board when it was another session of the card, with a link to its card. */
function FromLabel({ from }: { from: MessageOrigin }) {
  const who =
    from.kind === 'child'
      ? from.task
        ? t('от подзадачи {task}', { task: from.task })
        : t('от подзадачи')
      : t('от родительской сессии');
  const parts = [from.kind === 'child' && from.title ? `«${from.title}»` : null, from.tab ? t('вкладка {tab}', { tab: from.tab }) : null].filter(Boolean);
  return (
    <div className="chat-from" data-testid="chat-from">
      <span aria-hidden="true">🤖</span>{' '}
      <Link to={`/cards/${encodeURIComponent(from.sessionId)}`} title={t('Открыть сессию, которая это прислала')}>
        {who}
      </Link>
      {parts.length > 0 && <span className="chat-from-meta"> · {parts.join(' · ')}</span>}
    </div>
  );
}

function UserBubble({ cardId, item }: { cardId: string; item: Extract<ChatItem, { kind: 'user' }> }) {
  const label = item.via === 'answer' ? t('ответ на вопрос') : item.via === 'bash' ? t('команда в терминале') : null;
  const cls = item.via ? `chat-user is-${item.via}` : item.from ? 'chat-user is-agent' : 'chat-user';
  return (
    <div className={cls} title={clock(item.ts)}>
      {item.text && <CopyButton text={item.text} className="chat-copy" />}
      {item.from && <FromLabel from={item.from} />}
      {label && <div className="chat-via">{label}</div>}
      {item.via === 'command' || item.via === 'bash' ? (
        <code className="chat-cmd">{item.via === 'bash' ? `! ${item.text}` : item.text}</code>
      ) : (
        item.text && <Md text={userMd(item.text)} />
      )}
      {!!item.images && item.line != null && (
        <div className="chat-imgs">
          {Array.from({ length: item.images }, (_, n) => {
            const src = `/api/sessions/${encodeURIComponent(cardId)}/chat-image?line=${item.line}&n=${n}`;
            return (
              <a key={n} className="md-img" href={src} target="_blank" rel="noopener noreferrer">
                <img src={src} alt="" loading="lazy" />
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}

function QuestionView({ item }: { item: Extract<ChatItem, { kind: 'question' }> }) {
  return (
    <div className="chat-asst chat-question">
      {item.questions.map((q, n) => (
        <AgentMessage key={n} className="chat-q" text={spokenQuestion(q)}>
          {q.header && <span className="vtag">{q.header}</span>}
          <Md text={q.question} />
          <div className="chat-q-opts">
            {q.options.map((o, p) => (
              <span key={p} className="chat-q-opt" title={o.description}>
                {o.label}
              </span>
            ))}
          </div>
        </AgentMessage>
      ))}
    </div>
  );
}

function ts(item: ChatItem): number {
  return item.ts ? Date.parse(item.ts) || 0 : 0;
}

function merge(prev: ChatItem[], next: ChatItem[], from: number): ChatItem[] {
  if (!next.length) return prev.filter((x) => x.i < from);
  if (next[0].i > from) return next;
  return [...prev.filter((x) => x.i < next[0].i), ...next];
}

export function Chat({
  card,
  last,
  sent,
  onSent,
  onQuote,
}: {
  onQuote?: (line: string) => void;
  card: Card;
  last: CardLastMessage | null;
  sent: SentMessage[];
  onSent: (m: SentMessage) => void;
}) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const [held, setHeld] = useState<ReturnType<typeof chatMessageRoles> | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const dragStart = useRef<ReturnType<typeof textPoint>>(null);
  const stick = useRef(true);
  const seenIdx = useRef(-1);
  const keep = useRef<number | null>(null);
  const itemsRef = useRef<ChatItem[]>([]);
  itemsRef.current = items;
  const now = useNow(5000);
  const autoCollapse = useAutoCollapseProgress();

  useEffect(() => {
    let dead = false;
    setItems([]);
    setLoaded(false);
    setError(null);
    setAway(false);
    stick.current = true;
    api
      .chat(card.id, { limit: PAGE })
      .then((page) => {
        if (dead) return;
        setItems(page.items);
        setLoaded(true);
      })
      .catch(() => !dead && setError(t('Не удалось загрузить диалог')));
    return () => {
      dead = true;
    };
  }, [card.id]);

  const rev = `${card.lastEventAt}|${card.activity}|${card.step ?? ''}|${last?.at ?? ''}|${sent.length}|${card.agent === 'kilo' || card.agent === 'codex' ? now : ''}`;
  useEffect(() => {
    if (!loaded) return;
    let dead = false;
    const t = window.setTimeout(() => {
      const from = itemsRef.current.at(-1)?.i ?? 0;
      api
        .chat(card.id, { from })
        .then((page) => {
          if (!dead) setItems((prev) => merge(prev, page.items, from));
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      dead = true;
      window.clearTimeout(t);
    };
  }, [card.id, rev, loaded]);

  const loadOlder = useCallback(() => {
    const first = itemsRef.current[0];
    if (!first || first.i === 0 || older) return;
    setOlder(true);
    api
      .chat(card.id, { before: first.i, limit: PAGE })
      .then((page) => {
        keep.current = box.current ? box.current.scrollHeight - box.current.scrollTop : null;
        setItems((prev) => [...page.items.filter((x) => x.i < (prev[0]?.i ?? Infinity)), ...prev]);
      })
      .catch(() => undefined)
      .finally(() => setOlder(false));
  }, [card.id, older]);

  useEffect(() => {
    const sync = () => {
      const selection = window.getSelection();
      const selected = selection && !selection.isCollapsed && box.current?.contains(selection.anchorNode);
      setHeld((prev) => selected ? prev ?? chatMessageRoles(items, card.busy) : null);
    };
    document.addEventListener('selectionchange', sync);
    return () => document.removeEventListener('selectionchange', sync);
  }, [items, card.busy]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (keep.current != null) {
      el.scrollTop = el.scrollHeight - keep.current;
      keep.current = null;
    } else if (stick.current && !held) {
      el.scrollTop = el.scrollHeight;
    }
  });

  const finishTextDrag = (event: MouseEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    dragStart.current = null;
    const selection = window.getSelection();
    if (!start || !selection?.isCollapsed || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
    if (!event.currentTarget.contains(start.node) || start.offset > start.node.length) return;
    const end = textPoint(event);
    if (end) selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  };

  const updateStick = () => {
    const el = box.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    if (atEnd !== stick.current) {
      seenIdx.current = itemsRef.current.at(-1)?.i ?? -1;
      setAway(!atEnd);
    }
    stick.current = atEnd;
  };

  const onScroll = () => {
    updateStick();
    if (box.current && box.current.scrollTop < 80) loadOlder();
  };

  const toEnd = () => {
    const el = box.current;
    if (!el) return;
    stick.current = true;
    el.scrollTop = el.scrollHeight;
    setAway(false);
  };

  const openPath = useCallback(
    (path: string, line: number | null) => {
      api.openFile(card.id, path, line).then(
        (r) => r.opened || showToast(t('Не открылось: {error}', { error: r.error ?? path })),
        (e: unknown) => showToast(e instanceof Error ? e.message : t('Не удалось открыть файл')),
      );
    },
    [card.id],
  );

  useEffect(() => {
    const root = document.documentElement;
    const sync = (e: KeyboardEvent) => root.classList.toggle('meta-down', e.metaKey || e.ctrlKey);
    const off = () => root.classList.remove('meta-down');
    window.addEventListener('keydown', sync);
    window.addEventListener('keyup', sync);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('keydown', sync);
      window.removeEventListener('keyup', sync);
      window.removeEventListener('blur', off);
      off();
    };
  }, []);

  const unseen = away ? items.filter((x) => x.i > seenIdx.current && x.kind !== 'tools' && x.kind !== 'note').length : 0;

  const waiting = card.activity === 'attention' ? card.attention : null;
  const askNow = waiting === 'question' && card.canMessage && last?.kind === 'question' && last.questions?.length ? last.questions : null;
  const tail = items.at(-1);
  const askInline = askNow && tail?.kind === 'question';
  const lastUserTs = Math.max(0, ...items.filter((x) => x.kind === 'user').map(ts));
  const pending = sent
    .filter((m) => !(card.agent === 'codex' && m.delivered && m.text === '/compact'))
    .filter((m) => m.createdAt > lastUserTs + 500 && (m.text || m.images?.length) && (!m.delivered || now - m.createdAt < PENDING_MS))
    .slice()
    .reverse();

  const rows: ReactNode[] = [];
  let prevTs = 0;
  const addTime = (item: ChatItem, target: ReactNode[]) => {
    const at = ts(item);
    if (at && (!prevTs || at - prevTs > GAP_MS)) {
      target.push(<div key={`t${item.i}`} className="chat-time">{clock(at)}</div>);
    }
    if (at) prevTs = at;
  };
  for (const item of chatRows(items, card.busy, held)) {
    if (item.kind === 'progress') {
      const content: ReactNode[] = [];
      const first = item.items[0];
      let toolsOnly = true;
      for (const step of item.items) {
        addTime(step, step === first ? rows : content);
        if (step.kind === 'tools') {
          content.push(<Tools key={step.i} tools={step.tools} />);
        } else {
          toolsOnly = false;
          content.push(
            <div key={step.i} className="chat-asst" title={clock(step.ts)}>
              <Md text={step.text} />
            </div>,
          );
        }
      }
      rows.push(
        <details key={`g${first.i}`} className="chat-progress" open={!autoCollapse || item.live} onToggle={updateStick}>
          <summary>
            <span className="progress-expand">{toolsOnly ? t('Развернуть вызовы инструментов') : t('Развернуть рассуждения')}</span>
            <span className="progress-collapse">{t('Свернуть')}</span>
          </summary>
          <div className="chat-tech">{content}</div>
        </details>,
      );
      continue;
    }
    addTime(item, rows);
    const key = item.i;
    if (item.kind === 'user') rows.push(<UserBubble key={key} cardId={card.id} item={item} />);
    else if (item.kind === 'assistant')
      rows.push(
        <AgentMessage key={key} className="chat-asst is-final" text={item.text} title={clock(item.ts)}>
          <Md text={item.text} onQuote={onQuote} />
        </AgentMessage>,
      );
    else if (item.kind === 'note') rows.push(<div key={key} className="chat-note" title={clock(item.ts)}>{item.text}</div>);
    else if (item.kind === 'plan')
      rows.push(
        <details key={key} className="chat-asst chat-plan" open={item === tail}>
          <summary>{t('План')}</summary>
          <AgentMessage text={item.text}>
            <Md text={item.text} />
          </AgentMessage>
        </details>,
      );
    else if (item.kind === 'question' && !(askInline && item === tail)) rows.push(<QuestionView key={key} item={item} />);
  }

  return (
    <OpenPathContext.Provider value={openPath}>
    <section className="dside-chat" data-testid="card-chat">
      <div
        className="chat-box"
        ref={box}
        onMouseDown={(event) => { dragStart.current = textPoint(event); }}
        onMouseUp={finishTextDrag}
        onScroll={onScroll}
        data-testid="card-chat-list"
      >
        {items[0] && items[0].i > 0 && (
          <button type="button" className="btn btn-sm chat-more" onClick={loadOlder} disabled={older}>
            {older ? t('Загружаю') : t('Показать раньше')}
          </button>
        )}
        {loaded && !items.length && !pending.length && <div className="empty">{t('Диалог пока пустой')}</div>}
        {error && <div className="sent-err">{error}</div>}
        {rows}
        {askNow && (
          <div className="chat-asst chat-ask">
            <div className="dside-title is-attn">{t('Агент спрашивает')}</div>
            <QuestionForm cardId={card.id} at={last?.at ?? null} questions={askNow} onSent={onSent} />
          </div>
        )}
        {pending.map((m) => (
          <div key={m.id} className={m.delivered ? `chat-user is-pending${m.origin ? ' is-agent' : ''}` : 'chat-user is-err'} title={m.error ?? clock(m.createdAt)}>
            {m.origin && <FromLabel from={m.origin} />}
            {m.text && <Md text={m.text} />}
            <SentImages ids={m.images ?? []} />
            <div className="chat-via">{m.delivered ? (card.busy ? t('в очереди, агент доделывает прошлое') : t('отправлено')) : m.error ? t('не дошло: {error}', { error: m.error }) : t('не дошло')}</div>
          </div>
        ))}
        <Status card={card} last={last} now={now} />
      </div>
      {away && (
        <button type="button" className={unseen ? 'chat-down has-new' : 'chat-down'} onClick={toEnd} data-testid="chat-down">
          <span aria-hidden="true">↓</span> {unseen ? (unseen === 1 ? t('1 новое') : t('{n} новых', { n: unseen })) : t('Вниз')}
        </button>
      )}
    </section>
    </OpenPathContext.Provider>
  );
}

function Status({ card, last, now }: { card: Card; last: CardLastMessage | null; now: number }) {
  if (card.busy) {
    return (
      <div className="chat-status is-run" data-testid="card-step">
        <span className="adot adot-running" />
        <span className="chat-status-text">{card.agent === 'claude' ? card.step || t('думает') : t('работает')}</span>
        {card.stepAt && <span className="sub nowrap">{ago(card.stepAt, now)}</span>}
      </div>
    );
  }
  if (card.dialog) {
    return (
      <div className="chat-asst chat-ask">
        <DialogForm cardId={card.id} dialog={card.dialog} />
      </div>
    );
  }
  if (card.activity === 'attention' && card.attention === 'permission') {
    return (
      <div className="chat-status is-attn">
        <span className="chat-status-text">{t('{what}, ответь в терминале', { what: last?.kind === 'permission' ? last.text : t('Агент просит разрешение') })}</span>
      </div>
    );
  }
  if (card.activity === 'attention' && card.attention === 'plan') {
    return (
      <div className="chat-status is-attn">
        <span className="chat-status-text">{t('Агент ждет решения по плану в терминале')}</span>
      </div>
    );
  }
  if (card.activity === 'ended') return <div className="chat-note">{t('Сессия завершена')}</div>;
  if (card.activity === 'running' && card.activeChildren > 0) {
    return (
      <div className="chat-status is-run" data-testid="card-children-running">
        <span className="adot adot-running" />
        <span className="chat-status-text">{card.childRoles.length > 0 ? t('Агент ответил, работают подзадачи: {roles}', { roles: rolesLabel(card.childRoles) }) : t('Агент ответил, работают подзадачи')}</span>
      </div>
    );
  }
  return null;
}
