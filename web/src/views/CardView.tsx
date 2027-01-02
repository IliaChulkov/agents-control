import { skillPrefix } from '../../../shared/slash.ts';
import { ChildAskForm } from '../components/ChildAskForm.tsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { Card, CardDetail, CardShot, PullRequestRef } from '../../../shared/types.ts';
import { issueUrl, titleIssue } from '../../../shared/issue.ts';
import { ticketUrl } from '../../../shared/tickets.ts';
import { ApiError, api } from '../api.ts';
import { AgentIcon } from '../components/AgentIcon.tsx';
import { ActionForm } from '../components/ActionForm.tsx';
import { CommitForm } from '../components/CommitForm.tsx';
import { HandoffForm } from '../components/HandoffForm.tsx';
import { captureQuotes, type MessageDraft } from '../components/MessageForm.tsx';
import { KbForm } from '../components/KbForm.tsx';
import { KbMarker } from '../components/KbMarker.tsx';
import { SubtaskForm } from '../components/SubtaskForm.tsx';
import type { CardActionKind } from '../api.ts';
import { ContextIndicator } from '../components/ContextIndicator.tsx';
import { ActivityDot } from '../components/ActivityDot.tsx';
import { Icon } from '../components/Icon.tsx';
import { CloseTabButton } from '../components/CloseTabButton.tsx';
import { FocusButton } from '../components/FocusButton.tsx';
import { OpenDirButtons } from '../components/OpenDirButtons.tsx';
import { StopButton } from '../components/StopButton.tsx';
import { SessionSide } from '../components/SessionSide.tsx';
import { TerminalBlock } from '../components/TerminalBlock.tsx';
import { CardSignals } from '../components/CardSignals.tsx';
import { ShotViewer } from '../components/ShotViewer.tsx';
import { CardButtonsMenu } from '../components/CardButtonsMenu.tsx';
import { ArtifactsButton } from '../components/ArtifactsButton.tsx';
import { useCardButtons, type CardButton } from '../cardButtons.ts';
import { focusQuestion } from '../components/QuestionForm.tsx';
import { useChatLayout } from '../chatLayout.ts';
import { countUnmerged } from '../../../shared/board.ts';
import { PlainList, TaskTable, isWorking, type TaskFilter } from '../components/TaskTable.tsx';
import {
  ACTIVITY_LABEL,
  ATTENTION_LABEL,
  STAGE_LABEL,
  STAGE_SOURCE_LABEL,
  ago,
  clock,
  plural,
  relTime,
  repoOf,
  rolesLabel,
  shortPath,
} from '../format.ts';
import { useArmed, useNow } from '../hooks.ts';
import { blurActive, clickByTestId, focusByTestId, isTyping, useHotkeys } from '../hotkeys.ts';
import { lang, t } from '../i18n.ts';
import { showToast } from '../toast.ts';
import { upsertCard, useAppState } from '../store.ts';
import { isMobile } from '../viewport.ts';
import { setMobileCardHeaderCollapsed, useMobileCardHeaderCollapsed } from '../viewPrefs.ts';
import { VOTE_STATUS_LABEL } from './VotesList.tsx';
import { TicketTitle, useTicketLinks } from '../components/TicketTitle.tsx';

// The word is "no" in the subtask table and "none" here, so this one does not go through the dictionary.
const NO_COMMITS = lang === 'en' ? 'none' : 'нет'; // i18n-ok

/** A translated sentence with markup inside: each `{name}` left in the text is replaced by its node. */
function rich(text: string, nodes: Record<string, ReactNode>): ReactNode {
  return text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? <span key={i}>{nodes[part]}</span> : part));
}

function TitleInput({ card, onDone }: { card: Card; onDone: () => void }) {
  const [value, setValue] = useState(card.title);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy) return;
    const next = value.replace(/\s+/g, ' ').trim();
    if (next === card.title) {
      onDone();
      return;
    }
    setBusy(true);
    try {
      const updated = await api.rename(card.id, next || null);
      upsertCard(updated);
      if (!next) showToast(t('Название снова автоматическое'));
      onDone();
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : t('Не удалось переименовать'));
      setBusy(false);
    }
  };

  return (
    <input
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      className="input dh-title dh-title-input"
      enterKeyHint="done"
      value={value}
      maxLength={200}
      disabled={busy}
      placeholder={t('Пусто: вернуть автоматическое название')}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void save();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onDone();
        }
      }}
      data-testid="card-title-input"
    />
  );
}

let magicAvailable: Promise<boolean> | null = null;

function loadMagicAvailable(): Promise<boolean> {
  magicAvailable ??= api.health().then(
    (h) => h.magicTitle !== false,
    () => {
      magicAvailable = null;
      return false;
    },
  );
  return magicAvailable;
}

function MagicTitleButton({ card }: { card: Card }) {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadMagicAvailable().then((v) => alive && setAvailable(v));
    return () => {
      alive = false;
    };
  }, []);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      upsertCard(await api.magicTitle(card.id));
    } catch (e) {
      showToast(e instanceof ApiError ? t('Не удалось придумать название: {error}', { error: e.message }) : t('Не удалось придумать название'));
    } finally {
      setBusy(false);
    }
  };
  if (!available) return null;
  return (
    <button
      type="button"
      className={`dh-title-edit dh-title-magic${busy ? ' is-busy' : ''}`}
      onClick={() => void run()}
      disabled={busy}
      aria-busy={busy}
      aria-label={t('Придумать название')}
      title={busy ? t('Придумываю название…') : t('Придумать название по диалогу')}
      data-testid="card-title-magic"
    >
      {busy ? <span className="magic-spin" aria-hidden="true" /> : <Icon name="magic" />}
    </button>
  );
}

const PR_STATE: Record<PullRequestRef['state'], string> = { open: t('открыт'), closed: t('закрыт'), merged: t('влит') };

