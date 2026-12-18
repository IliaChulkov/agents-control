import { useEffect, useMemo, useState } from 'react';
import type { DragEvent, FormEvent, ReactNode } from 'react';
import { autoColumn } from '../../../shared/home.ts';
import type { Card, HomeColumn, PipelineKind } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { byActivity, saveHome as save, useBoardFilters, useBoardNav } from '../board.ts';
import { BoardBar } from '../components/BoardBar.tsx';
import { HiddenColumns } from '../components/HiddenColumns.tsx';
import { Icon } from '../components/Icon.tsx';
import { LaunchForm, prefetchLaunchOptions } from '../components/LaunchForm.tsx';
import { columnOf } from '../format.ts';
import { useArmed, useNow } from '../hooks.ts';
import { blurActive } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { useAppState } from '../store.ts';
import { CardTile } from './BoardView.tsx';
import { useShowAgentIcons } from '../viewPrefs.ts';

const ALL = 'all';
const DRAG_TYPE = 'application/x-agc-card';
const COL_TYPE = 'application/x-agc-column';

export { autoColumn };

function ColumnSettings({ column, checks, onClose }: { column: HomeColumn; checks: Record<PipelineKind, string>; onClose: () => void }) {
  const [name, setName] = useState(column.name);
  const [cwd, setCwd] = useState(column.cwd ?? '');
  const [fallback, setFallback] = useState(column.fallback);
  const [paths, setPaths] = useState(column.paths.join('\n'));
  const [pipeline, setPipeline] = useState<PipelineKind[]>(column.pipeline);
  const check = (kind: PipelineKind, on: boolean) => setPipeline((list) => (['review', 'test'] as PipelineKind[]).filter((k) => (k === kind ? on : list.includes(k))));
  const [armed, arm, disarm] = useArmed();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const list = paths.split('\n').map((p) => p.trim()).filter(Boolean);
    if (await save(() => api.homeUpdate(column.id, { name: name.trim(), cwd: cwd.trim() || null, paths: list, fallback, pipeline }), t('Не удалось сохранить'))) onClose();
  };

  const remove = async () => {
    if (!armed) {
      arm();
      return;
    }
    disarm();
    await save(() => api.homeRemove(column.id), t('Не удалось удалить'));
  };

  return (
    <form
      className="pb-set"
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      data-testid={`pb-settings-${column.id}`}
    >
      <label className="pb-set-row">
        <span className="sub">{t('Название')}</span>
        <input className="input" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} data-testid="pb-settings-name" />
      </label>
      <label className="pb-set-row">
        <span className="sub">{t('Папка для новых сессий')}</span>
        <input className="input" value={cwd} placeholder={t('~/git/repo, необязательно')} onChange={(e) => setCwd(e.target.value)} data-testid="pb-settings-cwd" />
        <span className="sub">{t('Карточки этого репо (и его worktree) или этой папки сами попадают в колонку')}</span>
      </label>
      <label className="pb-set-row">
        <span className="sub">{t('Еще папки, по одной на строку. ~/dir/* значит все репо внутри')}</span>
        <textarea className="input" rows={2} value={paths} placeholder="~" onChange={(e) => setPaths(e.target.value)} data-testid="pb-settings-paths" />
      </label>
      <label className="pb-set-check">
        <input type="checkbox" checked={fallback} onChange={(e) => setFallback(e.target.checked)} data-testid="pb-settings-fallback" />
        <span>{t('Сюда все, что не подошло к другим колонкам')}</span>
      </label>
      <div className="pb-set-row" role="group" aria-label={t('Автопроверка')}>
        <span className="sub">{t('Автопроверка: когда агент поменял файлы и ответил, доска сама запускает в сессии')}</span>
        <label className="pb-set-check">
          <input type="checkbox" checked={pipeline.includes('review')} onChange={(e) => check('review', e.target.checked)} data-testid="pb-settings-review" />
          <span>
            {t('ревью')} <code>{checks.review}</code>
          </span>
        </label>
        <label className="pb-set-check">
          <input type="checkbox" checked={pipeline.includes('test')} onChange={(e) => check('test', e.target.checked)} data-testid="pb-settings-test" />
          <span>
            {t('тест')} <code>{checks.test}</code>
          </span>
        </label>
        <span className="sub">{t('Карточка позовет тебя после проверок. Твое сообщение или «Стоп» отменяют их')}</span>
      </div>
      <div className="pb-set-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={!name.trim()} data-testid="pb-settings-save">
          {t('Сохранить')}
        </button>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          {t('Отмена')}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-stop"
          onClick={() => void remove()}
          title={t('Карточки останутся в «Все сессии»')}
          data-testid="pb-settings-delete"
        >
          {armed ? t('Точно удалить?') : t('Удалить колонку')}
        </button>
      </div>
    </form>
  );
}

