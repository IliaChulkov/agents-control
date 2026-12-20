import { t } from '../i18n.ts';
import type { ReactNode } from 'react';
import type { BoardFilters } from '../board.ts';
import { plural } from '../format.ts';
import { blurActive, focusByTestId, useHotkeys } from '../hotkeys.ts';

export function BoardBar({ f, waiting, onSearchDone, children }: { f: BoardFilters; waiting: number; onSearchDone: () => void; children?: ReactNode }) {
  useHotkeys([
    { keys: 'a', run: f.toggleAll },
    { keys: '/', run: () => focusByTestId('board-search', true) },
  ]);

  return (
    <div className="kb-bar">
      <span className={waiting > 0 ? 'kb-waiting' : 'kb-waiting is-zero'} data-testid="board-waiting-counter">
        {waiting > 0 ? (
          <>
            <b>{waiting}</b> {plural(waiting, 'ждет тебя', 'ждут тебя', 'ждут тебя')}
          </>
        ) : (
          t('Никто не ждет')
        )}
      </span>
      <div className="kb-search-wrap">
        <input
          type="search"
          className="input kb-search"
          inputMode="search"
          enterKeyHint="search"
          placeholder={t('Поиск /')}
          aria-label={t('Поиск по карточкам')}
          value={f.query}
          onChange={(e) => f.setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              blurActive();
            } else if ((e.key === 'Enter' && !e.nativeEvent.isComposing) || e.key === 'ArrowDown') {
              e.preventDefault();
              onSearchDone();
              blurActive();
            }
          }}
          data-testid="board-search"
        />
        {f.terms.length > 0 && (
          <span className="sub nowrap" data-testid="board-search-count">
            {t('найдено {n}', { n: f.shown.length })}
            {!f.all && (
              <>
                ,{' '}
                <button type="button" className="linkbtn" onClick={() => f.setMode('all')}>
                  {t('искать во всех')}
                </button>
              </>
            )}
          </span>
        )}
      </div>
      {children}
      <div className="seg kb-mode" role="group" aria-label={t('Фильтр сессий')}>
        <button
          type="button"
          className={f.mode === 'open' ? 'seg-btn is-on' : 'seg-btn'}
          aria-pressed={f.mode === 'open'}
          onClick={() => f.setMode('open')}
          title={t('Показать только карточки с открытой вкладкой agterm')}
          data-testid="board-open-toggle"
        >
          <span className="tab-open" />
          {t('открытые')} {f.openCount}
        </button>
        <button
          type="button"
          className={f.mode === 'recent' ? 'seg-btn is-on' : 'seg-btn'}
          aria-pressed={f.mode === 'recent'}
          onClick={() => f.setMode('recent')}
          title={t('Открытые и завершенные за последние сутки без скрытых')}
          data-testid="board-recent-toggle"
        >
          {t('недавние')}
        </button>
        <button
          type="button"
          className={f.all ? 'seg-btn is-on' : 'seg-btn'}
          aria-pressed={f.all}
          onClick={() => f.setMode('all')}
          title={t('Показать скрытые карточки и завершенные старше суток (A)')}
          aria-keyshortcuts="a"
          data-testid="board-all-toggle"
        >
          {t('все')}
        </button>
      </div>
      <button
        type="button"
        className="btn btn-sm kb-new"
        onClick={() => f.setLaunching('default')}
        title={t('Новая сессия claude, codex или kilo во вкладке agterm (N)')}
        aria-keyshortcuts="n"
        data-testid="board-new-session"
      >
        {t('+ Новая сессия')}
      </button>
    </div>
  );
}
