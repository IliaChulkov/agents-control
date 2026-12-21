import { useEffect } from 'react';
import { usePopover } from '../popover.ts';
import { t } from '../i18n.ts';

export const APPROVE_ITEMS = [
  { text: t('ок, коммить'), hint: t('Агент коммитит правки'), testid: 'diff-approve-commit' },
  { text: t('ок, коммить и пушь'), hint: t('Агент коммитит и пушит ветку'), testid: 'diff-approve-push' },
] as const;

export function ApproveMenu({ disabled, title, sending, onPick, allowPush }: { allowPush: boolean; disabled: boolean; title: string; sending: boolean; onPick: (text: string) => void }) {
  const { open, setOpen, pos, btnRef, popRef } = usePopover(260, 110);

  useEffect(() => {
    if (!open) return;
    popRef.current?.querySelector<HTMLButtonElement>('.cm-item')?.focus();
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

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="btn btn-primary btn-sm dv-approve"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((v) => !v)}
        data-testid="diff-approve"
      >
        {sending ? t('Отправляю') : t('Одобрить ▾')}
      </button>
      {open && (
        <div ref={popRef} className="af-pop cm" role="menu" aria-label={t('Одобрить')} style={pos}>
          {(allowPush ? APPROVE_ITEMS : [APPROVE_ITEMS[0]]).map((it) => (
            <button
              key={it.text}
              type="button"
              role="menuitem"
              className="cm-item"
              title={it.hint}
              onClick={() => {
                setOpen(false);
                onPick(it.text);
              }}
              data-testid={it.testid}
            >
              {it.text}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
