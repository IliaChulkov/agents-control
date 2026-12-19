import { lang, switchLang, t } from '../i18n.ts';
import {
  disableNotifications,
  enableNotifications,
  notificationsDenied,
  notificationsEnabled,
  notificationsSupported,
} from '../notifications.ts';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../api.ts';
import { saveHome } from '../board.ts';
import { Icon } from './Icon.tsx';
import { setHighlight, useHighlight } from '../highlight.ts';
import { usePopover } from '../popover.ts';
import { THEMES, applyTheme, setTheme, themeChoice, useThemeChoice } from '../theme.ts';
import type { ThemeChoice, ThemeId } from '../theme.ts';
import { setAutoCollapseProgress, setHideEmptyColumns, setShowAgentIcons, useAutoCollapseProgress, useHideEmptyColumns, useShowAgentIcons } from '../viewPrefs.ts';

function Swatch({ theme }: { theme: ThemeId }) {
  return (
    <span className="tm-sw" data-theme={theme} aria-hidden="true">
      <span className="tm-sw-card">
        <i className="tm-sw-l1" />
        <i className="tm-sw-l2" />
        <i className="tm-sw-pill" />
      </span>
      <span className="tm-sw-dots">
        <i className="tm-sw-attn" />
        <i className="tm-sw-ok" />
        <i className="tm-sw-run" />
      </span>
    </span>
  );
}

function AutoSwatch() {
  return (
    <span className="tm-sw-auto" aria-hidden="true">
      <Swatch theme="light" />
      <Swatch theme="dark" />
    </span>
  );
}

const THEME_ITEMS: { id: ThemeChoice; name: string; hint: string }[] = [
  ...THEMES,
  { id: 'auto', name: t('Как в системе'), hint: t('Светлая или Темная, как в macOS') },
];

function Switch({ on, name, hint, onToggle, testId, disabled }: {
  on: boolean;
  name: string;
  hint: ReactNode;
  onToggle: () => void;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={on} aria-disabled={disabled} className={`tm-item vm-item vm-top${on ? ' is-on' : ''}`} onClick={disabled ? undefined : onToggle} data-testid={testId}>
      <span className="tm-text">
        <span className="tm-name">{name}</span>
        <span className="tm-hint">{hint}</span>
      </span>
      <span className="hl-switch" aria-hidden="true">
        <span className="hl-knob" />
      </span>
    </button>
  );
}

function LanguageChoice() {
  const [busy, setBusy] = useState(false);
  return (
    <div className="vm-language" role="group" aria-label={t('Язык')} data-testid="lang-toggle">
      <span className="tm-text">
        <span className="tm-name">{t('Язык')}</span>
        <span className="tm-hint">{t('Интерфейс, агенты и CLI')}</span>
      </span>
      <span className="seg">
        {(['ru', 'en'] as const).map((id) => (
          <button
            key={id}
            type="button"
            className={`seg-btn vm-top${lang === id ? ' is-on' : ''}`}
            role="menuitemradio"
            aria-checked={lang === id}
            aria-label={id === 'ru' ? t('Русский') : t('Английский')}
            aria-disabled={busy}
            onClick={() => {
              if (busy || lang === id) return;
              setBusy(true);
              switchLang(id).catch(() => setBusy(false));
            }}
          >
            {id.toUpperCase()}
          </button>
        ))}
      </span>
    </div>
  );
}

function BrowserNotifications() {
  const [enabled, setEnabled] = useState(notificationsEnabled);
  const [busy, setBusy] = useState(false);
  const denied = notificationsDenied();
  const toggle = async () => {
    if (enabled) {
      disableNotifications();
      setEnabled(false);
      return;
    }
    setBusy(true);
    try {
      setEnabled(await enableNotifications());
    } finally {
      setBusy(false);
    }
  };
  return (
    <Switch
      name={t('Уведомления в браузере')}
      hint={denied ? t('Заблокированы в настройках браузера') : t('Когда карточка ждет тебя')}
      on={enabled}
      disabled={busy || (denied && !enabled)}
      onToggle={toggle}
      testId="notifications-toggle"
    />
  );
}

