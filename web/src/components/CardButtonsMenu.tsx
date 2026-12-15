import { t } from '../i18n.ts';
import { useEffect } from 'react';
import { CARD_BUTTON_GROUPS, isDefaultCardButtons, resetCardButtons, showAllCardButtons, toggleCardButton, useCardButtons } from '../cardButtons.ts';
import { usePopover } from '../popover.ts';
import { isMobile, isTouch } from '../viewport.ts';
import { Icon } from './Icon.tsx';
import { useAppState } from '../store.ts';
import { useEditor } from './OpenDirButtons.tsx';

const CHECK = (
  <svg className="tm-check" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.5 8.5l3 3 6-7" />
  </svg>
);

/** Checklist of header buttons. Hidden buttons still work by their shortcuts. */
export function CardButtonsMenu() {
  const shown = useCardButtons();
  const editor = useEditor();
  const { home } = useAppState();
  // Changing the checklist can shift the horizontally scrollable action bar.
  const { open, setOpen, pos, btnRef, popRef } = usePopover(280, 560, { ignoreTriggerParentScroll: isMobile() });
  const touch = isTouch();
  // The knowledge base button is offered only with `kb.prompt` in config.json.
  const offered = (i: { id: string; desktop?: boolean }) => !(touch && i.desktop) && (i.id !== 'kb' || !!home?.kbPrompt);

  useEffect(() => {
    if (!open) return;
    popRef.current?.querySelector<HTMLButtonElement>('.cbm-item')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const items = [...(popRef.current?.querySelectorAll<HTMLButtonElement>('.cbm-item') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, popRef]);

  const all = CARD_BUTTON_GROUPS.every((g) => g.items.every((i) => !offered(i) || shown.has(i.id)));

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={open ? 'btn btn-sm is-on' : 'btn btn-sm'}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('Какие кнопки показывать в карточке. Скрытые работают по шорткатам')}
        onClick={() => setOpen((v) => !v)}
        data-testid="card-buttons-menu-button"
      >
        <Icon name="tune" />
        {t('Кнопки')}
      </button>
      {open && (
        <div ref={popRef} className="af-pop tm cbm" role="menu" aria-label={t('Кнопки в карточке')} style={pos} data-testid="card-buttons-menu">
          <div className="tm-title">{t('Показывать в карточке')}</div>
          {CARD_BUTTON_GROUPS.map((g) => {
            const items = g.items.filter(offered);
            if (items.length === 0) return null;
            return (
              <div key={g.title} role="group" aria-label={g.title} className="cbm-group">
                <div className="cbm-group-title">{g.title}</div>
                {items.map((i) => {
                  const on = shown.has(i.id);
                  return (
                    <button
                      key={i.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={on}
                      className={`tm-item cbm-item${on ? ' is-on' : ''}`}
                      onClick={() => toggleCardButton(i.id)}
                      data-testid={`card-buttons-pick-${i.id}`}
                    >
                      {CHECK}
                      <span className="tm-name">{i.id === 'code' ? (editor ?? i.name) : i.name}</span>
                      {!touch && <kbd className="cbm-keys">{i.keys}</kbd>}
                    </button>
                  );
                })}
              </div>
            );
          })}
          <div className="cbm-foot">
            <button type="button" className="tm-item cbm-item cbm-act" disabled={all} onClick={showAllCardButtons} data-testid="card-buttons-all">
              {t('Показать все')}
            </button>
            <button type="button" className="tm-item cbm-item cbm-act" disabled={isDefaultCardButtons(shown)} onClick={resetCardButtons} data-testid="card-buttons-reset">
              {t('По умолчанию')}
            </button>
          </div>
          {!touch && <div className="cbm-note">{t('Скрытые кнопки работают по шорткатам, список по ?')}</div>}
        </div>
      )}
    </>
  );
}