function AddColumn() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (await save(() => api.homeCreate(name.trim(), null), t('Не удалось добавить колонку'))) {
      setName('');
      setOpen(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="pb-add" onClick={() => setOpen(true)} title={t('Добавить колонку проекта')} aria-label={t('Добавить колонку проекта')} data-testid="pb-add-column">
        +
      </button>
    );
  }
  return (
    <form className="kb-col pb-col pb-add-form" onSubmit={submit} data-testid="pb-add-form">
      <input
        className="input"
        value={name}
        maxLength={60}
        placeholder={t('Название колонки')}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
        onBlur={() => !name.trim() && setOpen(false)}
        data-testid="pb-add-name"
      />
      <div className="pb-set-foot">
        <button type="submit" className="btn btn-primary btn-sm" disabled={!name.trim()} data-testid="pb-add-submit">
          {t('Добавить')}
        </button>
        <button type="button" className="btn btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(false)}>
          {t('Отмена')}
        </button>
      </div>
    </form>
  );
}

type Side = 'before' | 'after';

interface ColumnProps {
  id: string;
  name: string;
  cards: Card[];
  onHide: () => void;
  drop: { over: boolean; enabled: boolean; effect: 'copy' | 'move'; onOver: () => void; onLeave: () => void; onDrop: () => void };
  reorder?: {
    dragging: boolean;
    side: Side | null;
    onStart: () => void;
    onEnd: () => void;
    onOver: (side: Side) => void;
    onLeave: () => void;
    onDrop: (side: Side) => void;
  };
  actions?: ReactNode;
  settings?: ReactNode;
  children: ReactNode;
}

function sideOf(e: DragEvent): Side {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX < r.left + r.width / 2 ? 'before' : 'after';
}