export function SettingsMenu({ artifactsEnabled }: { artifactsEnabled: boolean | undefined }) {
  const [saving, setSaving] = useState(false);
  const toggleArtifacts = async () => {
    setSaving(true);
    await saveHome(() => api.setArtifactsEnabled(!artifactsEnabled), t('Не удалось изменить настройку артефактов'));
    setSaving(false);
  };
  const theme = useThemeChoice();
  const highlight = useHighlight();
  const hideEmpty = useHideEmptyColumns();
  const showAgentIcons = useShowAgentIcons();
  const autoCollapse = useAutoCollapseProgress();
  const { open, setOpen, pos, btnRef, popRef } = usePopover(320, 510);
  const [sub, setSub] = useState(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const pointer = useRef('');

  useEffect(() => {
    if (!open) {
      setSub(false);
      applyTheme(themeChoice());
      return;
    }
    popRef.current?.querySelector<HTMLButtonElement>('.vm-top')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const inSub = (document.activeElement as HTMLElement | null)?.closest('.vm-sub');
      const items = [...(popRef.current?.querySelectorAll<HTMLButtonElement>(inSub ? '.vm-sub .tm-item' : '.vm-top') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, popRef]);

  useEffect(() => {
    if (!sub) applyTheme(themeChoice());
  }, [sub]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const current = THEME_ITEMS.find((t) => t.id === theme);
  const restore = () => applyTheme(themeChoice());
  const keepSub = () => window.clearTimeout(closeTimer.current);
  const leaveSub = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setSub(false), 250);
  };
  const rowRef = useRef<HTMLButtonElement>(null);
  const openSubFocused = () => {
    setSub(true);
    requestAnimationFrame(() => popRef.current?.querySelector<HTMLButtonElement>('.vm-sub .tm-item.is-on')?.focus());
  };
  const closeSubFocused = () => {
    setSub(false);
    rowRef.current?.focus();
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={open ? 'btn btn-sm vm-btn is-on' : 'btn btn-sm vm-btn'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('Настройки')}
        title={t('Настройки')}
        onClick={() => setOpen((v) => !v)}
        data-testid="settings-button"
      >
        <Icon name="settings" />
        <span>{t('Настройки')}</span>
      </button>
      {open && (
        <div ref={popRef} className="af-pop tm vm-menu" role="menu" aria-label={t('Настройки')} style={pos} data-testid="settings-menu">
          <div className="tm-title" role="presentation">{t('Общие')}</div>
          <LanguageChoice />
          {notificationsSupported() && <BrowserNotifications />}
          <div className="tm-title vm-section" role="presentation">{t('Вид')}</div>
          <div
            className="vm-sub-wrap"
            onPointerEnter={(e) => e.pointerType === 'mouse' && (keepSub(), setSub(true))}
            onPointerLeave={(e) => e.pointerType === 'mouse' && leaveSub()}
          >
            <button
              ref={rowRef}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub}
              className={`tm-item vm-item vm-top vm-row${sub ? ' is-open' : ''}`}
              onPointerDown={(e) => (pointer.current = e.pointerType)}
              onClick={() => {
                const by = pointer.current;
                pointer.current = '';
                if (by === 'mouse') setSub(true);
                else if (by) setSub((v) => !v);
                else openSubFocused();
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  openSubFocused();
                }
              }}
              data-testid="view-theme-row"
            >
              <span className="tm-text">
                <span className="tm-name">{t('Цветовая тема')}</span>
                <span className="tm-hint">{current?.name}</span>
              </span>
              <svg className="vm-chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 3.5L5.5 8l4.5 4.5" />
              </svg>
            </button>
            {sub && (
              <div
                role="menu"
                aria-label={t('Цветовая тема')}
                className="vm-sub"
                onMouseLeave={restore}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    closeSubFocused();
                  }
                }}
                data-testid="view-theme-menu"
              >
                {THEME_ITEMS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={t.id === theme}
                    className={`tm-item${t.id === theme ? ' is-on' : ''}${t.id === 'auto' ? ' tm-auto' : ''}`}
                    onMouseEnter={() => applyTheme(t.id)}
                    onFocus={() => applyTheme(t.id)}
                    onClick={() => setTheme(t.id)}
                    data-testid={`theme-pick-${t.id}`}
                  >
                    {t.id === 'auto' ? <AutoSwatch /> : <Swatch theme={t.id} />}
                    <span className="tm-text">
                      <span className="tm-name">{t.name}</span>
                      <span className="tm-hint">{t.hint}</span>
                    </span>
                    <svg className="tm-check" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M3.5 8.5l3 3 6-7" />
                    </svg>
                  </button>
                ))}
              </div>
            )}
          </div>
          <Switch on={highlight} name={t('Выделение')} hint={t('Подсвечивать главное в ответах')} onToggle={() => setHighlight(!highlight)} testId="highlight-toggle" />
          <Switch
            on={showAgentIcons}
            name={t('Иконки агентов')}
            hint={t('Claude и OpenAI на доске и во входящих')}
            onToggle={() => setShowAgentIcons(!showAgentIcons)}
            testId="view-agent-icons"
          />
          <Switch
            on={autoCollapse}
            name={t('Автосворачивание рассуждений')}
            hint={t('После итогового ответа агента')}
            onToggle={() => setAutoCollapseProgress(!autoCollapse)}
            testId="view-auto-collapse-progress"
          />
          <Switch
            on={hideEmpty}
            name={t('Скрывать пустые колонки')}
            hint={t('На доске по стадиям')}
            onToggle={() => setHideEmptyColumns(!hideEmpty)}
            testId="view-hide-empty"
          />
          <div className="tm-title vm-section" role="presentation">{t('Все сессии')}</div>
          <Switch
            on={artifactsEnabled === true}
            disabled={artifactsEnabled == null || saving}
            name={t('Артефакты')}
            hint={t('Добавлять файлы и ссылки в карточки')}
            onToggle={toggleArtifacts}
            testId="artifacts-toggle"
          />
        </div>
      )}
    </>
  );
}
