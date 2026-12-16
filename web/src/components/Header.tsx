import { useEffect, useState } from 'react';
import { lang, locale, switchLang, t } from '../i18n.ts';
import { api, type AwakeState, type PushState } from '../api.ts';
import { usePopover } from '../popover.ts';
import { Icon } from './Icon.tsx';
import { OPEN_HELP } from '../hotkeys.ts';
import { Link, useLocation, useNavigate } from 'react-router';
import { boardPaths } from '../shortcuts.ts';
import { useAppState } from '../store.ts';
import { appName } from '../favicon.ts';
import {
  disableNotifications,
  enableNotifications,
  notificationsDenied,
  notificationsEnabled,
  notificationsSupported,
} from '../notifications.ts';
import { SettingsMenu } from './SettingsMenu.tsx';

function PushToggle() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const load = () => {
      if (document.visibilityState === 'visible') api.push().then(setState, () => undefined);
    };
    load();
    document.addEventListener('visibilitychange', load);
    window.addEventListener('focus', load);
    return () => {
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('focus', load);
    };
  }, []);
  if (!state?.switchable) return null;
  const toggle = async () => {
    setBusy(true);
    try {
      setState(await api.setPush(!state.on));
    } catch {
      api.push().then(setState, () => undefined);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className="btn btn-sm push-btn"
      onClick={() => void toggle()}
      disabled={busy}
      aria-pressed={state.on}
      aria-label={state.on ? t('Пуши ntfy включены') : t('Пуши ntfy выключены')}
      title={state.on ? t('Пуши ntfy на телефон включены, нажми чтобы выключить') : t('Пуши ntfy на телефон выключены, нажми чтобы включить')}
      data-testid="push-toggle"
    >
      <Icon name={state.on ? 'bell' : 'bell-off'} />
      <span className="push-text">ntfy</span>
    </button>
  );
}

const AWAKE_CHOICES: { label: string; minutes: number | null }[] = [
  { label: t('1 час'), minutes: 60 },
  { label: t('3 часа'), minutes: 180 },
  { label: t('8 часов'), minutes: 480 },
  { label: t('Пока не выключу'), minutes: null },
];

