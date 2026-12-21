import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type {
  Vote,
  VoteAnswer,
  VoteAnswerRow,
  VoteConfig,
  VoteItem,
  VoteOption,
} from '../../../shared/types.ts';
import { titleIssue } from '../../../shared/issue.ts';
import { ticketUrl } from '../../../shared/tickets.ts';
import { ApiError, api } from '../api.ts';
import { Icon } from '../components/Icon.tsx';
import { Md } from '../components/Md.tsx';
import { useTicketLinks } from '../components/TicketTitle.tsx';
import { clock } from '../format.ts';
import { useArmed } from '../hooks.ts';
import { blurActive, focusByTestId, isTyping, useHotkeys } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { usePopover } from '../popover.ts';
import { useAppState } from '../store.ts';
import { VOTE_STATUS_LABEL } from './VotesList.tsx';

interface Entry {
  decision: string;
  comment: string;
}

type FormState = Record<string, Entry>;

const DEFAULT_DECISIONS: VoteOption[] = [
  { key: 'approve', label: t('👍 Делаем') },
  { key: 'reject', label: t('👎 Не делаем') },
  { key: 'discuss', label: t('💬 Обсудить') },
  { key: 'later', label: t('⏳ Позже') },
];

const TONE_SLOTS = ['t1', 't2', 't3', 't4', 't5', 't6'];

function decisionsOf(config: VoteConfig): VoteOption[] {
  return config.decisions && config.decisions.length > 0 ? config.decisions : DEFAULT_DECISIONS;
}

function optionsOf(item: VoteItem, decisions: VoteOption[]): VoteOption[] {
  return item.options && item.options.length > 0 ? item.options : decisions;
}

function draftKey(id: string) {
  return `agc-vote:${id}`;
}

function readDraft(id: string): { at: number; state: FormState } | null {
  try {
    const raw = localStorage.getItem(draftKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: number; state?: FormState };
    if (!parsed || typeof parsed.state !== 'object' || parsed.state === null) return null;
    return { at: Number(parsed.at) || 0, state: parsed.state };
  } catch {
    return null;
  }
}

function writeDraft(id: string, state: FormState) {
  try {
    localStorage.setItem(draftKey(id), JSON.stringify({ at: Date.now(), state }));
  } catch {
    return;
  }
}

function clearDraft(id: string) {
  try {
    localStorage.removeItem(draftKey(id));
  } catch {
    return;
  }
}

const PANEL_OPEN_KEY = 'agc-vote-panel-open';

function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(PANEL_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function writePanelOpen(open: boolean) {
  try {
    localStorage.setItem(PANEL_OPEN_KEY, open ? '1' : '0');
  } catch {
    return;
  }
}

const LINK_URL = /https?:\/\/[^\s<>()\]]+/g;

/** A link to the issue from the vote text: its URL names the issue id, e.g. `.../issue/ABC-12`. */
function issueLinkIn(id: string, texts: (string | undefined)[]): string | null {
  const re = new RegExp(`(^|[^A-Za-z0-9-])${id}($|[^A-Za-z0-9])`, 'i');
  for (const text of texts) {
    for (const m of text?.matchAll(LINK_URL) ?? []) {
      if (re.test(m[0].replace(/^https?:\/\/[^/]+/, ''))) return m[0];
    }
  }
  return null;
}

// The issue id in the title links to the issue: a link from the vote text wins, else the tracker from config.json `tickets`.
function VoteTitle({ config }: { config: VoteConfig }) {
  const links = useTicketLinks();
  const title = config.title;
  const at = titleIssue(title);
  if (!at) return <>{title}</>;
  const dash = at.id.lastIndexOf('-');
  const url =
    issueLinkIn(at.id, [config.intro, config.source, ...config.items.map((it) => it.body)]) ??
    ticketUrl({ id: at.id, prefix: at.id.slice(0, dash), n: at.id.slice(dash + 1) }, links);
  if (!url) return <>{title}</>;
  return (
    <>
      {title.slice(0, at.start)}
      <a href={url} target="_blank" rel="noreferrer" className="dh-title-issue" title={t('Открыть {id} в трекере', { id: at.id })} data-testid="vote-title-issue">
        {title.slice(at.start, at.end)}
      </a>
      {title.slice(at.end)}
    </>
  );
}

