import { t } from '../i18n.ts';
import { skillPrefix } from '../../../shared/slash.ts';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ApiError, api } from '../api.ts';
import type { CardActionAgents, CardActionKind, CardActionScope } from '../api.ts';
import { OPEN_ACTION_MENU, radioArrow } from '../hotkeys.ts';
import { usePopover } from '../popover.ts';
import { showToast } from '../toast.ts';

const KEY = 'agc:card-action';

interface Prefs {
  agents: CardActionAgents;
  scope: CardActionScope;
  ios: boolean;
}

function readPrefs(): Prefs {
  const base: Prefs = { agents: 'claude', scope: 'raw', ios: false };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const v = JSON.parse(raw) as Partial<Prefs>;
    return {
      agents: v.agents === 'codex' || v.agents === 'both' ? v.agents : 'claude',
      scope: v.scope === 'branch' || v.scope === 'commit' ? v.scope : 'raw',
      ios: v.ios === true,
    };
  } catch {
    return base;
  }
}

function writePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    return;
  }
}

function Seg<T extends string>({
  label,
  value,
  options,
  onChange,
  testid,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  testid: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = radioArrow(e, i, options.length);
    if (next < 0) return;
    onChange(options[next][0]);
    refs.current[next]?.focus();
  };
  return (
    <div className="af-row">
      <span className="af-label">{label}</span>
      <div className={options.length > 3 ? 'seg seg-wide' : 'seg'} role="radiogroup" aria-label={label}>
        {options.map(([k, text], i) => (
          <button
            key={k}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={value === k}
            className={value === k ? 'seg-btn is-on' : 'seg-btn'}
            onClick={() => onChange(k)}
            onKeyDown={(e) => move(e, i)}
            data-testid={`${testid}-${k}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

export function commandFor(kind: CardActionKind, p: Prefs, note: string, agent: string): string {
  const parts = [skillPrefix(agent) + (kind === 'review' ? 'ag-review' : 'ag-test'), `--${p.agents}`, `--${p.scope}`];
  if (kind === 'test' && p.ios && p.agents !== 'codex') parts.push('--ios');
  const n = note.trim().replace(/\s+/g, ' ');
  return n ? `${parts.join(' ')} ${n}` : parts.join(' ');
}

export function ActionForm({
  cardId,
  agent,
  kind: fixedKind,
  initialKind,
  onDone,
  autoFocus,
}: {
  cardId: string;
  agent: string;
  kind?: CardActionKind;
  initialKind?: CardActionKind;
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const [kind, setKind] = useState<CardActionKind>(fixedKind ?? initialKind ?? 'review');
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [reviewScope, setReviewScope] = useState<CardActionScope>('auto');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noteId = useId();
  const firstRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (fixedKind) setKind(fixedKind);
  }, [fixedKind]);

  useEffect(() => {
    setReviewScope('auto');
  }, [kind, cardId]);

  useEffect(() => {
    if (autoFocus) firstRef.current?.querySelector<HTMLButtonElement>('.seg-btn.is-on')?.focus();
  }, [autoFocus]);

  const update = (patch: Partial<Prefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      writePrefs(next);
      return next;
    });
  };

  const iosAllowed = kind === 'test' && prefs.agents !== 'codex';
  const scope = kind === 'review' ? reviewScope : prefs.scope;
  const scopes: [CardActionScope, string][] = [
    ['raw', t('Незакоммиченное')],
    ['branch', t('Ветка')],
    ['commit', t('Коммит')],
  ];
  if (kind === 'review') scopes.unshift(['auto', t('Авто')]);
  const command = commandFor(kind, { ...prefs, scope }, note, agent);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const sent = await api.action(cardId, {
        action: kind,
        agents: prefs.agents,
        scope,
        ...(kind === 'test' ? { ios: iosAllowed && prefs.ios } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      if (!sent.delivered) {
        setError(sent.error ? t('Не дошло: {error}', { error: sent.error }) : t('Не дошло до вкладки'));
        return;
      }
      showToast(kind === 'review' ? t('На ревью: отправлено в сессию') : t('На тест: отправлено в сессию'));
      setNote('');
      onDone?.();
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409
          ? t('Сессия сейчас не принимает сообщения: вкладка agterm закрыта или сессия завершена')
          : e instanceof ApiError
            ? e.message
            : t('Не удалось отправить'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      ref={firstRef}
      className="af"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void submit();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-testid="card-action-form"
    >
      <div>
        {!fixedKind && (
          <Seg
            label={t('Что')}
            value={kind}
            options={[
              ['review', t('На ревью')],
              ['test', t('На тест')],
            ]}
            onChange={setKind}
            testid="action-kind"
          />
        )}
      </div>
      <Seg
        label={t('Кто')}
        value={prefs.agents}
        options={[
          ['claude', 'Claude'],
          ['codex', 'Codex'],
          ['both', t('Оба')],
        ]}
        onChange={(agents) => update({ agents })}
        testid="action-agents"
      />
      <Seg
        label={t('Объем')}
        value={scope}
        options={scopes}
        onChange={(scope) => kind === 'review' ? setReviewScope(scope) : update({ scope })}
        testid="action-scope"
      />
      {kind === 'test' && (
        <label className={iosAllowed ? 'af-row chk' : 'af-row chk is-off'} title={iosAllowed ? undefined : t('iOS Simulator доступен только Claude')}>
          <span className="af-label" />
          <span className="af-check">
            <input
              type="checkbox"
              checked={iosAllowed && prefs.ios}
              disabled={!iosAllowed}
              onChange={(e) => update({ ios: e.target.checked })}
              data-testid="action-ios"
            />
            {t('еще и в iOS Simulator')}
          </span>
        </label>
      )}
      <div className="af-row af-row-top">
        <label className="af-label" htmlFor={noteId}>
          {t('Заметка')}
        </label>
        <textarea
          id={noteId}
          className="input af-note"
          rows={2}
          placeholder={t('Необязательно: на что смотреть')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          data-testid="action-note"
        />
      </div>
      <div className="af-cmd" title={t('Эта команда уйдет в сессию агента')}>
        <code>{command}</code>
      </div>
      <div className="af-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy} data-testid="action-submit">
          {busy ? t('Отправляю') : t('Отправить агенту')}
        </button>
        {error && <span className="sent-err">{error}</span>}
      </div>
    </form>
  );
}

export function ActionMenu({ cardId, agent, kind: fixed, label, keys, testid }: { cardId: string; agent: string; kind?: CardActionKind; label?: string; keys?: string; testid?: string }) {
  const [kind, setKind] = useState<CardActionKind | undefined>(fixed);
  const { open, setOpen, pos, btnRef, popRef } = usePopover(410, 300);
  const title = fixed === 'review' ? t('Отправить на ревью') : fixed === 'test' ? t('Отправить на тест') : t('Отправить на ревью или тест');
  const base = label ? 'btn btn-sm' : 'kc-act';
  const on = label ? 'is-on' : 'is-open';

  useEffect(() => {
    if (fixed) return;
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ cardId: string; kind: CardActionKind }>).detail;
      if (d.cardId !== cardId) return;
      const tile = btnRef.current?.closest('.kc');
      if (tile && !tile.classList.contains('is-selected')) return;
      setKind(d.kind);
      setOpen(true);
    };
    window.addEventListener(OPEN_ACTION_MENU, onOpen);
    return () => window.removeEventListener(OPEN_ACTION_MENU, onOpen);
  }, [cardId, fixed, btnRef, setOpen]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={open ? `${base} ${on}` : base}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={keys ? `${title} (${keys.toUpperCase()})` : title}
        aria-keyshortcuts={keys}
        onClick={() => {
          setKind(fixed);
          setOpen((v) => !v);
        }}
        data-testid={testid ?? `card-action-${cardId}`}
      >
        {label ?? (
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <path d="M5 3.5v9l7-4.5z" fill="currentColor" />
          </svg>
        )}
      </button>
      {open && (
        <div ref={popRef} className="af-pop" role="dialog" aria-label={title} style={pos}>
          <ActionForm key={kind ?? 'any'} cardId={cardId} agent={agent} kind={fixed} initialKind={kind} onDone={() => setOpen(false)} autoFocus />
        </div>
      )}
    </>
  );
}
