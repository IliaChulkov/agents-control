import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { projectsAtStart } from '../../shared/home.ts';
import { ShortcutsHelp } from './components/ShortcutsHelp.tsx';
import { OPEN_HELP, useHotkeys } from './hotkeys.ts';
import { Header } from './components/Header.tsx';
import { MobileNav } from './components/MobileNav.tsx';
import { applyAttention } from './favicon.ts';
import { useAppState } from './store.ts';
import { useToast } from './toast.ts';
import { BoardView } from './views/BoardView.tsx';
import { CardView } from './views/CardView.tsx';
import { ArtifactView } from './views/ArtifactView.tsx';
import { DiffView } from './views/DiffView.tsx';
import { InboxView } from './views/InboxView.tsx';
import { JournalView } from './views/JournalView.tsx';
import { BacklogView } from './views/BacklogView.tsx';
import { ProjectsBoardView } from './views/ProjectsBoardView.tsx';
import { boardPaths } from './shortcuts.ts';
import type { LaunchMode } from './launchModel.ts';
import { VoteForm } from './views/VoteForm.tsx';
import { YtBoardView } from './views/YtBoardView.tsx';
import { YtIssueView } from './views/YtIssueView.tsx';
import { VotesList } from './views/VotesList.tsx';
import { isMobile } from './viewport.ts';
import { t } from './i18n.ts';

function ProjectTasksRedirect() {
  const { id } = useParams();
  const { cards, loaded } = useAppState();
  if (!loaded) return <div className="empty empty-big">{t('Загрузка')}</div>;
  const projectId = Number(id);
  const match = Object.values(cards)
    .filter((c) => c.projectId === projectId)
    .sort((a, b) => b.tasks.total - a.tasks.total || b.lastEventAt - a.lastEventAt)[0];
  if (match) return <Navigate to={`/cards/${encodeURIComponent(match.id)}`} replace />;
  return <Navigate to="/" replace />;
}

function StartBoard() {
  const { home, loaded } = useAppState();
  if (!home && !loaded) return <div className="empty empty-big">{t('Загрузка')}</div>;
  return projectsAtStart(home?.start) ? <ProjectsBoardView /> : <BoardView />;
}

export function App() {
  const { cards, home } = useAppState();
  const paths = boardPaths(home?.start);
  const navigate = useNavigate();
  const toast = useToast();
  const { pathname, search } = useLocation();
  const onBoard = pathname === '/' || pathname === '/board' || pathname === '/projects';
  const openLaunch = (mode: LaunchMode) => {
    const params = new URLSearchParams(onBoard ? search : '');
    params.set('new', mode === 'default' ? '1' : mode);
    navigate(`${onBoard ? pathname : '/'}?${params}`, { replace: onBoard });
  };
  const [help, setHelp] = useState(false);
  const attention = Object.values(cards).filter((c) => !c.hidden && c.activity === 'attention').length;

  useEffect(() => {
    if (pathname === '/' && !search && isMobile()) navigate('/inbox', { replace: true });
  }, []);

  useEffect(() => {
    applyAttention(attention);
  }, [attention]);

  useEffect(() => {
    const open = (e: Event) => navigate(`/cards/${encodeURIComponent((e as CustomEvent<string>).detail)}`);
    window.addEventListener('agc:open-card', open);
    return () => window.removeEventListener('agc:open-card', open);
  }, [navigate]);

  useEffect(() => {
    const open = () => setHelp(true);
    window.addEventListener(OPEN_HELP, open);
    return () => window.removeEventListener(OPEN_HELP, open);
  }, []);

  useHotkeys([
    { keys: '?', run: () => setHelp(true) },
    { keys: 'backspace', run: () => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/')), when: pathname !== '/' },
    { keys: 'g b', run: () => navigate(paths.stages) },
    { keys: 'g p', run: () => navigate(paths.projects) },
    { keys: 'g g', run: () => navigate(paths.projects) },
    { keys: 'g v', run: () => navigate('/votes') },
    { keys: 'g y', run: () => navigate('/yt'), when: home?.youtrack === true },
    { keys: 'g i', run: () => navigate('/inbox') },
    { keys: 'g j', run: () => navigate('/journal') },
    { keys: 'g l', run: () => navigate('/backlog') },
    { keys: 'n', run: () => openLaunch('default'), when: !/^\/cards\/[^/]+\/diff$/.test(pathname) },
    { keys: 'n a', run: () => openLaunch('claude') },
    { keys: 'n o', run: () => openLaunch('codex') },
    { keys: 'n m', run: () => openLaunch('quick') },
  ]);

  return (
    <div className="app">
      <Header attention={attention} />
      <div className="page">
        <Routes>
          <Route path="/" element={<StartBoard />} />
          <Route path="/board" element={<BoardView />} />
          <Route path="/projects" element={<ProjectsBoardView />} />
          <Route path="/inbox" element={<InboxView />} />
          <Route path="/journal" element={<JournalView />} />
          <Route path="/backlog" element={<BacklogView />} />
          <Route path="/cards/:id" element={<CardView />} />
          <Route path="/cards/:id/diff" element={<DiffView />} />
          <Route path="/cards/:id/artifacts/:aid" element={<ArtifactView />} />
          <Route path="/projects/:id/tasks" element={<ProjectTasksRedirect />} />
          <Route path="/yt" element={<YtBoardView />} />
          <Route path="/yt/:issueId" element={<YtIssueView />} />
          <Route path="/votes" element={<VotesList />} />
          <Route path="/votes/:id" element={<VoteForm />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
      <MobileNav attention={attention} />
      {help && <ShortcutsHelp pathname={pathname} onClose={() => setHelp(false)} />}
      <div className={toast ? 'toast show' : 'toast'} role="status" aria-live="polite" data-testid="app-toast">
        {toast?.text}
      </div>
    </div>
  );
}
