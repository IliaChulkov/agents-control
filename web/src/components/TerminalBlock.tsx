import { t } from '../i18n.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CardTerminal } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { shortPath } from '../format.ts';
import { useScreenPoll } from '../hooks.ts';
import { showToast } from '../toast.ts';
import { Icon } from './Icon.tsx';

const POLL_MS = 1500;
const LOCAL = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname);
const HISTORY_MAX = 50;

function fail(e: unknown, fallback: string) {
  showToast(e instanceof ApiError ? e.message : fallback);
}

function Screen({ cardId, tick }: { cardId: string; tick: number }) {
  const text = useScreenPoll(() => api.terminalScreen(cardId), POLL_MS, [cardId, tick]);
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [text]);

  return (
    <pre
      ref={ref}
      className="term-screen"
      data-testid="card-terminal-screen"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {text == null ? t('загружаю') : text || t('пусто')}
    </pre>
  );
}

export function TerminalBlock({ cardId, terminal, ended, onChange }: { cardId: string; terminal: CardTerminal | null; ended: boolean; onChange: (t: CardTerminal | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState('');
  const [tick, setTick] = useState(0);
  const history = useRef<string[]>([]);
  const cursor = useRef(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const [focusNext, setFocusNext] = useState(false);

  useEffect(() => {
    if (!focusNext) return;
    if (terminal?.alive) inputRef.current?.focus();
    setFocusNext(false);
  }, [focusNext, terminal]);

  if (!LOCAL || (!terminal && ended)) return null;

  const open = async () => {
    setBusy(true);
    try {
      onChange(await api.terminalOpen(cardId));
      setFocusNext(true);
    } catch (e) {
      fail(e, t('Не удалось открыть терминал'));
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    setBusy(true);
    try {
      await api.terminalClose(cardId);
      onChange(null);
    } catch (e) {
      fail(e, t('Не удалось закрыть терминал'));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    const text = value;
    if (!text.trim()) return;
    history.current = [text, ...history.current.filter((h) => h !== text)].slice(0, HISTORY_MAX);
    cursor.current = -1;
    setValue('');
    try {
      await api.terminalRun(cardId, text);
      window.setTimeout(() => setTick((t) => t + 1), 300);
    } catch (e) {
      setValue(text);
      fail(e, t('Команда не дошла'));
    }
  };

  const interrupt = () => api.terminalInterrupt(cardId).then(() => setTick((n) => n + 1), (e) => fail(e, t('Ctrl+C не дошел')));
  const focus = () => api.terminalFocus(cardId).catch((e) => fail(e, t('Не удалось открыть вкладку')));

  const browse = (step: 1 | -1) => {
    const next = Math.max(-1, Math.min(history.current.length - 1, cursor.current + step));
    if (next === cursor.current) return;
    cursor.current = next;
    setValue(next < 0 ? '' : history.current[next]);
  };

  if (!terminal) {
    return (
      <div className="term-add">
        <button type="button" className="btn btn-sm" onClick={() => void open()} disabled={busy} data-testid="card-terminal-open">
          <Icon name="terminal" />
          {busy ? t('Открываю') : t('Терминал')}
        </button>
        <span className="sub">{t('отдельная вкладка agterm без агента, в папке сессии')}</span>
      </div>
    );
  }

  return (
    <div className="term" data-testid="card-terminal">
      <h2 className="term-head">
        <span className="term-title">
          <Icon name="terminal" />
          {t('Терминал')} <code className="h">{shortPath(terminal.cwd)}</code>
        </span>
        <span className="term-actions">
          <button type="button" className="btn btn-sm" onClick={() => void interrupt()} disabled={busy || !terminal.alive} title={t('Прервать команду')} data-testid="card-terminal-interrupt">
            Ctrl+C
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void focus()} disabled={busy || !terminal.alive} title={t('Открыть вкладку в agterm')} data-testid="card-terminal-focus">
            {t('В agterm')}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void close()} disabled={busy} title={t('Закрыть вкладку терминала в agterm')} data-testid="card-terminal-close">
            <Icon name="stop" />
            {t('Стоп')}
          </button>
        </span>
      </h2>
      {terminal.alive ? (
        <div
          className="term-body"
          onMouseUp={(e) => {
            if ((e.target as HTMLElement).closest('input, button, a')) return;
            if (window.getSelection()?.toString()) return;
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <Screen cardId={cardId} tick={tick} />
          <form
            className="term-form"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <span className="term-prompt">$</span>
            <input
              ref={inputRef}
              className="input term-input"
              value={value}
              placeholder={t('Команда, Enter выполнить')}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              onChange={(e) => {
                cursor.current = -1;
                setValue(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  browse(1);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  browse(-1);
                } else if (e.code === 'KeyC' && e.ctrlKey) {
                  e.preventDefault();
                  void interrupt();
                }
              }}
              data-testid="card-terminal-input"
            />
          </form>
        </div>
      ) : (
        <div className="empty">{t('agterm не отвечает, терминал недоступен')}</div>
      )}
    </div>
  );
}
