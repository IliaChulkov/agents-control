import { t } from '../i18n.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type RefObject } from 'react';
import type { SlashArg, SlashCommand } from '../../../shared/types.ts';
import { applyArg, applyCommand, argToken, enterCompletesCommand, filterArgs, filterCommands, skillPrefix, slashToken, slashTyping } from '../../../shared/slash.ts';
import { api } from '../api.ts';
import { inputHistory } from '../inputHistory.ts';
import { isTouch } from '../viewport.ts';

const MENU_LIMIT = 60;
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; list: Promise<SlashCommand[]> }>();

export type CommandSource = ({ card: string } | { cwd: string }) & { agent: string };

function sourceKey(source: CommandSource): string {
  return 'card' in source ? `card:${source.agent}:${source.card}` : `cwd:${source.agent}:${source.cwd}`;
}

function loadCommands(source: CommandSource): Promise<SlashCommand[]> {
  const key = sourceKey(source);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  const list = 'card' in source ? api.commands(source.card) : api.dirCommands(source.cwd, source.agent);
  list.catch(() => cache.delete(key));
  cache.set(key, { at: Date.now(), list });
  return list;
}

function sourceLabel(c: SlashCommand): string {
  if (c.source === 'builtin') return t('встроенная');
  if (c.source === 'plugin') return t('плагин {name}', { name: c.origin ?? '' }).trim();
  if (c.origin) return t('проект');
  return c.source === 'skill' ? t('скилл') : t('команда');
}

function Name({ name, query, prefix }: { name: string; query: string; prefix: string }) {
  const at = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <>{prefix}{name}</>;
  return (
    <>
      {prefix}{name.slice(0, at)}
      <mark>{name.slice(at, at + query.length)}</mark>
      {name.slice(at + query.length)}
    </>
  );
}

