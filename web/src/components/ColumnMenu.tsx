import { t } from '../i18n.ts';
import { useEffect } from 'react';
import type { HomeColumn } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { usePopover } from '../popover.ts';
import { setHome } from '../store.ts';
import { showToast } from '../toast.ts';

export async function saveHome(run: () => Promise<Parameters<typeof setHome>[0]>, what: string): Promise<boolean> {
  try {
    setHome(await run());
    return true;
  } catch (e) {
    showToast(e instanceof ApiError ? `${what}: ${e.message}` : what);
    return false;
  }
}

export async function moveToColumn(cardId: string, columnId: number | null): Promise<void> {
  try {
    setHome(await api.cardColumn(cardId, columnId));
  } catch (e) {
    showToast(e instanceof ApiError ? t('Не удалось перенести: {error}', { error: e.message }) : t('Не удалось перенести'));
  }
}

export function ColumnMenu({ cardId, columns, current }: { cardId: string; columns: HomeColumn[]; current: number | null }) {
  const { open, setOpen, pos, btnRef, popRef } = usePopover(240, 200);

  useEffect(() => {
    if (!open) return;
    (popRef.current?.querySelector<HTMLButtonElement>('.cm-item.is-on') ?? popRef.current?.querySelector<HTMLButtonElement>('.cm-item'))?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const items = [...(popRef.current?.querySelectorAll<HTMLButtonElement>('.cm-item') ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, popRef]);

  const pick = (id: number | null) => {
    setOpen(false);
    if (id !== current) void moveToColumn(cardId, id);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={open ? 'kc-act is-open' : 'kc-act'}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('В колонку...')}
        aria-label={t('В колонку...')}
        onClick={() => setOpen((v) => !v)}
        data-testid={`card-column-${cardId}`}
      >
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="1.75" y="2.75" width="3.5" height="10.5" rx="1" />
          <rect x="6.25" y="2.75" width="3.5" height="7.5" rx="1" />
          <rect x="10.75" y="2.75" width="3.5" height="9" rx="1" />
        </svg>
      </button>
      {open && (
        <div ref={popRef} className="af-pop cm" role="menu" aria-label={t('В колонку')} style={pos}>
          <div className="cm-title">{t('В колонку')}</div>
          {columns.map((c) => (
            <button
              key={c.id}
              type="button"
              role="menuitemradio"
              aria-checked={c.id === current}
              className={c.id === current ? 'cm-item is-on' : 'cm-item'}
              onClick={() => pick(c.id)}
              data-testid={`card-column-pick-${c.id}`}
            >
              {c.name}
            </button>
          ))}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={current == null}
            className={current == null ? 'cm-item cm-none is-on' : 'cm-item cm-none'}
            onClick={() => pick(null)}
            data-testid="card-column-pick-none"
          >
            {t('По папке')}
          </button>
        </div>
      )}
    </>
  );
}
