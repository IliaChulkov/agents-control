import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { YtIssue } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { Md } from '../components/Md.tsx';
import { columnOf } from '../format.ts';
import { useNow } from '../hooks.ts';
import { useHotkeys } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { setAllMode, useAppState } from '../store.ts';
import { showToast } from '../toast.ts';
import { CardTile } from './BoardView.tsx';

export function YtIssueView() {
  const { issueId = '' } = useParams();
  const id = issueId.toUpperCase();
  const { cards } = useAppState();
  const navigate = useNavigate();
  const now = useNow();
  const [issue, setIssue] = useState<YtIssue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    setAllMode(true);
  }, []);

  useEffect(() => {
    let live = true;
    setIssue(null);
    setError(null);
    api
      .ytIssue(id)
      .then((r) => live && setIssue(r))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [id]);

  useHotkeys([{ keys: 'escape', run: () => navigate('/yt') }]);

  const sessions = useMemo(
    () => Object.values(cards).filter((c) => c.issueId === id).sort((a, b) => b.lastEventAt - a.lastEventAt),
    [cards, id],
  );

  const launch = async () => {
    setLaunching(true);
    try {
      const r = await api.ytLaunch(id);
      showToast(t('Сессия запущена: {name}', { name: r.name }));
    } catch (e) {
      showToast(t('Не удалось запустить: {error}', { error: (e as Error).message }), 7000);
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div className="detail" data-testid="yt-issue">
      <Link to="/yt" className="back detail-back" style={{ display: 'inline-block' }}>
        {t('YouTrack доска')}
      </Link>
      <div className="yt-head">
        <h1 className="page-title">
          <span className="yc-id">{id}</span> {issue?.summary ?? ''}
        </h1>
        <div className="yt-meta">
          {issue?.state && <span className="spill">{issue.state}</span>}
          {issue?.priority && <span className="spill">{issue.priority}</span>}
          {issue && (
            <a href={issue.url} target="_blank" rel="noreferrer" className="linkbtn" data-testid="yt-open-external">
              {t('Открыть в YouTrack')} ↗
            </a>
          )}
        </div>
        {error && (
          <div className="yt-err" role="alert" data-testid="yt-issue-error">
            {error}
          </div>
        )}
        {issue?.description && (
          <details className="yt-desc">
            <summary>{t('Описание')}</summary>
            <Md text={issue.description} />
          </details>
        )}
      </div>
      <div className="yt-sessions-bar">
        <h2 className="yt-h2">{t('Сессии агентов')}</h2>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => void launch()} disabled={launching || !issue} title={t('Запустить сессию в папке из youtrack.cwd с описанием задачи')} data-testid="yt-launch">
          {launching ? t('Запускаю') : t('+ Новая сессия по задаче')}
        </button>
      </div>
      {sessions.length === 0 ? (
        <div className="empty" data-testid="yt-no-sessions">
          {t('Сессий по этой задаче нет. Запусти новую, назови ветку с номером {id} или положи сессию с {id} в названии в колонку YouTrack на доске проектов', { id })}
        </div>
      ) : (
        <div className="yt-sessions" data-testid="yt-sessions">
          {sessions.map((c) => (
            <CardTile key={c.id} card={c} column={columnOf(c, now)} now={now} selected={false} />
          ))}
        </div>
      )}
    </div>
  );
}