export function ChatInput({
  id,
  source,
  value,
  onChange,
  onSend,
  onPaste,
  testid,
  history = true,
  inputRef,
  className = 'input dside-input',
  rows = 2,
  placeholder,
  grow = true,
  wrapClassName,
}: {
  id: string;
  source: CommandSource | null;
  value: string;
  onChange: (value: string) => void;
  onSend?: () => void;
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  testid: string;
  history?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  className?: string;
  rows?: number;
  placeholder?: string;
  grow?: boolean;
  wrapClassName?: string;
}) {
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? ownRef;
  const key = source ? sourceKey(source) : null;
  const caretTo = useRef<number | null>(null);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [commands, setCommands] = useState<SlashCommand[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const [active, setActive] = useState({ index: 0, navigated: false });

  const agent = source?.agent;
  const token = key ? slashToken(value, caret) : null;
  const commandKey = token && value.slice(token.start, token.end);
  const matches = token ? filterCommands(commands, token.query) : [];
  const shown = matches.slice(0, MENU_LIMIT);
  const open = !!token && shown.length > 0 && closedFor !== commandKey;
  const notice = token && closedFor !== commandKey && !shown.length ? (loadError ? t('Список команд не загрузился: {error}', { error: loadError }) : loading ? t('Загружаю команды') : commands.length ? t('Нет таких команд') : null) : null;
  const enterPicksCommand = !!commandKey && enterCompletesCommand(agent, commandKey, matches, active.navigated);
  const index = Math.min(active.index, Math.max(0, shown.length - 1));
  const argT = key && !token ? argToken(value, caret, commands) : null;
  const argKey = argT ? `args:${argT.command.name}` : null;
  const argList = argT ? filterArgs(argT) : [];
  const argOpen = !!argT && closedFor !== argKey && (argList.length > 0 || argT.empty);
  const argExact = !!argT && argList.some((a) => a.flag === argT.word);
  const [argActive, setArgActive] = useState(-1);
  const argIndex = argList.length ? Math.min(argActive, argList.length - 1) : -1;
  const argNav = argOpen && argList.length > 0 && !(history && inputHistory().browsing);
  const typing = !!token || (!!key && slashTyping(value));
  const enterSends = !!onSend && !isTouch();

  useEffect(() => setCommands([]), [key]);

  useEffect(() => {
    if (!typing || !source) return;
    let dead = false;
    setLoading(true);
    loadCommands(source).then(
      (list) => {
        if (dead) return;
        setCommands(list);
        setLoadError(null);
        setLoading(false);
      },
      (e: unknown) => {
        if (dead) return;
        setLoadError(e instanceof Error ? e.message : t('ошибка'));
        setLoading(false);
      },
    );
    return () => {
      dead = true;
    };
  }, [typing, key]);

  const query = token?.query;
  useEffect(() => setActive({ index: 0, navigated: false }), [key, commandKey, query]);
  const argQuery = argT ? `${argT.command.name} ${argT.start} ${argT.query}` : null;
  const argTyped = !!argT?.word.startsWith('-');
  useEffect(() => setArgActive(argTyped ? 0 : -1), [argQuery, argTyped]);

  useEffect(() => {
    if (!history) return;
    inputHistory().reset();
    return () => inputHistory().reset();
  }, [key, history]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (grow) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    }
    if (caretTo.current != null) {
      el.setSelectionRange(caretTo.current, caretTo.current);
      caretTo.current = null;
    }
  }, [value, grow, ref]);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, index, listId]);

  useEffect(() => {
    if (argOpen && argIndex >= 0) document.getElementById(`${listId}-a${argIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [argOpen, argIndex, listId]);

  const place = (text: string, at: number) => {
    setCaret(at);
    if (text === value) {
      ref.current?.setSelectionRange(at, at);
      return;
    }
    caretTo.current = at;
    onChange(text);
  };

  const recall = (text: string) => {
    const recalled = slashToken(text, text.length);
    setClosedFor(recalled && text.slice(recalled.start));
    place(text, text.length);
  };

  const pick = (c: SlashCommand) => {
    if (!token) return;
    const next = applyCommand(value, token, c.name, skillPrefix(agent, c));
    place(next.text, next.caret);
    ref.current?.focus();
  };

  const pickArg = (a: SlashArg) => {
    if (!argT) return;
    const next = applyArg(value, argT, a.flag, skillPrefix(agent, argT.command));
    place(next.text, next.caret);
    ref.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    if (argOpen && argT) {
      if (argNav && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        const n = argList.length;
        setArgActive(argIndex < 0 ? (e.key === 'ArrowDown' ? 0 : n - 1) : (argIndex + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return;
      }
      const enterPicks = e.key === 'Enter' && !e.shiftKey && argIndex >= 0 && !argExact && (!!onSend || (!e.metaKey && !e.ctrlKey));
      if (argList.length && ((e.key === 'Tab' && !e.shiftKey) || enterPicks)) {
        e.preventDefault();
        e.stopPropagation();
        pickArg(argList[Math.max(0, argIndex)]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setClosedFor(argKey);
        return;
      }
    }
    if (open && token) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActive({ index: (index + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length, navigated: true });
        return;
      }
      if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'Enter' && !e.shiftKey && enterPicksCommand && (!!onSend || (!e.metaKey && !e.ctrlKey)))) {
        e.preventDefault();
        e.stopPropagation();
        pick(shown[index]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setClosedFor(commandKey);
        return;
      }
    }
    const plain = history && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
    if (plain && e.key === 'ArrowUp' && el.selectionStart === el.selectionEnd && !value.slice(0, el.selectionStart).includes('\n')) {
      const text = inputHistory().prev(value);
      if (text != null) {
        e.preventDefault();
        recall(text);
      }
      return;
    }
    if (plain && e.key === 'ArrowDown' && inputHistory().browsing && el.selectionStart === el.selectionEnd && !value.slice(el.selectionEnd).includes('\n')) {
      const text = inputHistory().next();
      if (text != null) {
        e.preventDefault();
        recall(text);
      }
      return;
    }
    if (enterSends && e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <div className={wrapClassName ? `chat-input ${wrapClassName}` : 'chat-input'}>
      {notice && (
        <div className="slash" role="status" data-testid="slash-menu">
          <div className="slash-hint is-notice">{notice}</div>
        </div>
      )}
      {open && (
        <div className="slash" role="listbox" id={listId} aria-label={t('Команды и скиллы')} data-testid="slash-menu">
          <div className="slash-list">
            {shown.map((c, i) => (
              <div
                key={skillPrefix(agent, c) + c.name}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === index}
                className={i === index ? 'slash-row is-active' : 'slash-row'}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(c);
                }}
                onMouseMove={() => i !== index && setActive({ index: i, navigated: false })}
                data-testid="slash-option"
              >
                <span className="slash-name">
                  <Name prefix={skillPrefix(agent, c)} name={c.name} query={token?.query ?? ''} />
                  {c.hint && <span className="slash-arghint"> {c.hint}</span>}
                </span>
                <span className="slash-tag">{sourceLabel(c)}</span>
                {c.description && <span className="slash-desc">{c.description}</span>}
              </div>
            ))}
          </div>
          <div className="slash-hint">
            {!enterPicksCommand ? t('↑↓ выбрать, Tab вставить, Esc закрыть') : matches.length > shown.length ? t('↑↓ выбрать, Tab или Enter вставить, Esc закрыть, еще {n}: уточни запрос', { n: matches.length - shown.length }) : t('↑↓ выбрать, Tab или Enter вставить, Esc закрыть')}
          </div>
        </div>
      )}
      {argOpen && argT && (
        <div className="slash" role="listbox" id={listId} aria-label={t('Аргументы команды')} data-testid="slash-args">
          <div className="slash-usage" data-testid="slash-usage">
            {skillPrefix(agent, argT.command)}{argT.command.name} <span className="slash-arghint">{argT.command.hint}</span>
          </div>
          {argList.length > 0 && (
            <div className="slash-list">
              {argList.map((a, i) => (
                <div
                  key={a.flag}
                  id={`${listId}-a${i}`}
                  role="option"
                  aria-selected={i === argIndex}
                  className={i === argIndex ? 'slash-row is-active' : 'slash-row'}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickArg(a);
                  }}
                  onMouseMove={() => i !== argIndex && setArgActive(i)}
                  data-testid="slash-arg"
                >
                  <span className="slash-name">{a.usage}</span>
                  {a.description && <span className="slash-desc">{a.description}</span>}
                </div>
              ))}
            </div>
          )}
          {argList.length > 0 && <div className="slash-hint">{argIndex >= 0 ? t('↑↓ выбрать, Tab или Enter вставить, Esc закрыть') : t('↑↓ выбрать, Tab вставить первый, Esc закрыть')}</div>}
        </div>
      )}
      <textarea
        ref={ref}
        id={id}
        className={className}
        rows={rows}
        placeholder={placeholder ?? t('Сообщение агенту, / или $ для команд')}
        value={value}
        enterKeyHint={enterSends ? 'send' : 'enter'}
        role="combobox"
        aria-expanded={open || argOpen}
        aria-controls={open || argOpen ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${index}` : argOpen && argIndex >= 0 ? `${listId}-a${argIndex}` : undefined}
        aria-autocomplete="list"
        onChange={(e) => {
          if (history) inputHistory().reset();
          if (!e.target.value) setClosedFor(null);
          setCaret(e.target.selectionStart);
          onChange(e.target.value);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        data-testid={testid}
      />
    </div>
  );
}