// A tracker link from config.json `tickets` wins, else an issue id links to YouTrack.
function TitleText({ title, issue, ytBase }: { title: string; issue: string | null; ytBase: string }) {
  const links = useTicketLinks();
  const at = titleIssue(title, issue);
  if (!at) return <TicketTitle title={title} />;
  const dash = at.id.lastIndexOf('-');
  const url = ticketUrl({ id: at.id, prefix: at.id.slice(0, dash), n: at.id.slice(dash + 1) }, links) ?? issueUrl(ytBase, at.id);
  if (!url) return <TicketTitle title={title} />;
  return (
    <>
      {title.slice(0, at.start)}
      <a href={url} target="_blank" rel="noreferrer" className="dh-title-issue" title={t('Открыть {id} в трекере', { id: at.id })} data-testid="card-title-issue">
        {title.slice(at.start, at.end)}
      </a>
      {title.slice(at.end)}
    </>
  );
}

function CardId({ id }: { id: string }) {
  const short = id.replace(/^agterm:/, '');
  const label = t('Скопировать ID задачи');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      showToast(t('ID задачи скопирован · {id}', { id }));
    } catch {
      window.prompt(t('Скопируй ID задачи вручную'), id);
    }
  };

  return (
    <button type="button" className="dh-id" title={`${label}\n${id}`} aria-label={`${label} ${id}`} onClick={copy} data-testid="card-copy-id">
      ID <span>{short.length > 8 ? short.slice(0, 8) + '…' : short}</span>
      <Icon name="copy" />
    </button>
  );
}

function TitleEdit({ card, ytBase, pr, editing, setEditing }: { card: Card; ytBase: string; pr: PullRequestRef | null; editing: boolean; setEditing: (v: boolean) => void }) {
  if (editing) return <TitleInput card={card} onDone={() => setEditing(false)} />;
  return (
    <h1 className="dh-title">
      <span className="dh-title-text" onDoubleClick={() => setEditing(true)} title={t('Двойной клик или E, чтобы переименовать')}>
        <TitleText title={card.title} issue={card.issueId} ytBase={ytBase} />
      </span>
      {pr && (
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className={`dh-title-pr dh-title-pr-${pr.state}`}
          title={t('PR #{n} на GitHub: {state}', { n: pr.number, state: pr.draft && pr.state === 'open' ? t('черновик') : PR_STATE[pr.state] })}
          data-testid="card-title-pr"
        >
          (PR-{pr.number})
        </a>
      )}
      <button type="button" className="dh-title-edit" onClick={() => setEditing(true)} aria-label={t('Переименовать')} title={t('Переименовать (E)')} data-testid="card-title-edit">
        <Icon name="edit" />
      </button>
      <MagicTitleButton key={card.id} card={card} />
    </h1>
  );
}

function Section({
  title,
  aside,
  open,
  onToggle,
  testid,
  children,
}: {
  title: ReactNode;
  aside?: ReactNode;
  open: boolean;
  onToggle: () => void;
  testid: string;
  children: ReactNode;
}) {
  return (
    <>
      <h2 className="sec-h">
        <button type="button" className="sec-toggle" aria-expanded={open} onClick={onToggle} data-testid={`${testid}-toggle`}>
          <span className={open ? 'sec-chev is-open' : 'sec-chev'}>
            <Icon name="chevron" />
          </span>
          {title}
        </button>
        {aside}
      </h2>
      {open && children}
    </>
  );
}

