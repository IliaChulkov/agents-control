import { t } from '../i18n.ts';
import { useEffect, useRef } from 'react';
import { useModalLock, useHotkeys } from '../hotkeys.ts';
import { scopeOf, visibleShortcuts } from '../shortcuts.ts';
import { useAppState } from '../store.ts';
import { isTouch } from '../viewport.ts';
import { useEditors } from './OpenDirButtons.tsx';

export function ShortcutsHelp({ pathname, onClose }: { pathname: string; onClose: () => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const { home } = useAppState();
  const scope = scopeOf(pathname, home?.start ?? true);
  const editors = useEditors();
  const all = visibleShortcuts({ youtrack: home?.youtrack === true, kb: !!home?.kbPrompt, winc: !!editors?.winc && !isTouch() });
  const groups = [...all.filter((g) => g.scope === scope), ...all.filter((g) => g.scope === 'global'), ...all.filter((g) => g.scope !== scope && g.scope !== 'global')];
  useModalLock(true);
  useHotkeys([
    { keys: 'escape', run: onClose, modal: true, typing: true },
    { keys: '?', run: onClose, modal: true },
  ]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    boxRef.current?.focus();
    return () => prev?.focus?.();
  }, []);

  return (
    <div className="lf-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()} data-testid="shortcuts-overlay">
      <div ref={boxRef} className="lf sh" role="dialog" aria-modal="true" aria-label={t('Шорткаты')} tabIndex={-1}>
        <div className="lf-head">
          <span className="lf-title">{t('Шорткаты')}</span>
          <button type="button" className="lf-x" aria-label={t('Закрыть')} onClick={onClose} tabIndex={-1}>
            ×
          </button>
        </div>
        <div className="sh-cols">
          {groups.map((g, i) => (
            <section
              key={g.scope}
              className={g.scope === scope || g.scope === 'global' ? 'sh-group' : 'sh-group is-other'}
              data-testid={`shortcuts-${g.scope}`}
            >
              <h3 className="sh-title">{i === 0 ? t('{title}, эта страница', { title: g.title }) : g.title}</h3>
              <dl className="sh-list">
                {g.rows.map(([k, d]) => (
                  <div key={k + d} className="sh-row">
                    <dt>
                      {k.split(' ').map((part, j) =>
                        /^(или|затем|or|then)$/i.test(part) ? ( // i18n-ok
                          <span key={j} className="sh-sep">
                            {part}
                          </span>
                        ) : (
                          <kbd key={j}>{part}</kbd>
                        ),
                      )}
                    </dt>
                    <dd>{d}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <div className="sub sh-foot">{t('Работают на любой раскладке. В полях ввода буквенные шорткаты отключены')}</div>
      </div>
    </div>
  );
}
