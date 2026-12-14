import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties, DragEvent } from 'react';
import { Link } from 'react-router';
import type { Card, YtBoard, YtIssue } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { ActivityDot } from '../components/ActivityDot.tsx';
import { plural } from '../format.ts';
import { useHotkeys } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { setAllMode, useAppState } from '../store.ts';
import { showToast } from '../toast.ts';

const OTHER = t('Прочее');
const REFRESH_MS = 60_000;

function sessionsOf(cards: Record<string, Card>): Map<string, Card[]> {
  const m = new Map<string, Card[]>();
  for (const c of Object.values(cards)) {
    if (!c.issueId) continue;
    const list = m.get(c.issueId) ?? [];
    list.push(c);
    m.set(c.issueId, list);
  }
  return m;
}

function IssueTile({ issue, sessions, dragging, onDragStart, onDragEnd }: { issue: YtIssue; sessions: Card[]; dragging: boolean; onDragStart: (e: DragEvent) => void; onDragEnd: () => void }) {
  const live = sessions.filter((c) => c.activity !== 'ended');
  const lead = live.find((c) => c.activity === 'attention') ?? live.find((c) => c.activity === 'running') ?? live[0];
  const to = `/yt/${encodeURIComponent(issue.id)}`;
  return (
    <div className={`kc yc${dragging ? ' is-dragging' : ''}`} draggable onDragStart={onDragStart} onDragEnd={onDragEnd} data-testid={`yt-card-${issue.id}`}>
      <div className="kc-top">
        <Link to={to} className="yc-id" draggable={false}>
          {issue.id}
        </Link>
        {issue.priority && <span className="spill">{issue.priority}</span>}
        <a href={issue.url} target="_blank" rel="noreferrer" className="yc-ext" draggable={false} title={t('Открыть в YouTrack')}>
          ↗
        </a>
      </div>
      <Link to={to} className="kc-title" draggable={false} title={issue.summary}>
        {issue.summary}
      </Link>
      <div className="kc-foot">
        {issue.state && <span className="spill">{issue.state}</span>}
        {sessions.length > 0 && (
          <span className="kc-kids" title={t('Сессии агентов по этой задаче')}>
            {lead && <ActivityDot activity={lead.activity} />}
            {sessions.length} {plural(sessions.length, 'сессия', 'сессии', 'сессий')}
          </span>
        )}
      </div>
    </div>
  );
}

export function YtBoardView() {
  const { cards } = useAppState();
  const [board, setBoard] = useState<YtBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [moved, setMoved] = useState<Record<string, string>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);

  useEffect(() => {
    setAllMode(true);
  }, []);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    try {
      setBoard(await api.ytBoard(refresh));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(false);
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useHotkeys([{ keys: 'r', run: () => void load(true) }]);

  const sessions = useMemo(() => sessionsOf(cards), [cards]);

  const columnOf = useCallback(
    (issue: YtIssue): string => moved[issue.id] ?? board?.columns.find((c) => issue.state != null && c.states.includes(issue.state))?.name ?? OTHER,
    [board, moved],
  );

  const grouped = useMemo(() => {
    const m = new Map<string, YtIssue[]>();
    for (const issue of board?.issues ?? []) {
      const name = columnOf(issue);
      m.set(name, [...(m.get(name) ?? []), issue]);
    }
    return m;
  }, [board, columnOf]);

  const move = async (issue: YtIssue, column: string) => {
    if (column === OTHER || columnOf(issue) === column) return;
    const before = moved[issue.id];
    setMoved((m) => ({ ...m, [issue.id]: column }));
    try {
      const saved = await api.ytMove(issue.id, column);
      showToast(`${issue.id}: ${saved.state ?? column}`);
      await load(true);
    } catch (e) {
      showToast(t('Не удалось перенести {id}: {error}', { id: issue.id, error: (e as Error).message }), 7000);
    } finally {
      setMoved((m) => {
        const next = { ...m };
        if (before != null) next[issue.id] = before;
        else delete next[issue.id];
        return next;
      });
    }
  };

  if (!board) {
    return (
      <div className="kb">
        <div className="empty empty-big" data-testid="yt-state">
          {error ?? t('Загрузка')}
        </div>
      </div>
    );
  }

  if (!board.configured) {
    return (
      <div className="kb">
        <div className="empty empty-big" data-testid="yt-not-configured">
          <p>{t('YouTrack доска не настроена. Добавь в ~/.agents-control/config.json блок и перезапусти сервис (/agents-stop, /agents-start):')}</p>
          <pre className="yt-conf">{`"youtrack": {\n  "query": "for: me #Unresolved",\n  "agile": "123-45",\n  "cwd": "~/projects/my-project"\n}`}</pre>
          <p>{t('Токен берется из файла с YOUTRACK_TOKEN и YOUTRACK_URL, по умолчанию ~/.agents-control/youtrack.env (поле envFile).')}</p>
        </div>
      </div>
    );
  }

  const names = [...board.columns.map((c) => c.name), OTHER].filter((n) => (grouped.get(n)?.length ?? 0) > 0 || (dragId != null && n !== OTHER));
  const template = names.map((n) => ((grouped.get(n)?.length ?? 0) === 0 ? 'var(--col-empty-drop)' : 'minmax(var(--col-min), 1fr)')).join(' ');
  const total = board.issues.length;

  return (
    <div className="kb">
      <div className="kb-bar">
        <span className="kb-waiting is-zero" data-testid="yt-counter">
          {total} {plural(total, 'задача', 'задачи', 'задач')}
        </span>
        <button type="button" className="btn btn-sm" onClick={() => void load(true)} disabled={loading} title={t('Обновить из YouTrack (R)')} data-testid="yt-refresh">
          {loading ? t('Обновляю') : t('Обновить')}
        </button>
        {error && (
          <span className="yt-err" role="alert" data-testid="yt-error">
            {error}
          </span>
        )}
      </div>
      {total === 0 && dragId == null ? (
        <div className="empty empty-big" data-testid="yt-empty">
          {t('По запросу задач нет')}
        </div>
      ) : (
        <div className="kb-cols" style={{ '--tpl': template, '--col-empty-drop': '150px' } as CSSProperties}>
          {names.map((name) => {
            const list = grouped.get(name) ?? [];
            const canDrop = dragId != null && name !== OTHER;
            return (
              <section
                key={name}
                className={`kb-col${list.length === 0 ? ' is-empty is-target' : ''}${overCol === name && canDrop ? ' is-over' : ''}`}
                aria-label={name}
                data-testid={`yt-column-${name}`}
                onDragOver={(e) => {
                  if (!canDrop) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (overCol !== name) setOverCol(name);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null) && overCol === name) setOverCol(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const issue = board.issues.find((i) => i.id === dragId);
                  setDragId(null);
                  setOverCol(null);
                  if (issue) void move(issue, name);
                }}
              >
                <header className="kb-col-head">
                  <span className="kb-col-name">{name}</span>
                  <span className="kb-col-n">{list.length}</span>
                </header>
                {list.length > 0 && (
                  <div className="kb-list">
                    {list.map((issue) => (
                      <IssueTile
                        key={issue.id}
                        issue={issue}
                        sessions={sessions.get(issue.id) ?? []}
                        dragging={dragId === issue.id}
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/plain', issue.id);
                          e.dataTransfer.effectAllowed = 'move';
                          setDragId(issue.id);
                        }}
                        onDragEnd={() => {
                          setDragId(null);
                          setOverCol(null);
                        }}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