const PULL_PROMPT = (base: string) =>
  t('Подтяни {base} в текущую ветку командой `git pull --autostash origin {branch}`. Если локальные правки всё же мешают, временно убери их в stash, повтори pull и верни правки. Все конфликты разреши самостоятельно.', {
    base,
    branch: base.replace(/^origin\//, ''),
  });

function BehindHint({ card, behind }: { card: Card; behind: NonNullable<CardDetail['git']>['behind'] }) {
  const [busy, setBusy] = useState(false);
  if (!behind || behind.count === 0) return null;
  const canAsk = card.canMessage && !card.busy && card.activity !== 'attention';
  const ask = async () => {
    setBusy(true);
    try {
      const m = await api.message(card.id, PULL_PROMPT(behind.base), []);
      showToast(m.delivered ? t('Попросил агента подтянуть ветку') : t('Не дошло: {error}', { error: m.error ?? t('вкладка не ответила') }));
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="behind-hint" data-testid="card-behind">
      <Icon name="commit" />
      <span>
        {rich(t('Ветка отстает от {base} на {n} {commits}', { n: behind.count, commits: plural(behind.count, 'коммит', 'коммита', 'коммитов') }), { base: <code className="h">{behind.base}</code> })}
      </span>
      {canAsk && (
        <button type="button" className="btn btn-sm" onClick={() => void ask()} disabled={busy} data-testid="card-behind-pull">
          {t('Попросить подтянуть')}
        </button>
      )}
    </div>
  );
}

interface ShotPair {
  key: string;
  label: string;
  task: string | null;
  before: CardShot | null;
  after: CardShot | null;
}

function shotPairs(shots: CardShot[]): ShotPair[] {
  const map = new Map<string, ShotPair & { at: number }>();
  for (const s of shots) {
    const key = `${s.taskExtId ?? ''}\u0000${s.label}`;
    const p = map.get(key) ?? { key, label: s.label, task: s.taskExtId, before: null, after: null, at: 0 };
    p[s.phase] = s;
    p.at = Math.max(p.at, s.createdAt);
    map.set(key, p);
  }
  return [...map.values()].sort((a, b) => b.at - a.at);
}

function ShotImage({ shot, phase, onOpen }: { shot: CardShot | null; phase: CardShot['phase']; onOpen: (shot: CardShot) => void }) {
  const [armed, arm, disarm] = useArmed(4000);
  const label = phase === 'before' ? t('до') : t('после');
  if (!shot) return <div className="shot shot-missing">{t('{phase}: нет снимка', { phase: label })}</div>;
  const remove = () => {
    if (!armed) return arm();
    disarm();
    api.deleteShot(shot.id).catch((e) => showToast(e instanceof ApiError ? e.message : t('Не удалось удалить')));
  };
  return (
    <figure className="shot" data-testid={`shot-${shot.id}`}>
      <figcaption>
        <span>{label}</span>
        <button type="button" className={armed ? 'linkbtn sent-err' : 'linkbtn'} onClick={remove} data-testid={`shot-delete-${shot.id}`}>
          {armed ? t('точно удалить?') : t('удалить')}
        </button>
      </figcaption>
      <button type="button" className="shot-open" onClick={() => onOpen(shot)} aria-haspopup="dialog">
        <img src={shot.url} alt={`${shot.label}, ${label}`} loading="lazy" />
      </button>
    </figure>
  );
}

function ShotsBlock({ shots }: { shots: CardShot[] }) {
  const tasks = [...new Set(shots.map((s) => s.taskExtId).filter((id): id is string => !!id))];
  const [task, setTask] = useState<string | null | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pairs = shotPairs(shots).filter((p) => task === undefined || p.task === task);
  const selected = shots.find((shot) => shot.id === selectedId);
  const selectedPair = selected && pairs.find((p) => p[selected.phase]?.id === selectedId);
  const open = (shot: CardShot) => setSelectedId(shot.id);
  return (
    <div className="panel shots">
      {tasks.length > 0 && (
        <div className="shots-filter">
          {[undefined, null, ...tasks].map((id) => (
            <button key={String(id)} type="button" className={task === id ? 'fchip is-on' : 'fchip'} aria-pressed={task === id} onClick={() => setTask(id)}>
              {id === undefined ? t('все') : id === null ? t('карточка') : id}
            </button>
          ))}
        </div>
      )}
      {pairs.map((p) => (
        <div key={p.key} className="shot-pair">
          <div className="shot-label">
            {p.task && <code className="h">{p.task}</code>} {p.label}
          </div>
          <div className="shot-row">
            <ShotImage shot={p.before} phase="before" onOpen={open} />
            <ShotImage shot={p.after} phase="after" onOpen={open} />
          </div>
        </div>
      ))}
      {selected && selectedPair && (
        <ShotViewer shot={selected} before={selectedPair.before} after={selectedPair.after} onSelect={open} onClose={() => setSelectedId(null)} />
      )}
    </div>
  );
}

function GitBlock({ data, now, open, onToggle }: { data: CardDetail; now: number; open: boolean; onToggle: () => void }) {
  const { git, board } = data;
  if (!git) return null;
  const target = board?.targetBranch ?? null;
  return (
    <>
      <Section
        title={
          <>
            {git.logScope === 'session' ? t('Коммиты за сессию') : target ? t('{target}: история', { target }) : t('История')}
            {git.logScope === 'session' && git.logBranch && (
              <>
                {' '}
                <code className="h">{git.logBranch}</code>
              </>
            )}
          </>
        }
        aside={<span className="h2-aside">{git.log.length ? `${git.log.length}${git.log.length >= 30 ? '+' : ''}` : NO_COMMITS}</span>}
        open={open}
        onToggle={onToggle}
        testid="card-commits"
      >
      <div className="panel">
        {git.log.length === 0 ? (
          <div className="empty">{git.logScope === 'session' ? t('За время сессии коммитов не было') : t('Нет коммитов')}</div>
        ) : (
          <table className="table table-log">
            <tbody>
              {git.log.map((c) => (
                <tr key={c.hash}>
                  <td>
                    {c.url ? (
                      <a href={c.url} target="_blank" rel="noopener noreferrer">
                        <code className="h">{c.hash}</code>
                      </a>
                    ) : (
                      <code className="h">{c.hash}</code>
                    )}
                  </td>
                  <td>{c.subject}</td>
                  <td className="sub nowrap" title={clock(c.at)}>
                    {ago(c.at, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      </Section>
      {git.currentBranch && (
        <div className="sub foot">
          {t('Ветка основной папки:')} <code>{git.currentBranch}</code>
        </div>
      )}
    </>
  );
}

export function CardView() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { cardRev, taskRev, epoch, cards, home } = useAppState();
  // The knowledge base button exists only with `kb.prompt` in config.json.
  const kbOn = !!home?.kbPrompt;
  const now = useNow();
  const [data, setData] = useState<CardDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [panel, setPanel] = useState<CardActionKind | 'commit' | 'kb' | 'subtask' | 'question' | null>(null);
  const draftRef = useRef<MessageDraft>(null);
  const [handoff, setHandoff] = useState<ReturnType<typeof captureQuotes> | null>(null);
  const openHandoff = () => setHandoff(captureQuotes(id, draftRef));
  const shownButtons = useCardButtons();
  const headerCollapsed = useMobileCardHeaderCollapsed();
  const headerToggleLabel = headerCollapsed ? t('Развернуть шапку карточки') : t('Свернуть шапку карточки');
  const off = (b: CardButton) => !shownButtons.has(b);
  const [poll, setPoll] = useState(0);
  const isChild = data?.parentId != null;
  const live = cards[id];
  const rev = cardRev[id] || 0;
  const projectId = data?.projectId ?? live?.projectId ?? null;
  const trev = projectId !== null ? taskRev[projectId] || 0 : 0;

  useEffect(() => {
    setData(null);
    setError(null);
    setActionError(null);
    setPanel(null);
    setHandoff(null);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let dead = false;
    const timer = window.setTimeout(() => {
      api
        .card(id)
        .then((d) => {
          if (dead) return;
          if (d.id !== id) {
            navigate(`/cards/${encodeURIComponent(d.id)}`, { replace: true });
            return;
          }
          setData(d);
          setError(null);
        })
        .catch((e) => {
          if (dead) return;
          setError(
            e instanceof ApiError && e.status === 404
              ? t('Карточки нет: сессия удалена или это служебный агент')
              : e instanceof ApiError
                ? e.message
                : t('Не удалось загрузить карточку'),
          );
        });
    }, 120);
    return () => {
      dead = true;
      window.clearTimeout(timer);
    };
  }, [id, rev, trev, epoch, poll]);

  const current = live ?? (data?.id === id ? data : null);
  const compacting = current?.compacting ?? false;
  const compactedAt = current?.contextCompactedAt ?? null;
  const codex = current?.agent === 'codex';
  const compactDisabled = busy || !current?.canCompact;
  const previousContext = useRef({ id, compacting, compactedAt, ready: !!current });
  useEffect(() => {
    const prev = previousContext.current;
    if (prev.id === id && prev.ready && current) {
      if (codex && compactedAt && compactedAt > (prev.compactedAt ?? 0) && current.activity !== 'ended') showToast(t('Контекст сжат'));
      else if (prev.compacting && !compacting) showToast(codex ? t('Codex не подтвердил сжатие контекста') : t('Контекст сжат'));
    }
    previousContext.current = { id, compacting, compactedAt, ready: !!current };
  }, [id, current, codex, compacting, compactedAt]);

  useEffect(() => {
    const pending = codex && compacting;
    if (!isChild && !pending) return;
    const timer = window.setInterval(() => setPoll((p) => p + 1), pending ? 2500 : 5000);
    return () => window.clearInterval(timer);
  }, [codex, compacting, isChild]);

  const compact = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const m = await api.compact(id);
      if (m.delivered) showToast(t('Отправил /compact в сессию'));
      else setActionError(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : t('Не получилось'));
    } finally {
      setBusy(false);
    }
  };

  const releaseNote = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const m = await api.releaseNote(id);
      if (m.delivered) showToast(t('Отправил {cmd} в сессию', { cmd: m.text }));
      else setActionError(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : t('Не получилось'));
    } finally {
      setBusy(false);
    }
  };

  const remoteControl = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const m = await api.remoteControl(id);
      if (m.delivered) showToast(m.already ? t('Remote Control уже был включен, закрыл его меню во вкладке') : m.url ? t('Remote Control включен') : t('Отправил /remote-control в сессию'));
      else setActionError(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : t('Не получилось'));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const r = await api.resume(id);
      showToast(r.reused ? t('Восстанавливаю сессию в ее вкладке agterm') : t('Восстанавливаю сессию в новой вкладке agterm'));
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : t('Не получилось'));
    } finally {
      setBusy(false);
    }
  };

  const [delArmed, delArm, delDisarm] = useArmed(4000);
  const removeCard = async (id: string) => {
    if (!delArmed) {
      delArm();
      if (off('delete')) showToast(t('Нажми D еще раз, чтобы удалить карточку'));
      return;
    }
    delDisarm();
    setBusy(true);
    setActionError(null);
    try {
      await api.deleteCard(id);
      showToast(t('Карточка удалена'));
      navigate('/');
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : t('Не получилось удалить'));
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<Card>) => {
    setBusy(true);
    setActionError(null);
    try {
      const next = await fn();
      upsertCard(next);
      setData((d) => (d ? { ...d, ...next } : d));
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : t('Не получилось'));
    } finally {
      setBusy(false);
    }
  };

  const hk = data ? { ...data, ...(live ?? {}) } : null;
  const seenFor = useRef<string | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  const seenKey = `${id}:${hk?.attention ?? ''}`;
  useEffect(() => {
    if (!visible || !data || data.id !== id || seenFor.current === seenKey) return;
    seenFor.current = seenKey;
    api
      .seen(id)
      .then((next) => {
        upsertCard(next);
        setData((d) => (d && d.id === next.id ? { ...d, ...next } : d));
      })
      .catch(() => {
        seenFor.current = null;
      });
  }, [seenKey, visible, id, data]);
  const canMsg = !!hk?.canMessage;
  const layout = useChatLayout();
  const focusMessage = () => {
    if (!layout.collapsed) {
      focusByTestId('card-message-input');
      return;
    }
    layout.expand();
    window.setTimeout(() => focusByTestId('card-message-input'), 60);
  };
  const focusAsk = () => {
    if (!layout.collapsed) {
      focusQuestion();
      return;
    }
    layout.expand();
    window.setTimeout(focusQuestion, 60);
  };
  const canResume = !!data?.resumable && !hk?.canMessage;
  const [taskFilterSet, setTaskFilter] = useState<TaskFilter | null>(null);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [renaming, setRenaming] = useState(false);
  const [selTask, setSelTask] = useState<string | null>(null);
  useEffect(() => {
    setSelTask(null);
    setTaskFilter(null);
    setFolds({});
    setRenaming(false);
  }, [id]);
  const childByTask: Record<string, string> = {};
  const openByTask = new Set<string>();
  const endedByTask = new Set<string>();
  for (const c of [...(data?.children ?? [])].sort((a, b) => a.lastEventAt - b.lastEventAt)) if (c.taskExtId) childByTask[c.taskExtId] = c.id;
  for (const c of data?.children ?? []) {
    if (!c.taskExtId || childByTask[c.taskExtId] !== c.id) continue;
    if (c.status === 'ended') endedByTask.add(c.taskExtId);
    if (c.canMessage) openByTask.add(c.taskExtId);
  }
  const working = (data?.taskList ?? []).filter((t) => isWorking(t, endedByTask)).length;
  const taskFilter: TaskFilter = taskFilterSet ?? (working > 0 ? 'work' : 'all');
  const activeVotes = (data?.votes ?? []).filter((v) => v.status === 'open').length;
  const defaults: Record<string, boolean> = { tasks: working > 0, shots: !isMobile(), votes: activeVotes > 0, commits: false };
  const shotCounts: Record<string, number> = {};
  for (const s of data?.shots ?? []) if (s.taskExtId) shotCounts[s.taskExtId] = (shotCounts[s.taskExtId] ?? 0) + 1;
  const isOpen = (key: string) => folds[key] ?? defaults[key] ?? true;
  const toggle = (key: string) => setFolds((f) => ({ ...f, [key]: !(f[key] ?? defaults[key] ?? true) }));
  const navTasks = isOpen('tasks')
    ? (data?.taskList ?? []).filter((t) => (taskFilter === 'work' ? isWorking(t, endedByTask) : taskFilter === 'open' ? openByTask.has(t.extId) : true))
    : [];
  const moveTask = (d: number) => {
    if (navTasks.length === 0) return;
    const i = navTasks.findIndex((t) => t.extId === selTask);
    const n = i < 0 ? (d > 0 ? 0 : navTasks.length - 1) : Math.max(0, Math.min(navTasks.length - 1, i + d));
    setSelTask(navTasks[n].extId);
  };
  const openTask = () => {
    const child = selTask ? childByTask[selTask] : null;
    if (child) navigate(`/cards/${encodeURIComponent(child)}`);
  };
  const taskNav = selTask != null && !layout.wide;
  const togglePanel = (k: CardActionKind | 'commit' | 'kb' | 'subtask' | 'question') => setPanel((p) => (p === k ? null : k));
  useHotkeys([
    {
      keys: 'l',
      run: () => {
        if (!isOpen('tasks')) {
          setFolds((f) => ({ ...f, tasks: true }));
          blurActive();
          return;
        }
        const first = navTasks[0]?.extId ?? null;
        if (first) setSelTask((s) => s ?? first);
        blurActive();
      },
      when: (data?.taskList.length ?? 0) > 0 && !layout.wide,
    },
    { keys: 'j', run: () => moveTask(1), when: taskNav },
    { keys: 'arrowdown', run: () => moveTask(1), when: taskNav },
    { keys: 'k', run: () => moveTask(-1), when: taskNav },
    { keys: 'arrowup', run: () => moveTask(-1), when: taskNav },
    { keys: 'enter', run: openTask, when: taskNav },
    { keys: 'w', run: layout.toggleWide, when: !!data },
    {
      keys: 'escape',
      typing: true,
      run: () => {
        if (taskNav && !panel && !isTyping(document.activeElement)) setSelTask(null);
        else if (panel) {
          setPanel(null);
          blurActive();
        } else if (isTyping(document.activeElement)) blurActive();
        else navigate(data?.parentId ? `/cards/${encodeURIComponent(data.parentId)}` : '/');
      },
    },
    { keys: 'a', run: focusAsk, when: !!data },
    { keys: 'm', run: focusMessage, when: canMsg },
    { keys: '/', run: focusMessage, when: canMsg },
    { keys: 'r r', run: () => togglePanel('review'), when: canMsg },
    { keys: 't', run: () => togglePanel('test'), when: canMsg },
    { keys: 's', run: () => togglePanel('subtask'), when: !!data && !data.parentId },
    { keys: 'q', run: () => togglePanel('question'), when: !!data && !data.parentId },
    { keys: 'c p', run: () => void compact(), when: canMsg && !compactDisabled },
    { keys: 'c c', run: () => togglePanel('commit'), when: canMsg },
    { keys: 't r', run: openHandoff, when: canMsg, once: true },
    { keys: 'b', run: () => togglePanel('kb'), when: canMsg && kbOn },
    { keys: 'r s', run: () => void resume(), when: canResume && !busy },
    { keys: 'e', run: () => setRenaming(true), when: !!data },
    { keys: 'r n', run: () => void releaseNote(), when: canMsg && !busy },
    { keys: 'r c', run: () => clickByTestId('card-remote-control-button'), when: canMsg && !busy },
    { keys: '.', run: () => clickByTestId('card-stop-button'), when: canMsg },
    { keys: 'o', run: () => clickByTestId('card-focus-button'), when: canMsg },
    { keys: 'i', run: () => navigate(`/cards/${encodeURIComponent(id)}/diff`), when: !!data },
    { keys: 'x', run: () => clickByTestId('card-close-button'), when: canMsg, once: true },
    { keys: 'd', run: () => clickByTestId('card-delete-button'), when: !!data && !data.parentId && !busy, once: true },
    { keys: 'h', run: () => hk && act(() => api.hide(hk.id, !hk.hidden)), when: !!hk && !busy && (hk.hidden || hk.activity === 'ended') },
    { keys: 'p', run: () => hk && act(() => api.pin(hk.id, hk.pinnedAt == null)), when: !!hk && !busy },
  ]);

  if (!data) {
    return (
      <div className="detail">
        <Link to="/" className="back">
          {t('На главную')}
        </Link>
        <div className="empty empty-big">{error ?? t('Загрузка')}</div>
      </div>
    );
  }

  const card = { ...data, ...(live ?? {}) };
  const target = data.board?.targetBranch ?? null;
  const tasks = data.taskList;
  const unmerged = countUnmerged(tasks, data.git, target);
  const done = tasks.filter((t) => t.state === 'done').length;
  const summaryBy = card.summarySource === 'agent' ? t('агент') : card.summarySource === 'summary' ? t('автосаммари') : null;

  return (
    <div className={layout.className} style={layout.style} ref={layout.rootRef} data-testid="card-detail">
      {handoff?.cardId === card.id && <HandoffForm cardId={card.id} quote={handoff.quote} onDelivered={handoff.consume} onClose={() => setHandoff(null)} />}
      {data.parentId && (
        <Link to={`/cards/${encodeURIComponent(data.parentId)}`} className="back detail-back" data-testid="card-parent-link">
          {t('Подзадача карточки: {title}', { title: data.parentTitle ?? data.parentId })}
        </Link>
      )}
      <div className={headerCollapsed ? 'detail-head is-collapsed' : 'detail-head'}>
        <header className={`dh dh-${card.activity}`}>
          {card.emoji && (
            <span className="dh-emoji" aria-hidden="true">
              {card.emoji}
            </span>
          )}
          <CardId id={card.id} />
          <div className="dh-where">
            <span className="kc-repo">{repoOf(card)}</span>
            {card.branch && <span className="kc-branch">{card.branch}</span>}
            <code title={card.cwd}>{shortPath(card.cwd)}</code>
          </div>
          <TitleEdit card={card} ytBase={data.ytBase} pr={data.pr} editing={renaming} setEditing={setRenaming} />
          <div className="dh-state">
            <span className={`astate astate-${card.activity}`}>
              <ActivityDot activity={card.activity} />
              {card.activity === 'attention' && card.attention ? t('ждет тебя: {reason}', { reason: ATTENTION_LABEL[card.attention] }) : ACTIVITY_LABEL[card.activity]}
            </span>
            <span className="spill" title={t('Стадия {source}', { source: STAGE_SOURCE_LABEL[card.stageSource] })}>
              {STAGE_LABEL[card.stage]}
            </span>
            <span className="sub">{t('стадия {source}', { source: STAGE_SOURCE_LABEL[card.stageSource] })}</span>
            {card.hidden && <span className="tpill muted">{t('скрыта')}</span>}
            <KbMarker card={card} now={now} full />
            <CardSignals card={card} now={now} />
            <ArtifactsButton cardId={card.id} artifacts={data.artifacts ?? []} />
          </div>
          {card.summary && <p className="dh-sum">{card.summary}</p>}
          {data.duplicateOf && (
            <p className="dh-warn" data-testid="card-duplicate-of">
              {rich(t('Тот же Claude-сеанс уже идет во вкладке {tab}. Карточка и чат сеанса там. Диалог этой копии доска не показывает. Нужна своя карточка - выйди из claude здесь и запусти {cmd}.'), {
                tab: <Link to={`/cards/${encodeURIComponent(data.duplicateOf.id)}`}>«{data.duplicateOf.agtermTabName ?? data.duplicateOf.title}»</Link>,
                cmd: <code>claude --resume {data.duplicateOf.id} --fork-session</code>,
              })}
            </p>
          )}
          {data.duplicates.length > 0 && (
            <p className="dh-warn" data-testid="card-duplicates">
              {rich(t('Этот сеанс запущен еще во вкладке {tabs}. Оба процесса пишут в один transcript, поэтому чат может смешивать два диалога.'), {
                tabs: data.duplicates.map((d, i) => (
                  <span key={d.id}>
                    {i > 0 && ', '}
                    <Link to={`/cards/${encodeURIComponent(d.id)}`}>«{d.agtermTabName ?? d.title}»</Link>
                  </span>
                )),
              })}
            </p>
          )}
          <div className="dh-meta">
            <span title={clock(card.lastEventAt)}>{t('последнее событие {ago}', { ago: ago(card.lastEventAt, now) })}</span>
            {card.summaryAt && summaryBy && (
              <span title={clock(card.summaryAt)}>
                {t('саммари {ago}, {by}', { ago: ago(card.summaryAt, now), by: summaryBy })}
              </span>
            )}
            <AgentIcon agent={card.agent} />
            {card.agtermTabName && <span>{t('вкладка {name}', { name: card.agtermTabName })}</span>}
            <ContextIndicator card={card} />
            {card.compacting && (
              <span className="live-agent" data-testid="card-compacting">
                <span className="adot adot-running" />
                {t('сжимаю контекст')}
              </span>
            )}
          </div>
          <div className="dh-actions">
            <button
              type="button"
              className="btn btn-sm dh-toggle"
              aria-expanded={!headerCollapsed}
              aria-label={headerToggleLabel}
              title={headerToggleLabel}
              onClick={() => setMobileCardHeaderCollapsed(!headerCollapsed)}
              data-testid="card-header-toggle"
            >
              <Icon name="chevron" />
            </button>
            {canResume && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => void resume()}
                title={card.agent === 'codex' ? t('Запустить codex resume в новой вкладке agterm (R S)') : t('Запустить claude --resume в ее вкладке agterm или в новой (R S)')}
                aria-keyshortcuts="r s"
                data-testid="card-resume-button"
              >
                <Icon name="resume" />
                {t('Восстановить')}
              </button>
            )}
            {card.canMessage && (
              <>
                <button
                  type="button"
                  className={panel === 'review' ? 'btn btn-sm is-on' : 'btn btn-sm'}
                  aria-expanded={panel === 'review'}
                  onClick={() => setPanel((p) => (p === 'review' ? null : 'review'))}
                  title={t('Отправить на ревью (R R)')}
                  aria-keyshortcuts="r r"
                  hidden={off('review')}
                  data-testid="card-review-button"
                >
                  <Icon name="review" />
                  {t('На ревью')}
                </button>
                <button
                  type="button"
                  className={panel === 'test' ? 'btn btn-sm is-on' : 'btn btn-sm'}
                  aria-expanded={panel === 'test'}
                  onClick={() => setPanel((p) => (p === 'test' ? null : 'test'))}
                  title={t('Отправить на тест (T)')}
                  aria-keyshortcuts="t"
                  hidden={off('test')}
                  data-testid="card-test-button"
                >
                  <Icon name="test" />
                  {t('На тест')}
                </button>
                <button
                  type="button"
                  className={panel === 'commit' ? 'btn btn-sm is-on' : 'btn btn-sm'}
                  aria-expanded={panel === 'commit'}
                  onClick={() => setPanel((p) => (p === 'commit' ? null : 'commit'))}
                  title={t('Попросить агента закоммитить (C C)')}
                  aria-keyshortcuts="c c"
                  hidden={off('commit')}
                  data-testid="card-commit-button"
                >
                  <Icon name="commit" />
                  {t('Коммит')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={openHandoff}
                  title={t('Составить поручение по цитате или последнему ответу (T R)')}
                  aria-keyshortcuts="t r"
                  aria-haspopup="dialog"
                  hidden={off('handoff')}
                  data-testid="card-handoff-button"
                >
                  <Icon name="handoff" />
                  {t('Передать')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void releaseNote()}
                  title={t('Отправить {cmd} в сессию (R N)', { cmd: `${skillPrefix(card.agent)}release-note` })}
                  aria-keyshortcuts="r n"
                  hidden={off('releaseNote')}
                  data-testid="card-release-note-button"
                >
                  <Icon name="note" />
                  {t('Релиз-ноут')}
                </button>
              </>
            )}
            {!data.parentId && (
              <button
                type="button"
                className={panel === 'subtask' ? 'btn btn-sm is-on' : 'btn btn-sm'}
                aria-expanded={panel === 'subtask'}
                onClick={() => setPanel((p) => (p === 'subtask' ? null : 'subtask'))}
                title={t('Запустить подзадачу (S)')}
                aria-keyshortcuts="s"
                hidden={off('subtask')}
                data-testid="card-subtask-button"
              >
                <Icon name="subtask" />
                {t('Подзадача')}
              </button>
            )}
            {!data.parentId && (
              <button
                type="button"
                className={panel === 'question' ? 'btn btn-sm is-on' : 'btn btn-sm'}
                aria-expanded={panel === 'question'}
                onClick={() => setPanel((p) => (p === 'question' ? null : 'question'))}
                title={t('Задать вопрос в отдельной вкладке (Q)')}
                aria-keyshortcuts="q"
                hidden={off('question')}
                data-testid="card-question-button"
              >
                <Icon name="question" />
                {t('Вопрос')}
              </button>
            )}
            <Link to={`/cards/${encodeURIComponent(card.id)}/diff`} className="btn btn-sm" hidden={off('diff')} title={t('Изменения сессии: дифф с замечаниями к строкам (I)')} aria-keyshortcuts="i" data-testid="card-diff-button">
              <Icon name="code" />
              {t('Дифф')}
            </Link>
            {card.canMessage && <FocusButton cardId={card.id} onError={setActionError} hidden={off('focus')} />}
            {card.canMessage && card.busy && <StopButton cardId={card.id} onError={setActionError} />}
            <OpenDirButtons cardId={card.id} onError={setActionError} hide={{ finder: off('finder'), code: off('code') }} />
            {card.canMessage && kbOn && (
              <button
                type="button"
                className={panel === 'kb' ? 'btn btn-sm btn-primary is-on' : 'btn btn-sm btn-primary'}
                aria-expanded={panel === 'kb'}
                onClick={() => setPanel((p) => (p === 'kb' ? null : 'kb'))}
                title={t('Попросить агента обновить KB (B)')}
                aria-keyshortcuts="b"
                hidden={off('kb')}
                data-testid="card-kb-button"
              >
                <Icon name="books" />
                {t('Обновить KB')}
              </button>
            )}
            {card.tabOpen && <CloseTabButton card={card} onError={setActionError} onKb={kbOn ? () => setPanel('kb') : undefined} hidden={off('closeTab')} />}
            {card.canMessage && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void remoteControl()}
                title={t('Отправить /remote-control в сессию (R C)')}
                aria-keyshortcuts="r c"
                hidden={off('remote')}
                data-testid="card-remote-control-button"
              >
                <Icon name="chat" />
                Remote
              </button>
            )}
            {card.canMessage && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={compactDisabled}
                onClick={() => void compact()}
                title={t('Отправить /compact в сессию (C P)')}
                aria-keyshortcuts="c p"
                hidden={off('compact')}
                data-testid="card-compact-button"
              >
                <Icon name="compact" />
                {card.compacting ? t('Сжимаю') : t('Компакт')}
              </button>
            )}
            <button
              type="button"
              className={card.pinnedAt != null ? 'btn btn-sm is-on' : 'btn btn-sm'}
              disabled={busy}
              onClick={() => act(() => api.pin(card.id, card.pinnedAt == null))}
              title={card.pinnedAt != null ? t('Открепить (P)') : t('Закрепить наверху колонки (P)')}
              aria-keyshortcuts="p"
              aria-pressed={card.pinnedAt != null}
              hidden={off('pin')}
              data-testid="card-pin-button"
            >
              <Icon name="pin" />
              {card.pinnedAt != null ? t('Открепить') : t('Закрепить')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || (!card.hidden && card.activity !== 'ended')}
              onClick={() => act(() => api.hide(card.id, !card.hidden))}
              title={card.hidden ? t('Вернуть на доску (H)') : card.activity === 'ended' ? t('Скрыть с доски (H)') : t('Скрыть можно только закрытую сессию')}
              aria-keyshortcuts="h"
              hidden={off('hide')}
              data-testid="card-hide-button"
            >
              <Icon name={card.hidden ? 'show' : 'hide'} />
              {card.hidden ? t('Вернуть на доску') : t('Скрыть с доски')}
            </button>
            {!data.parentId && (
              <button
                type="button"
                className={delArmed ? 'btn btn-sm btn-danger' : 'btn btn-sm btn-stop'}
                disabled={busy}
                onClick={() => void removeCard(card.id)}
                title={
                  card.canMessage
                    ? t('Удалить карточку совсем: вкладка agterm закроется, подзадачи и голосования удалятся (D дважды)')
                    : t('Удалить карточку совсем вместе с подзадачами и голосованиями (D дважды)')
                }
                aria-keyshortcuts="d"
                hidden={off('delete')}
                data-testid="card-delete-button"
              >
                <Icon name="trash" />
                {delArmed ? (card.canMessage ? t('Закрыть вкладку и удалить?') : t('Точно удалить?')) : t('Удалить')}
              </button>
            )}
            <CardButtonsMenu />
            {actionError && <span className="sent-err">{actionError}</span>}
          </div>
          {panel === 'commit' && card.canMessage && (
            <div className="dh-panel">
              <CommitForm cardId={card.id} onDone={() => setPanel(null)} />
            </div>
          )}
          {panel === 'kb' && card.canMessage && kbOn && (
            <div className="dh-panel">
              <KbForm cardId={card.id} onDone={() => setPanel(null)} />
            </div>
          )}
          {(panel === 'review' || panel === 'test') && card.canMessage && (
            <div className="dh-panel">
              <ActionForm cardId={card.id} agent={card.agent} kind={panel} onDone={() => setPanel(null)} autoFocus />
            </div>
          )}
          {(panel === 'subtask' || panel === 'question') && !data.parentId && (
            <div className="dh-panel dh-panel-wide">
              <SubtaskForm key={panel} cardId={card.id} kind={panel === 'question' ? 'question' : 'task'} onDone={() => setPanel(null)} />
            </div>
          )}
        </header>

        {card.activeChildren > 0 && (
          <div className="kids-line" data-testid="card-children">
            <span className="adot adot-running" />
            {t('работают:')}{' '}
            {card.childRoles.length > 0 ? rolesLabel(card.childRoles) : `${card.activeChildren} ${plural(card.activeChildren, 'агент', 'агента', 'агентов')}`}
          </div>
        )}
      </div>

      {layout.collapsed ? (
        <button
          type="button"
          className={card.activity === 'attention' ? 'dside-tab is-attn' : 'dside-tab'}
          onClick={layout.expand}
          title={t('Показать чат')}
          data-testid="chat-expand"
        >
          <Icon name="chat" />
          <span>{t('Чат')}</span>
          {card.activity === 'attention' && <span className="adot adot-attention" />}
        </button>
      ) : (
        <SessionSide
          card={card}
          draftRef={draftRef}
          last={data.lastMessage}
          sent={data.sent}
          now={now}
          layout={layout}
          onSent={(m) => setData((d) => (d ? { ...d, sent: [m, ...d.sent.filter((x) => x.id !== m.id)] } : d))}
        />
      )}

      {!layout.wide && (
        <div className="detail-rest">
          {card.childAsk && <ChildAskForm key={card.childAsk.id} ask={card.childAsk} />}
          <BehindHint card={card} behind={data.git?.behind ?? null} />
          <TerminalBlock
            key={card.id}
            cardId={card.id}
            terminal={data.terminal}
            ended={card.activity === 'ended'}
            onChange={(terminal) => setData((d) => (d ? { ...d, terminal } : d))}
          />
          {(!isChild || tasks.length > 0) && (
            <Section
              title={t('Подзадачи')}
              open={isOpen('tasks')}
              onToggle={() => toggle('tasks')}
              testid="card-tasks"
              aside={
                tasks.length > 0 && (
                  <span className="h2-aside">
                    {working > 0 && t('в работе {n}, ', { n: working })}
                    {t('готово {done} из {total}', { done, total: tasks.length })}
                    {unmerged > 0 && t(', не влито веток: {n}', { n: unmerged })}
                    {target &&
                      data.git?.targetHead &&
                      `${t(', {target} {n} коммитов от {base}', { target, n: data.git.targetCount ?? 0, base: data.board?.base ?? 'base' })}${data.git.pushState ? `, ${data.git.pushState}` : ''}`}
                  </span>
                )
              }
            >
              <div className="panel">
                {tasks.length === 0 ? (
                  <div className="empty">{t('Подзадач нет. Они появятся из одобренных пунктов голосования или из agc tasks push')}</div>
                ) : (
                  <TaskTable
                    tasks={tasks}
                    git={data.git}
                    target={target}
                    agents={childByTask}
                    openAgents={openByTask}
                    endedAgents={endedByTask}
                    filter={taskFilter}
                    onFilter={(f) => {
                      setTaskFilter(f);
                      setSelTask(null);
                    }}
                    selectedId={selTask}
                    shots={shotCounts}
                  />
                )}
              </div>
            </Section>
          )}

          {data.shots.length > 0 && (
            <Section
              title={t('До / после')}
              aside={<span className="h2-aside">{data.shots.length}</span>}
              open={isOpen('shots')}
              onToggle={() => toggle('shots')}
              testid="card-shots"
            >
              <ShotsBlock shots={data.shots} />
            </Section>
          )}

          {data.votes.length > 0 && (
            <Section
              title={t('Голосования')}
              aside={<span className="h2-aside">{activeVotes > 0 ? t('активных {n} из {total}', { n: activeVotes, total: data.votes.length }) : data.votes.length}</span>}
              open={isOpen('votes')}
              onToggle={() => toggle('votes')}
              testid="card-votes"
            >
              <div className="panel">
                {data.votes.map((v) => (
                  <Link key={v.id} to={`/votes/${encodeURIComponent(v.id)}`} className={`vrow vrow-${v.status}`}>
                    <span className="vrow-main">
                      <span className="vrow-title">{v.title}</span>
                      <span className="vrow-sub">
                        <span>{t('{n} пунктов', { n: v.items })}</span>
                      </span>
                    </span>
                    <span className={`vpill vpill-${v.status}`}>{VOTE_STATUS_LABEL[v.status]}</span>
                    <span className="time" title={clock(v.answeredAt ?? v.createdAt)}>
                      {relTime(v.answeredAt ?? v.createdAt, now)}
                    </span>
                  </Link>
                ))}
              </div>
            </Section>
          )}

          {data.board && data.board.later.length > 0 && (
            <>
              <h2>{t('Отложено')}</h2>
              <div className="panel">
                <PlainList items={data.board.later} />
              </div>
            </>
          )}
          {data.board && data.board.rejected.length > 0 && (
            <>
              <h2>{t('Отклонено')}</h2>
              <div className="panel">
                <PlainList items={data.board.rejected} />
              </div>
            </>
          )}
          {data.board && data.board.notes.length > 0 && (
            <>
              <h2>{t('Хвосты и заметки')}</h2>
              <div className="panel">
                <PlainList items={data.board.notes} />
              </div>
            </>
          )}

          <GitBlock data={data} now={now} open={isOpen('commits')} onToggle={() => toggle('commits')} />
        </div>
      )}
    </div>
  );
}