function leftText(ms: number): string {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

function AwakeToggle() {
  const [state, setState] = useState<AwakeState | null>(null);
  const [endAt, setEndAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const { open, setOpen, pos, btnRef, popRef } = usePopover(220, 220);
  const apply = (s: AwakeState) => {
    setState(s);
    setEndAt(s.remainingMs == null ? null : Date.now() + s.remainingMs);
    setNow(Date.now());
  };
  useEffect(() => {
    const load = () => {
      if (document.visibilityState === 'visible') api.awake().then(apply, () => undefined);
    };
    load();
    const timer = window.setInterval(load, 60_000);
    document.addEventListener('visibilitychange', load);
    window.addEventListener('focus', load);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('focus', load);
    };
  }, []);
  useEffect(() => {
    if (endAt == null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [endAt]);
  if (!state?.available) return null;
  const on = state.on && (endAt == null || endAt > now);
  const left = on ? (endAt == null ? '∞' : leftText(endAt - now)) : null;
  const pick = async (minutes: number | null, enable = true) => {
    setOpen(false);
    setBusy(true);
    try {
      apply(await api.setAwake(enable, minutes));
    } catch {
      api.awake().then(apply, () => undefined);
    } finally {
      setBusy(false);
    }
  };
  const until = state.until ? new Date(state.until).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : null;
  const title = on ? (until ? t('Мак не уснет до {time}', { time: until }) : t('Мак не уснет, пока не выключишь')) : t('Мак может уснуть. Нажми, чтобы не давать ему спать');
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="btn btn-sm push-btn awake-btn"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={title}
        title={title}
        data-testid="awake-toggle"
      >
        <Icon name={on ? 'coffee' : 'moon'} />
        {left && <span className="awake-left">{left}</span>}
      </button>
      {open && (
        <div ref={popRef} className="af-pop cm" role="menu" aria-label={t('Не давать маку спать')} style={pos}>
          <div className="cm-title">{on ? title : t('Не давать маку спать')}</div>
          {AWAKE_CHOICES.map((c) => (
            <button key={c.label} type="button" role="menuitem" className="cm-item" onClick={() => void pick(c.minutes)} data-testid={`awake-pick-${c.minutes ?? 'forever'}`}>
              {c.label}
            </button>
          ))}
          {on && (
            <button type="button" role="menuitem" className="cm-item cm-none" onClick={() => void pick(null, false)} data-testid="awake-off">
              {t('Отключить')}
            </button>
          )}
        </div>
      )}
    </>
  );
}

function LangToggle() {
  const next = lang === 'ru' ? 'en' : 'ru';
  const [busy, setBusy] = useState(false);
  const flip = () => {
    setBusy(true);
    switchLang(next).catch(() => setBusy(false));
  };
  return (
    <button
      type="button"
      className="btn btn-sm lang-btn"
      onClick={flip}
      disabled={busy}
      title={t('Язык интерфейса, агентов и CLI. Сейчас русский, нажми для английского')}
      aria-label={t('Сменить язык')}
      data-testid="lang-toggle"
    >
      {lang.toUpperCase()}
    </button>
  );
}

export function Header({ attention }: { attention: number }) {
  const { votes, connected, loaded, home, backlog } = useAppState();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [notify, setNotify] = useState(notificationsEnabled);
  const [denied, setDenied] = useState(notificationsDenied);
  const openVotes = votes.filter((v) => v.status === 'open').length;
  const backlogOpen = backlog.filter((i) => i.state === 'open').length;
  const onVotes = pathname.startsWith('/votes');
  const start = home?.start ?? true;
  const paths = boardPaths(start);
  const badge = attention > 0 && (
    <span className="badge badge-attn" title={t('Ждут тебя')}>
      {attention}
    </span>
  );
  const boards = [
    { to: paths.stages, label: t('Доска'), testId: 'nav-board-link' },
    { to: paths.projects, label: home?.title ?? t('Проекты'), testId: 'nav-projects-link' },
  ];
  if (start) boards.reverse();

  const toggleNotify = async () => {
    if (notify) {
      disableNotifications();
      setNotify(false);
      return;
    }
    const ok = await enableNotifications();
    setNotify(ok);
    setDenied(notificationsDenied());
  };

  const conn = !loaded ? 'connecting' : connected ? 'online' : 'offline';
  const connLabel = conn === 'online' ? t('на связи') : conn === 'offline' ? t('нет связи') : t('подключение');

  return (
    <header className="topbar">
      <Link to="/" className="brand">
        {appName()}
      </Link>
      <nav className="nav">
        {boards.map((b) => (
          <Link key={b.to} to={b.to} className={pathname === b.to ? 'nav-link is-active' : 'nav-link'} data-testid={b.testId}>
            {b.label}
          </Link>
        ))}
        {home?.youtrack && (
          <Link to="/yt" className={pathname.startsWith('/yt') ? 'nav-link is-active' : 'nav-link'} title={t('Задачи YouTrack и их сессии (G затем Y)')} data-testid="nav-yt-link">
            {t('YouTrack доска')}
          </Link>
        )}
        <Link to="/inbox" className={pathname === '/inbox' ? 'nav-link is-active' : 'nav-link'} title={t('Разобрать по очереди все, что ждет тебя (G затем I)')} data-testid="nav-inbox-link">
          {t('Входящие')}
          {badge}
        </Link>
        <Link to="/votes" className={onVotes ? 'nav-link is-active' : 'nav-link'} data-testid="nav-votes-link">
          {t('Голосования')}
          {openVotes > 0 && (
            <span className="badge badge-attn" title={t('Открытые голосования')}>
              {openVotes}
            </span>
          )}
        </Link>
        <Link to="/journal" className={pathname === '/journal' ? 'nav-link is-active' : 'nav-link'} title={t('Что сделано за день (G затем J)')} data-testid="nav-journal-link">
          {t('Журнал')}
        </Link>
        <Link to="/backlog" className={pathname === '/backlog' ? 'nav-link is-active' : 'nav-link'} title={t('Задачи на потом (G затем L)')} data-testid="nav-backlog-link">
          {t('Бэклог')}
          {backlogOpen > 0 && (
            <span className="badge" title={t('Задач в бэклоге')}>
              {backlogOpen}
            </span>
          )}
        </Link>
      </nav>
      <div className="topbar-end">
        <button type="button" className="btn btn-sm top-new" onClick={() => navigate('/?new=1')} aria-label={t('Новая сессия')} title={t('Новая сессия')} data-testid="header-new-session">
          +
        </button>
        <AwakeToggle />
        <PushToggle />
        <SettingsMenu artifactsEnabled={home?.artifactsEnabled} />
        <LangToggle />
        {notificationsSupported() && (
          <button
            type="button"
            className={notify ? 'btn btn-sm is-on' : 'btn btn-sm'}
            onClick={toggleNotify}
            disabled={denied && !notify}
            title={
              denied && !notify
                ? t('Уведомления заблокированы в настройках браузера')
                : notify
                  ? t('Уведомления включены, нажмите чтобы выключить')
                  : t('Уведомлять, когда карточка ждет тебя')
            }
            aria-pressed={notify}
            data-testid="notifications-toggle"
          >
            {notify ? t('✓ Уведомления') : t('Уведомления')}
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm hk-btn"
          title={t('Шорткаты (?)')}
          aria-label={t('Шорткаты')}
          aria-keyshortcuts="Shift+/"
          onClick={() => window.dispatchEvent(new Event(OPEN_HELP))}
          data-testid="shortcuts-button"
        >
          ?
        </button>
        <span className={`conn conn-${conn}`} title={connLabel} data-testid="sse-indicator">
          <span className="conn-dot" />
          <span className="conn-text">{connLabel}</span>
        </span>
      </div>
    </header>
  );
}
