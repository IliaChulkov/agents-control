import { useEffect, useRef, useState } from 'react';
import type { DiffCommit } from '../../../shared/types.ts';
import { ago } from '../format.ts';
import { usePopover } from '../popover.ts';
import { type CommitRange, pickRange, selectedIn } from './commits.ts';
import { t } from '../i18n.ts';

interface Props {
  commits: DiffCommit[];
  truncated: boolean;
  range: CommitRange | null;
  active: boolean;
  onPick: (range: CommitRange) => void;
}

export function CommitsMenu({ commits, truncated, range, active, onPick }: Props) {
  const { open, setOpen, pos, btnRef, popRef } = usePopover(480, 320);
  const anchor = useRef<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const picked = selectedIn(commits, active ? range : null);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    popRef.current?.querySelector<HTMLButtonElement>('.cm-item.is-on, .cm-item')?.focus();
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
        className={active ? 'fchip is-on' : 'fchip'}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={t('Дифф одного коммита ветки. Shift-клик: диапазон')}
        data-testid="diff-commits"
      >
        {t('Коммиты ▾')}
      </button>
      {open && (
        <div ref={popRef} className="af-pop cm dv-commits" role="menu" aria-label={t('Коммиты ветки')} style={pos} data-testid="diff-commits-menu">
          <div className="cm-title">{t('Клик: один коммит. Shift-клик: диапазон')}</div>
          {commits.map((c) => (
            <button
              key={c.sha}
              type="button"
              role="menuitemcheckbox"
              aria-checked={picked.has(c.sha)}
              className={picked.has(c.sha) ? 'cm-item dv-commit is-on' : 'cm-item dv-commit'}
              title={`${c.sha}\n${c.title}`}
              onClick={(e) => {
                const next = pickRange(commits, anchor.current ?? (active ? (range?.to ?? null) : null), c.sha, e.shiftKey);
                if (!e.shiftKey) anchor.current = c.sha;
                onPick(next);
              }}
              data-testid="diff-commit"
              data-sha={c.sha}
            >
              <code className="dv-commit-sha">{c.short}</code>
              <span className="dv-commit-title">{c.title}</span>
              <span className="dv-commit-meta sub">
                {c.author} · {ago(c.time, now)}
              </span>
              <span className="dv-commit-stat">
                <span className="dv-plus">+{c.additions}</span> <span className="dv-minus">−{c.deletions}</span>
              </span>
            </button>
          ))}
          {truncated && <div className="cm-title">{t('Показаны последние {n}', { n: commits.length })}</div>}
        </div>
      )}
    </>
  );
}
