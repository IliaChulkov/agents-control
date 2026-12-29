import { t } from '../i18n.ts';
import { Link, useLocation } from 'react-router';
import { boardPaths } from '../shortcuts.ts';
import { useAppState } from '../store.ts';
import { Icon, type IconName } from './Icon.tsx';

interface Tab {
  to: string;
  label: string;
  icon: IconName;
  active: boolean;
  badge?: number;
  testId: string;
}

export function MobileNav({ attention }: { attention: number }) {
  const { votes, home, backlog } = useAppState();
  const { pathname } = useLocation();
  const start = home?.start;
  const paths = boardPaths(start);
  const openVotes = votes.filter((v) => v.status === 'open').length;
  const boards: Tab[] = [
    { to: paths.projects, label: home?.title ?? t('Проекты'), icon: 'projects', active: pathname === paths.projects || pathname === '/projects', testId: 'mnav-projects' },
    { to: paths.stages, label: t('Доска'), icon: 'board', active: pathname === paths.stages || pathname === '/board', testId: 'mnav-board' },
  ];
  if (!start) boards.reverse();
  const tabs: Tab[] = [
    { to: '/inbox', label: t('Входящие'), icon: 'inbox', active: pathname === '/inbox', badge: attention, testId: 'mnav-inbox' },
    ...boards,
    { to: '/votes', label: t('Голосования'), icon: 'vote', active: pathname.startsWith('/votes'), badge: openVotes, testId: 'mnav-votes' },
    { to: '/journal', label: t('Журнал'), icon: 'journal', active: pathname === '/journal', testId: 'mnav-journal' },
    { to: '/backlog', label: t('Бэклог'), icon: 'note', active: pathname === '/backlog', badge: backlog.filter((i) => i.state === 'open').length, testId: 'mnav-backlog' },
  ];

  return (
    <nav className="mnav" aria-label={t('Разделы')} data-testid="mobile-nav">
      {tabs.map((t) => (
        <Link key={t.to} to={t.to} className={t.active ? 'mnav-link is-active' : 'mnav-link'} aria-current={t.active ? 'page' : undefined} data-testid={t.testId}>
          <span className="mnav-icon">
            <Icon name={t.icon} />
            {!!t.badge && <span className="badge badge-attn mnav-badge">{t.badge}</span>}
          </span>
          <span className="mnav-label">{t.label}</span>
        </Link>
      ))}
    </nav>
  );
}
