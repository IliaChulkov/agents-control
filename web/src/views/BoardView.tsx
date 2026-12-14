import { useEffect, useMemo, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router';
import type { Card } from '../../../shared/types.ts';
import { byActivity, useBoardFilters, useBoardNav } from '../board.ts';
import { ActionMenu } from '../components/ActionForm.tsx';
import { ActivityDot } from '../components/ActivityDot.tsx';
import { BoardBar } from '../components/BoardBar.tsx';
import { RepoChips, useRepoParam } from '../components/RepoChips.tsx';
import { CardSignals } from '../components/CardSignals.tsx';
import { Icon } from '../components/Icon.tsx';
import { FocusButton } from '../components/FocusButton.tsx';
import { StopButton } from '../components/StopButton.tsx';
import { KbMarker } from '../components/KbMarker.tsx';
import { kbState } from '../../../shared/kb.ts';
import { LaunchForm, prefetchLaunchOptions } from '../components/LaunchForm.tsx';
import {
  ATTENTION_LABEL,
  COLUMNS,
  STAGE_LABEL,
  clock,
  columnOf,
  contextTone,
  fmtTokens,
  plural,
  relTime,
  repoOf,
  rolesLabel,
} from '../format.ts';
import type { ColumnKey } from '../format.ts';
import { useNow } from '../hooks.ts';
import { t } from '../i18n.ts';
import { TicketTitle } from '../components/TicketTitle.tsx';
import { useHideEmptyColumns } from '../viewPrefs.ts';

export function CardTile({ card, column, now, selected, menu }: { card: Card; column: ColumnKey; now: number; selected: boolean; menu?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected]);
  const { tasks } = card;
  const pct = tasks.total > 0 ? Math.round((tasks.done / tasks.total) * 100) : 0;
  const kb = kbState(card, now);
  const hasFoot = card.openVotes > 0 || card.activeChildren > 0 || kb !== 'none';
  return (
    <div ref={ref} className={`kc kc-${card.activity}${card.hidden ? ' is-hidden' : ''}${card.pinnedAt != null ? ' is-pinned' : ''}${selected ? ' is-selected' : ''}`} data-testid={`card-${card.id}`}>
      <div className="kc-top">
        <ActivityDot activity={card.activity} />
        {card.pinnedAt != null && (
          <span className="kc-pin" title={t('Закреплена (P)')} data-testid={`card-pinned-${card.id}`}>
            <Icon name="pin" />
          </span>
        )}
        {card.canMessage && <span className="tab-open" title={t('Вкладка agterm открыта')} data-testid={`card-open-${card.id}`} />}
        <span className="kc-where">
          <span className="kc-repo">{repoOf(card)}</span>
          {card.branch && <span className="kc-branch">{card.branch}</span>}
        </span>
        <span className="kc-time" title={clock(card.lastEventAt)}>
          {relTime(card.lastEventAt, now)}
        </span>
        {card.canMessage && <FocusButton cardId={card.id} variant="tile" />}
        {card.canMessage && card.busy && <StopButton cardId={card.id} variant="tile" />}
        {card.canMessage && <ActionMenu cardId={card.id} agent={card.agent} />}
        {menu}
        {card.contextTokens != null && card.contextTokens >= 150_000 && (
          <span className={`kc-ctx ${contextTone(card.contextTokens)}`} title={t('Объем контекста сессии')}>
            {fmtTokens(card.contextTokens)}
          </span>
        )}
        {card.emoji && (
          <span className="kc-emoji" aria-hidden="true">
            {card.emoji}
          </span>
        )}
      </div>
      {column === 'attention' && (
        <div className="kc-why">
          <span className="kc-reason">{card.attention ? ATTENTION_LABEL[card.attention] : t('ждет тебя')}</span>
          <span className="spill">{STAGE_LABEL[card.stage]}</span>
        </div>
      )}
      {column === 'background' && !card.id.startsWith('agterm:') && (
        <div className="kc-why">
          <span className="spill">{STAGE_LABEL[card.stage]}</span>
        </div>
      )}
      <Link to={`/cards/${encodeURIComponent(card.id)}`} className="kc-title" title={card.summary ? `${card.title}\n\n${card.summary}` : card.title}>
        <TicketTitle title={card.title} />
      </Link>
      {card.ask ? (
        <div className="kc-sum kc-ask" title={card.ask} data-testid={`card-ask-${card.id}`}>
          {card.ask}
        </div>
      ) : (
        card.summary && <div className="kc-sum">{card.summary}</div>
      )}
      {card.busy && card.step && (
        <div className="kc-step" title={card.step} data-testid={`card-step-${card.id}`}>
          {card.step}
        </div>
      )}
      <CardSignals card={card} now={now} />
      {tasks.total > 0 && (
        <div className="kc-prog" title={
          tasks.active
            ? t('Подзадачи: готово {done} из {total}, в работе {active}', { done: tasks.done, total: tasks.total, active: tasks.active })
            : t('Подзадачи: готово {done} из {total}', { done: tasks.done, total: tasks.total })
        }>
          <span className="pbar">
            <i style={{ width: `${pct}%` }} />
          </span>
          <span className="kc-prog-n">
            {tasks.done}/{tasks.total}
          </span>
        </div>
      )}
      {hasFoot && (
        <div className="kc-foot">
          <KbMarker card={card} now={now} />
          {card.openVotes > 0 && (
            <span className="kc-vote">
              {card.openVotes} {plural(card.openVotes, 'голосование', 'голосования', 'голосований')}
            </span>
          )}
          {card.activeChildren > 0 && (
            <span className="kc-kids">
              <span className="adot adot-running" />
              {card.activeChildren} {plural(card.activeChildren, 'агент', 'агента', 'агентов')}
              {card.childRoles.length > 0 && `: ${rolesLabel(card.childRoles)}`}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function BoardView() {
  useEffect(() => {
    prefetchLaunchOptions();
  }, []);

  const now = useNow();
  const { repos, match } = useRepoParam();
  const f = useBoardFilters(now, match);
  const { loaded, visible, shown, all, update } = f;

  const byColumn = useMemo(() => {
    const m = new Map<ColumnKey, Card[]>(COLUMNS.map((c) => [c.key, []]));
    for (const c of shown) m.get(columnOf(c, now))?.push(c);
    for (const list of m.values()) list.sort(byActivity);
    return m;
  }, [shown, now]);

  const hideEmpty = useHideEmptyColumns();
  const columns = hideEmpty ? COLUMNS.filter((c) => (byColumn.get(c.key)?.length ?? 0) > 0) : COLUMNS;

  const waiting = byColumn.get('attention')?.length ?? 0;
  const nav = useBoardNav(COLUMNS.map((c) => ({ key: c.key, cards: byColumn.get(c.key) ?? [] })));

  const template = columns.map((col) => {
    const n = byColumn.get(col.key)?.length ?? 0;
    if (n === 0) return 'var(--col-empty)';
    if (col.key === 'attention') return 'minmax(var(--col-min), 1.15fr)';
    return col.key === 'background' ? 'minmax(var(--col-min), 0.8fr)' : 'minmax(var(--col-min), 1fr)';
  }).join(' ');

  return (
    <div className="kb">
      {f.launching && <LaunchForm quick={f.launching === 'quick'} onClose={() => f.setLaunching(false)} />}
      <BoardBar f={f} waiting={waiting} onSearchDone={nav.selectFirst}>
        <RepoChips cards={visible} repos={repos} update={update} />
      </BoardBar>

      {loaded && shown.length === 0 ? (
        <div className="empty empty-big" data-testid="board-empty">
          {visible.length > 0
            ? t('По выбранным фильтрам карточек нет')
            : all
              ? t('Карточек нет. Запусти claude в любом репо, и сессия появится здесь')
              : t('На доске пусто. Запусти claude в любом репо, или включи "все", чтобы увидеть скрытые и старые')}
        </div>
      ) : (
        <div className="kb-cols" style={{ '--tpl': template } as CSSProperties}>
          {columns.map((col) => {
            const list = byColumn.get(col.key) ?? [];
            return (
              <section
                key={col.key}
                className={`kb-col kb-col-${col.key}${list.length === 0 ? ' is-empty' : ''}`}
                aria-label={col.label}
                data-testid={`column-${col.key}`}
              >
                <header className="kb-col-head">
                  <span className="kb-col-name">{col.label}</span>
                  <span className="kb-col-n">{list.length}</span>
                </header>
                {list.length > 0 && (
                  <div className="kb-list">
                    {list.map((c) => (
                      <CardTile key={c.id} card={c} column={col.key} now={now} selected={nav.isSelected(col.key, c.id)} />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