function Column({ id, name, cards, onHide, drop, reorder, actions, settings, children }: ColumnProps) {
  const dropProps = {
    onDragOver: (e: DragEvent) => {
      const types = e.dataTransfer.types;
      if (reorder && types.includes(COL_TYPE)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        reorder.onOver(sideOf(e));
        return;
      }
      if (!drop.enabled || !types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = drop.effect;
      drop.onOver();
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      drop.onLeave();
      reorder?.onLeave();
    },
    onDrop: (e: DragEvent) => {
      if (reorder && e.dataTransfer.types.includes(COL_TYPE)) {
        e.preventDefault();
        reorder.onDrop(sideOf(e));
        return;
      }
      if (!drop.enabled) return;
      e.preventDefault();
      drop.onDrop();
    },
  };
  const cls = [
    'kb-col pb-col',
    id === ALL ? 'pb-col-all' : '',
    drop.over && drop.enabled ? 'is-over' : '',
    reorder?.dragging ? 'is-col-dragging' : '',
    reorder?.side ? `is-col-${reorder.side}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section className={cls} aria-label={name} data-testid={`pb-column-${id}`} {...dropProps}>
      <header
        className={reorder ? 'kb-col-head pb-head is-movable' : 'kb-col-head pb-head'}
        draggable={!!reorder}
        onDragStart={
          reorder &&
          ((e) => {
            e.dataTransfer.setData(COL_TYPE, id);
            e.dataTransfer.setData('text/plain', name);
            e.dataTransfer.effectAllowed = 'move';
            reorder.onStart();
          })
        }
        onDragEnd={reorder?.onEnd}
        title={reorder ? t('Перетащи шапку, чтобы поменять порядок колонок') : undefined}
        data-testid={`pb-head-${id}`}
      >
        <span className="kb-col-name" title={name}>
          {name}
        </span>
        <span className="kb-col-n">{cards.length}</span>
        <span className="pb-head-acts">
          {actions}
          <button type="button" className="icon-btn pb-hide" onClick={onHide} title={t('Скрыть колонку')} aria-label={t('Скрыть колонку')} data-testid={`pb-hide-${id}`}>
            <Icon name="hide" />
          </button>
        </span>
      </header>
      {settings}
      <div className="kb-list">{children}</div>
    </section>
  );
}

export function ProjectsBoardView() {
  useEffect(() => {
    prefetchLaunchOptions();
  }, []);

  const { home } = useAppState();
  const now = useNow();
  const f = useBoardFilters(now);
  const showAgentIcons = useShowAgentIcons();
  const { loaded, visible, shown, all } = f;
  const [drag, setDrag] = useState<{ id: string; from: string } | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [launchCol, setLaunchCol] = useState<HomeColumn | null>(null);
  const [colDrag, setColDrag] = useState<number | null>(null);
  const [colOver, setColOver] = useState<{ id: number; side: Side } | null>(null);

  const columns = useMemo(() => home?.columns ?? [], [home]);
  const links = home?.cards ?? {};
  const allHidden = home?.allHidden ?? false;
  const shownColumns = columns.filter((c) => !c.hidden);

  const sorted = useMemo(() => [...shown].sort(byActivity), [shown]);
  const byColumn = useMemo(() => {
    const m = new Map<number, Card[]>(columns.map((c) => [c.id, []]));
    for (const c of sorted) {
      const col = links[c.id] ?? autoColumn(c, columns);
      if (col != null) m.get(col)?.push(c);
    }
    return m;
  }, [sorted, columns, links]);

  const waiting = sorted.filter((c) => c.activity === 'attention').length;
  const nav = useBoardNav([
    ...(allHidden ? [] : [{ key: ALL, cards: sorted }]),
    ...shownColumns.map((c) => ({ key: String(c.id), cards: byColumn.get(c.id) ?? [] })),
  ]);

  const hiddenColumns = [
    ...(allHidden ? [{ id: 'all' as const, name: t('Все сессии'), count: sorted.length }] : []),
    ...columns.filter((c) => c.hidden).map((c) => ({ id: c.id, name: c.name, count: byColumn.get(c.id)?.length ?? 0 })),
  ];

  const hide = (id: number | 'all') => void save(() => api.homeUpdate(id, { hidden: true }), t('Не удалось скрыть колонку'));

  const endColDrag = () => {
    setColDrag(null);
    setColOver(null);
  };

  const reorderTo = (target: number, side: Side) => {
    const id = colDrag;
    endColDrag();
    if (id == null || id === target) return;
    const rest = columns.filter((c) => c.id !== id);
    const at = rest.findIndex((c) => c.id === target);
    if (at < 0) return;
    const to = side === 'before' ? at : at + 1;
    if (columns.findIndex((c) => c.id === id) === to) return;
    void save(() => api.homeUpdate(id, { position: to }), t('Не удалось переставить колонку'));
  };

  const reorderProps = (col: HomeColumn) => ({
    dragging: colDrag === col.id,
    side: colDrag != null && colDrag !== col.id && colOver?.id === col.id ? colOver.side : null,
    onStart: () => setColDrag(col.id),
    onEnd: endColDrag,
    onOver: (side: Side) => (colOver?.id !== col.id || colOver.side !== side) && setColOver({ id: col.id, side }),
    onLeave: () => colOver?.id === col.id && setColOver(null),
    onDrop: (side: Side) => reorderTo(col.id, side),
  });

  const endDrag = () => {
    setDrag(null);
    setOverCol(null);
  };

  const dropTo = (key: string, columnId: number | null) => ({
    over: overCol === key,
    enabled: drag != null && (columnId == null ? drag.from !== ALL && links[drag.id] != null : links[drag.id] !== columnId),
    effect: drag?.from === ALL ? ('copy' as const) : ('move' as const),
    onOver: () => overCol !== key && setOverCol(key),
    onLeave: () => overCol === key && setOverCol(null),
    onDrop: () => {
      const id = drag?.id;
      endDrag();
      if (id) void save(() => api.cardColumn(id, columnId), t('Не удалось перенести'));
    },
  });

  const tile = (c: Card, key: string) => (
    <div
      key={c.id}
      className={drag?.id === c.id ? 'pb-drag is-dragging' : 'pb-drag'}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, c.id);
        e.dataTransfer.setData('text/plain', c.title);
        e.dataTransfer.effectAllowed = key === ALL ? 'copy' : 'move';
        setDrag({ id: c.id, from: key });
      }}
      onDragEnd={endDrag}
    >
      <CardTile
        card={c}
        column={columnOf(c, now)}
        now={now}
        selected={nav.isSelected(key, c.id)}
        showAgentIcons={showAgentIcons}
      />
    </div>
  );

  return (
    <div className="kb pb">
      {f.launching && <LaunchForm mode={f.launching} onClose={() => f.setLaunching(false)} />}
      {launchCol && <LaunchForm column={launchCol} onClose={() => setLaunchCol(null)} />}
      <BoardBar f={f} waiting={waiting} onSearchDone={nav.selectFirst}>
        <HiddenColumns hidden={hiddenColumns} />
      </BoardBar>
      {loaded && home == null && (
        <div className="pb-err" role="alert" data-testid="pb-home-error">
          {t('Колонки проектов не загрузились.')}{' '}
          <button type="button" className="linkbtn" onClick={() => void save(() => api.home(), t('Колонки не загрузились'))} data-testid="pb-home-retry">
            {t('Повторить')}
          </button>
        </div>
      )}
      <div className="pb-cols" data-testid="pb-columns">
        {!allHidden && (
          <Column id={ALL} name={t('Все сессии')} cards={sorted} onHide={() => hide('all')} drop={dropTo(ALL, null)}>
            {sorted.map((c) => tile(c, ALL))}
            {loaded && sorted.length === 0 && (
              <div className="empty" data-testid="board-empty">
                {visible.length > 0
                  ? t('По выбранным фильтрам карточек нет')
                  : all
                    ? t('Карточек нет. Запусти claude в любом репо, и сессия появится здесь')
                    : t('На доске пусто. Запусти claude в любом репо, или включи "все", чтобы увидеть скрытые и старые')}
              </div>
            )}
          </Column>
        )}
        {shownColumns.map((col) => {
          const list = byColumn.get(col.id) ?? [];
          const key = String(col.id);
          return (
            <Column
              key={col.id}
              id={key}
              name={col.name}
              cards={list}
              onHide={() => hide(col.id)}
              drop={dropTo(key, col.id)}
              reorder={reorderProps(col)}
              actions={
                <>
                  <button
                    type="button"
                    className="icon-btn pb-launch"
                    onClick={() => setLaunchCol(col)}
                    title={col.cwd ? t('Новая сессия в колонке, папка {cwd}', { cwd: col.cwd }) : t('Новая сессия в колонке')}
                    aria-label={t('Новая сессия в колонке')}
                    data-testid={`pb-launch-${col.id}`}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className={editing === col.id ? 'icon-btn is-on' : 'icon-btn'}
                    onClick={() => setEditing(editing === col.id ? null : col.id)}
                    title={t('Настройки колонки: название, папки, автопроверка, удаление')}
                    aria-label={t('Настройки колонки')}
                    aria-expanded={editing === col.id}
                    data-testid={`pb-edit-${col.id}`}
                  >
                    <Icon name="edit" />
                  </button>
                </>
              }
              settings={
                editing === col.id && (
                  <ColumnSettings
                    column={col}
                    checks={home?.checks ?? { review: '/ag-review', test: '/ag-test' }}
                    onClose={() => {
                      setEditing(null);
                      blurActive();
                    }}
                  />
                )
              }
            >
              {list.map((c) => tile(c, key))}
              {list.length === 0 && <div className="pb-hint">{t('Перетащи сюда карточку или запусти сессию кнопкой +')}</div>}
            </Column>
          );
        })}
        {home && <AddColumn />}
      </div>
    </div>
  );
}