function importAnswer(answer: VoteAnswer): FormState {
  const next: FormState = {};
  for (const [k, rows] of Object.entries(answer)) {
    if (!Array.isArray(rows)) continue;
    for (const r of rows as VoteAnswerRow[]) {
      if (r && r.id != null) next[r.id] = { decision: k === 'comment_only' ? '' : k, comment: r.comment || '' };
    }
  }
  return next;
}

function initialState(vote: Vote): FormState {
  const draft = readDraft(vote.id);
  if (vote.status === 'answered' && vote.answer) {
    if (!draft || draft.at < (vote.answeredAt ?? 0)) return importAnswer(vote.answer);
  }
  return draft ? draft.state : {};
}

function allDecisionKeys(config: VoteConfig): VoteOption[] {
  const seen = new Map<string, string>();
  for (const d of [...decisionsOf(config), ...config.items.flatMap((i) => i.options || [])]) {
    if (!seen.has(d.key)) seen.set(d.key, d.label);
  }
  return [...seen].map(([key, label]) => ({ key, label }));
}

function buildAnswer(config: VoteConfig, state: FormState): VoteAnswer {
  const counts: Record<string, number> = {};
  const out: Record<string, unknown> = {
    title: config.title,
    source: config.source || undefined,
    exported_at: new Date().toISOString(),
    counts,
  };
  const groups: Record<string, VoteAnswerRow[]> = {};
  const commentOnly: VoteAnswerRow[] = [];
  for (const d of allDecisionKeys(config)) groups[d.key] = [];
  for (const item of config.items) {
    const st = state[item.id];
    if (!st) continue;
    const comment = (st.comment || '').trim();
    const row: VoteAnswerRow = { id: item.id, title: item.title.replace(/\*\*|`/g, '') };
    if (comment) row.comment = comment;
    if (st.decision) (groups[st.decision] ||= []).push(row);
    else if (comment) commentOnly.push(row);
  }
  for (const [k, rows] of Object.entries(groups)) {
    out[k] = rows;
    counts[k] = rows.length;
  }
  out.comment_only = commentOnly;
  counts.comment_only = commentOnly.length;
  counts.unanswered = config.items.filter((i) => !i.done && !state[i.id]?.decision).length;
  return out as VoteAnswer;
}

export function VoteForm() {
  const { id } = useParams();
  const { voteRev, epoch } = useAppState();
  const [vote, setVote] = useState<Vote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rev = id ? voteRev[id] || 0 : 0;

  useEffect(() => {
    setVote(null);
    setError(null);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let dead = false;
    api
      .vote(id)
      .then((v) => {
        if (dead) return;
        setVote(v);
        setError(null);
      })
      .catch((e) => {
        if (dead) return;
        if (e instanceof ApiError && e.status === 404) setVote(null);
        setError(e instanceof ApiError && e.status === 404 ? t('Голосование удалено или не найдено') : e instanceof ApiError ? e.message : t('Не удалось загрузить голосование'));
      });
    return () => {
      dead = true;
    };
  }, [id, rev, epoch]);

  if (error && !vote) {
    return (
      <div className="votes-page">
        <Link to="/votes" className="back">
          {t('Все голосования')}
        </Link>
        <div className="empty empty-big">{error}</div>
      </div>
    );
  }
  if (!vote) {
    return (
      <div className="votes-page">
        <div className="empty empty-big">{t('Загрузка')}</div>
      </div>
    );
  }
  return <VoteFormBody key={vote.id} vote={vote} onSaved={setVote} />;
}

interface ItemViewProps {
  item: VoteItem;
  entry: Entry | undefined;
  decisions: VoteOption[];
  tones: Record<string, string>;
  placeholder: string;
  selected: boolean;
  editing: boolean;
  onDecide: (id: string, key: string) => void;
  onComment: (id: string, text: string) => void;
  onSelect: (id: string) => void;
  onEdit: (id: string | null) => void;
}

const LEAD_EMOJI = /^(\p{Extended_Pictographic}\uFE0F?)\s*(.+)$/u;

function AutoTextarea({
  value,
  placeholder,
  onChange,
  testId,
  autoFocus,
  onBlur,
}: {
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
  testId: string;
  autoFocus?: boolean;
  onBlur?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="input vcomment"
      rows={1}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      autoFocus={autoFocus}
      onBlur={onBlur}
      data-testid={testId}
    />
  );
}

const ItemView = memo(function ItemView({
  item,
  entry,
  decisions,
  tones,
  placeholder,
  selected,
  editing,
  onDecide,
  onComment,
  onSelect,
  onEdit,
}: ItemViewProps) {
  const [expanded, setExpanded] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!selected) return;
    setExpanded(true);
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const decision = entry?.decision ?? '';
  const comment = entry?.comment ?? '';
  const body = item.body || '';
  const long = body.length > 260 && !/```|!\[/.test(body);
  const tid = item.id.replace(/[^A-Za-z0-9_-]/g, '-');
  const style = decision ? ({ '--tone': `var(--${tones[decision] ?? 't4'})`, '--tone-bg': `var(--${tones[decision] ?? 't4'}-bg)` } as CSSProperties) : undefined;
  const tags = (item.tags || []).map((tag) => (typeof tag === 'string' ? { text: tag, tone: undefined } : tag));
  const options = optionsOf(item, decisions);
  const standard = options.length === DEFAULT_DECISIONS.length && options.every((d, i) => !d.body && d.label === DEFAULT_DECISIONS[i].label);
  const cls = ['vitem', standard ? 'is-standard' : '', decision ? 'is-decided' : '', item.done ? 'is-done' : '', selected ? 'is-selected' : ''].filter(Boolean).join(' ');
  const opts = options.map((d, n) => ({ d, n }));
  const choices = opts.filter(({ d }) => d.body);
  const plain = opts.filter(({ d }) => !d.body);
  const keyId = (key: string) => key.replace(/[^A-Za-z0-9_-]/g, '-');
  const toneStyle = (key: string) => {
    const slot = tones[key] ?? 't4';
    return { '--tone': `var(--${slot})`, '--tone-bg': `var(--${slot}-bg)` } as CSSProperties;
  };
  const showNote = editing || comment.trim() !== '';
  const decisionButton = (d: VoteOption, n: number, seg: boolean) => {
    const m = seg ? LEAD_EMOJI.exec(d.label) : null;
    return (
      <button
        key={d.key}
        type="button"
        className={seg ? (m ? 'vseg-btn has-emoji' : 'vseg-btn') : 'vdec'}
        aria-pressed={decision === d.key}
        aria-label={d.label}
        title={n < 9 ? `${d.label} (${n + 1})` : d.label}
        style={toneStyle(d.key)}
        onClick={() => {
          onSelect(item.id);
          onDecide(item.id, d.key);
        }}
        data-testid={`vote-item-${tid}-${keyId(d.key)}-button`}
      >
        {selected && n < 9 && <kbd className="vdec-n">{n + 1}</kbd>}
        {m ? (
          <>
            <span className="vseg-emoji">{m[1]}</span>
            <span className="vseg-text">{m[2]}</span>
          </>
        ) : (
          d.label
        )}
      </button>
    );
  };
  return (
    <article
      ref={ref}
      className={cls}
      style={style}
      onMouseDown={() => {
        wasEditing.current = editing;
      }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a, button, textarea, input, .vchoices, .vnote')) return;
        if (window.getSelection()?.toString()) return;
        onSelect(item.id);
        onEdit(wasEditing.current ? null : item.id);
      }}
      title={t('Клик: комментарий')}
      data-testid={`vote-item-${tid}`}
    >
      <span className="vid">{item.id}</span>
      <div className="vrow-text">
        <div className="vitem-head">
          <span className="vtitle">
            <Md text={item.title} />
          </span>
          {tags.map((tag, i) => (
            <span key={i} className={`vtag${tag.tone ? ` tone-${tag.tone}` : ''}`}>
              {tag.text}
            </span>
          ))}
          {item.done && <span className="vtag tone-ok">{t('сделано')}</span>}
        </div>
        {body && (
          <div className={long && !expanded ? 'vbody clamp' : 'vbody'}>
            <Md text={body} />
          </div>
        )}
        {long && !expanded && (
          <button type="button" className="linkbtn" onClick={() => setExpanded(true)} data-testid={`vote-item-${tid}-more-button`}>
            {t('показать целиком')}
          </button>
        )}
      </div>
      {plain.length > 0 && (
        <div className="vseg" role="group" aria-label={t('Решение по {id}', { id: item.id })}>
          {plain.map(({ d, n }) => decisionButton(d, n, true))}
        </div>
      )}
      <button
        type="button"
        className={showNote ? 'icon-btn vseg-note is-on' : 'icon-btn vseg-note'}
        aria-pressed={editing}
        aria-label={t('Комментарий к {id}', { id: item.id })}
        title={t('Комментарий (Enter)')}
        onClick={(e) => {
          onSelect(item.id);
          onEdit((e.detail === 0 ? editing : wasEditing.current) ? null : item.id);
        }}
        data-testid={`vote-item-${tid}-comment-button`}
      >
        <Icon name="edit" />
      </button>
      {choices.length > 0 && (
        <div className="vchoices vrow-wide" data-testid={`vote-item-${tid}-choices`}>
          {choices.map(({ d, n }) => (
            <div
              key={d.key}
              className={decision === d.key ? 'vchoice is-picked' : 'vchoice'}
              style={toneStyle(d.key)}
              onClick={(e) => {
                if (!(e.target as HTMLElement).closest('a, button')) {
                  onSelect(item.id);
                  onDecide(item.id, d.key);
                }
              }}
              data-testid={`vote-item-${tid}-${keyId(d.key)}-choice`}
            >
              {decisionButton(d, n, false)}
              <div className="vchoice-body">
                <Md text={d.body ?? ''} />
              </div>
            </div>
          ))}
        </div>
      )}
      {showNote && (
        <div className="vnote vrow-wide">
          <div className="vnote-label">{t('Комментарий к {id}', { id: item.id })}</div>
          <AutoTextarea
            value={comment}
            placeholder={item.placeholder || placeholder}
            onChange={(v) => onComment(item.id, v)}
            autoFocus={editing}
            onBlur={() => {
              if (editing) onEdit(null);
            }}
            testId={`vote-item-${tid}-comment-input`}
          />
        </div>
      )}
    </article>
  );
});

function VoteFormBody({ vote, onSaved }: { vote: Vote; onSaved: (v: Vote) => void }) {
  const config = vote.config;
  const items = config.items;
  const decisions = useMemo(() => decisionsOf(config), [config]);
  const keys = useMemo(() => allDecisionKeys(config), [config]);
  const tones = useMemo(() => {
    const map: Record<string, string> = {};
    let n = 0;
    for (const d of keys) map[d.key] = TONE_SLOTS[n++ % TONE_SLOTS.length];
    return map;
  }, [keys]);
  const placeholder = config.comment_placeholder || t('Комментарий (необязательно)');
  const sections = useMemo(() => [...new Set(items.map((i) => i.section).filter((s): s is string => !!s))], [items]);
  const hasDone = items.some((i) => i.done);

  const [state, setState] = useState<FormState>(() => initialState(vote));
  const dirty = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [q, setQ] = useState('');
  const [section, setSection] = useState('');
  const [filter, setFilter] = useState('');
  const [showDone, setShowDone] = useState(false);
  const actions = usePopover(210, 120);
  const [panelOpen, setPanelOpenState] = useState(readPanelOpen);
  const setPanelOpen = useCallback((open: boolean) => {
    setPanelOpenState(open);
    writePanelOpen(open);
  }, []);
  const openPanelAndFocus = (testId: string, select = false) => {
    if (panelOpen) {
      focusByTestId(testId, select);
      return;
    }
    setPanelOpen(true);
    requestAnimationFrame(() => focusByTestId(testId, select));
  };
  const [sending, setSending] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [armed, arm, disarm] = useArmed();
  const [delArmed, delArm, delDisarm] = useArmed();
  const [selId, setSelId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!dirty.current) return;
    writeDraft(vote.id, state);
  }, [state, vote.id]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 1800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const onDecide = useCallback((id: string, key: string) => {
    dirty.current = true;
    setState((prev) => {
      const cur = prev[id] ?? { decision: '', comment: '' };
      return { ...prev, [id]: { ...cur, decision: cur.decision === key ? '' : key } };
    });
  }, []);

  const onComment = useCallback((id: string, text: string) => {
    dirty.current = true;
    setState((prev) => {
      const cur = prev[id] ?? { decision: '', comment: '' };
      return { ...prev, [id]: { ...cur, comment: text } };
    });
  }, []);

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    return items.filter((item) => {
      const st = state[item.id];
      if (item.done && !showDone) return false;
      if (section && item.section !== section) return false;
      if (filter === 'none' && st?.decision) return false;
      if (filter === 'comment' && !(st?.comment || '').trim()) return false;
      if (filter && filter !== 'none' && filter !== 'comment' && st?.decision !== filter) return false;
      if (query && !`${item.id} ${item.title} ${item.body || ''} ${item.group || ''}`.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [items, state, q, section, filter, showDone]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    let none = 0;
    for (const i of items) {
      if (i.done) continue;
      const d = state[i.id]?.decision;
      if (d) c[d] = (c[d] || 0) + 1;
      else none++;
    }
    return { c, none, done: items.filter((i) => i.done).length };
  }, [items, state]);

  const progress = (sec: string) => {
    const all = items.filter((i) => i.section === sec && !i.done);
    return `${all.filter((i) => state[i.id]?.decision).length} / ${all.length}`;
  };

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const saved = await api.answer(vote.id, buildAnswer(config, stateRef.current));
      onSaved(saved);
      setSentAt(Date.now());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setSending(false);
    }
  };

  const copy = async () => {
    const text = JSON.stringify(buildAnswer(config, stateRef.current), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setToast(t('JSON скопирован'));
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.append(ta);
      ta.select();
      try {
        document.execCommand('copy');
        setToast(t('JSON скопирован'));
      } catch {
        setToast(t('Не удалось скопировать'));
      }
      ta.remove();
    }
  };

  const reset = () => {
    delDisarm();
    if (!armed) {
      if (!actions.open) setToast(t('Сбросить ответы (Shift+R, нажать дважды)'));
      arm();
      return;
    }
    actions.setOpen(false);
    dirty.current = false;
    clearDraft(vote.id);
    setState({});
    disarm();
    setToast(t('Сброшено'));
  };

  const remove = async () => {
    disarm();
    if (!delArmed) {
      delArm();
      return;
    }
    delDisarm();
    actions.setOpen(false);
    try {
      await api.deleteVote(vote.id);
      clearDraft(vote.id);
      navigate('/votes');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось удалить'));
    }
  };

  const closed = vote.status === 'closed';
  const total = items.length - counts.done;
  const answered = total - counts.none;
  const progressLabel = t('ответил {n} из {total}', { n: answered, total });
  const filterCount = [q.trim(), section, filter, showDone].filter(Boolean).length;
  const filterKeys = useMemo(() => {
    const used = new Map<string, VoteOption>();
    for (const item of items) {
      for (const option of optionsOf(item, decisions)) {
        if (!used.has(option.key)) used.set(option.key, option);
      }
    }
    return [...used.values()];
  }, [items, decisions]);

  const selIdx = selId ? visible.findIndex((i) => i.id === selId) : -1;
  const selItem = selIdx >= 0 ? visible[selIdx] : null;

  const moveSel = (d: number) => {
    if (visible.length === 0) return;
    const next = selIdx < 0 ? (d > 0 ? 0 : visible.length - 1) : Math.max(0, Math.min(visible.length - 1, selIdx + d));
    setSelId(visible[next].id);
  };

  const decideBy = (n: number) => {
    if (!selItem) return;
    const opt = optionsOf(selItem, decisions)[n];
    if (opt) onDecide(selItem.id, opt.key);
  };

  const focusComment = () => {
    if (!selItem) return;
    if (editId === selItem.id) focusByTestId(`vote-item-${selItem.id.replace(/[^A-Za-z0-9_-]/g, '-')}-comment-input`);
    else setEditId(selItem.id);
  };

  useHotkeys([
    { keys: 'j', run: () => moveSel(1) },
    { keys: 'arrowdown', run: () => moveSel(1) },
    { keys: 'k', run: () => moveSel(-1) },
    { keys: 'arrowup', run: () => moveSel(-1) },
    { keys: 'c', run: focusComment, when: !!selItem },
    { keys: 'enter', run: focusComment, when: !!selItem },
    { keys: '/', run: () => openPanelAndFocus('vote-search-input', true) },
    { keys: 'f', run: () => openPanelAndFocus('vote-filter-select') },
    { keys: 'h', run: () => setPanelOpen(!panelOpen) },
    { keys: 'd', run: () => setShowDone((v) => !v), when: hasDone },
    { keys: 'mod+enter', run: () => void send(), typing: true, when: !closed && !sending },
    { keys: 'shift+c', run: () => void copy() },
    { keys: 'shift+r', run: reset },
    {
      keys: 'escape',
      typing: true,
      run: () => {
        if (isTyping(document.activeElement)) blurActive();
        else navigate('/votes');
      },
    },
    ...Array.from({ length: 9 }, (_, n) => ({ keys: String(n + 1), run: () => decideBy(n), when: !!selItem })),
  ]);
  const sentLabel = sentAt ?? (vote.status === 'answered' ? vote.answeredAt : null);

  const blocks: React.ReactNode[] = [];
  let curSection: string | null = null;
  let curGroup: string | null = null;
  let box: React.ReactNode[] = [];
  const flush = () => {
    if (box.length === 0) return;
    blocks.push(
      <div key={`box-${blocks.length}`} className="vbox">
        {box}
      </div>,
    );
    box = [];
  };
  for (const item of visible) {
    if ((item.section || '') !== curSection) {
      flush();
      curSection = item.section || '';
      curGroup = null;
      if (curSection) {
        blocks.push(
          <h2 key={`s-${curSection}`} className="vsection">
            {curSection}
            <span className="vprog">{progress(curSection)}</span>
          </h2>,
        );
      }
    }
    if (item.group && item.group !== curGroup) {
      curGroup = item.group;
      box.push(
        <h3 key={`g-${curSection}-${curGroup}`} className="vgroup">
          {curGroup}
        </h3>,
      );
    }
    box.push(
      <ItemView
        key={item.id}
        item={item}
        entry={state[item.id]}
        decisions={decisions}
        tones={tones}
        placeholder={placeholder}
        selected={item.id === selId}
        editing={item.id === editId}
        onDecide={onDecide}
        onComment={onComment}
        onSelect={setSelId}
        onEdit={setEditId}
      />,
    );
  }
  flush();

  return (
    <div className="vote">
      <div className="vote-head">
        <div className="vote-wrap">
          <div className="vote-title-row">
            <Link to="/votes" className="vote-back" title={t('Все голосования')} aria-label={t('Все голосования')}>
              <Icon name="chevron" />
            </Link>
            <h1 className="vote-title">
              <VoteTitle config={config} />
            </h1>
            <span className={`vpill vpill-${vote.status}`}>{VOTE_STATUS_LABEL[vote.status]}</span>
            <span className="vote-mini" data-testid="vote-mini-counts" title={progressLabel}>
              <progress max={total || 1} value={answered} aria-label={progressLabel} />
              {t('{n} из {total}', { n: answered, total })}
            </span>
            <button
              type="button"
              className={panelOpen || filterCount ? 'btn btn-sm vote-filters is-on' : 'btn btn-sm vote-filters'}
              onClick={() => setPanelOpen(!panelOpen)}
              aria-expanded={panelOpen}
              aria-label={t('Поиск и фильтры')}
              title={t('Поиск и фильтры') + ' (H)'}
              aria-keyshortcuts="H"
              data-testid="vote-panel-toggle"
            >
              <Icon name="tune" />
              <span>{t('Фильтры')}</span>
              {filterCount > 0 && <b>{filterCount}</b>}
            </button>
            <button
              type="button"
              ref={actions.btnRef}
              className="btn btn-sm vote-more"
              aria-label={t('Действия с голосованием')}
              title={t('Действия с голосованием')}
              aria-expanded={actions.open}
              onClick={() => {
                disarm();
                delDisarm();
                actions.setOpen(!actions.open);
              }}
              data-testid="vote-actions-button"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                {[3, 8, 13].map((x) => <circle key={x} cx={x} cy="8" r="1.4" />)}
              </svg>
            </button>
            {actions.open && (
              <div className="af-pop cm" ref={actions.popRef} style={actions.pos}>
                <button type="button" className="cm-item" onClick={() => { actions.setOpen(false); void copy(); }} title={t('Скопировать JSON (Shift+C)')} data-testid="vote-copy-json-button">
                  {t('Скопировать JSON')}
                </button>
                <button type="button" className={armed ? 'cm-item sent-err' : 'cm-item'} onClick={reset} title={t('Сбросить ответы (Shift+R, нажать дважды)')} data-testid="vote-reset-button">
                  {armed ? t('Точно сбросить?') : t('Сбросить')}
                </button>
                <button type="button" className="cm-item sent-err" onClick={() => void remove()} title={t('Удалить голосование совсем (нажать дважды)')} data-testid="vote-delete-button">
                  {delArmed ? t('Точно удалить?') : t('Удалить')}
                </button>
              </div>
            )}
            {!closed && (
              <button type="button" className="btn btn-sm btn-primary vote-send" onClick={send} disabled={sending} title={t('Отправить агенту (⌘Enter)')} aria-keyshortcuts="Meta+Enter" data-testid="vote-send-button">
                {sending ? t('Отправляю') : sentLabel ? t('Отправить еще раз') : t('Отправить агенту')}
              </button>
            )}
          </div>
          {panelOpen && (
            <div className="vbar">
              <input
                type="search"
                className="input vbar-search"
                inputMode="search"
                enterKeyHint="search"
                placeholder={t('Поиск по id, названию, тексту (/)')}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                data-testid="vote-search-input"
              />
              {sections.length > 1 && (
                <select className="input" value={section} onChange={(e) => setSection(e.target.value)} aria-label={t('Все разделы')} data-testid="vote-section-select">
                  <option value="">{t('Все разделы')}</option>
                  {sections.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              )}
              <select className="input" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('Фильтр по решению')} data-testid="vote-filter-select">
                <option value="">{t('Все')}</option>
                <option value="none">{t('Без ответа')} ({counts.none})</option>
                {filterKeys.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}{counts.c[d.key] ? ` (${counts.c[d.key]})` : ''}
                  </option>
                ))}
                <option value="comment">{t('С комментарием')}</option>
              </select>
              {hasDone && (
                <label className="chk">
                  <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} data-testid="vote-show-done-checkbox" />
                  {t('сделанные')}
                </label>
              )}
            </div>
          )}
          <div className="vote-notices">
            {sentLabel && !error && (
              <span className="sent-note">{t('Отправлено агенту в {time}. Ответ можно поправить и отправить заново', { time: clock(sentLabel) })}</span>
            )}
            {sentAt && !error && (
              <span className="sent-hint" data-testid="vote-sent-hint">
                {t('Одобренные пункты агент превратит в подзадачи')}
                {vote.sessionId ? (
                  <>
                    {' '}
                    <Link to={`/cards/${encodeURIComponent(vote.sessionId)}`}>{t('карточки')}</Link>
                  </>
                ) : (
                  ` ${t('карточки')}`
                )}
              </span>
            )}
            {closed && <span className="sent-note">{t('Голосование закрыто, ответ уже не принимается')}</span>}
            {error && <span className="sent-err">{error}</span>}
          </div>
        </div>
      </div>
      <div className="vote-wrap vote-list">
        {config.intro && <Md text={config.intro} className="vote-intro" />}
        {blocks.length > 0 ? blocks : <div className="empty">{t('Ничего не найдено')}</div>}
      </div>
      {!closed && (
        <div className="vote-dock" data-testid="vote-dock">
          <span className="sub">{progressLabel}</span>
          <button type="button" className="btn btn-primary" onClick={send} disabled={sending} data-testid="vote-dock-send">
            {sending ? t('Отправляю') : sentLabel ? t('Отправить еще раз') : t('Отправить агенту')}
          </button>
        </div>
      )}
      <div className={toast ? 'toast show' : 'toast'} role="status">
        {toast}
      </div>
    </div>
  );
}
