import { t } from '../i18n.ts';
import { useNavigate } from 'react-router';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { StopButton } from './StopButton.tsx';
import type { BoardGit, CardTask, CheckValue, ListItem, TaskState } from '../../../shared/types.ts';

export const TASK_STATES: Record<TaskState, [string, string]> = {
  done: [t('Готово'), 'ok'],
  in_progress: [t('В работе'), 'run'],
  review: [t('На ревью'), 'run'],
  fixing: [t('Фиксы после ревью'), 'run'],
  testing: [t('Проверка'), 'run'],
  waiting: [t('Ждет решения'), 'warn'],
  blocked: [t('Блок'), 'bad'],
  todo: [t('Не начато'), 'muted'],
};

export type TaskFilter = 'all' | 'work' | 'open';

const WORK_STATES = new Set<TaskState>(['in_progress', 'review', 'fixing', 'testing']);

export function isWorking(t: CardTask, ended?: Set<string>): boolean {
  if (t.state === 'done') return false;
  if (t.liveChildren > 0) return true;
  return WORK_STATES.has(t.state) && !ended?.has(t.extId);
}

function Check({ value, note }: { value: CheckValue; note: string | null }) {
  const notNeeded = t('не нужно');
  let pill: ReactNode;
  if (value === true) pill = <span className="tpill ok">{t('да')}</span>;
  else if (value === false) pill = <span className="tpill warn">{t('нет')}</span>;
  else if (value === null || value === undefined) pill = <span className="tpill muted">-</span>;
  else if (['n/a', 'na', 'не нужно', 'not needed'].includes(String(value).toLowerCase())) pill = <span className="tpill muted">{notNeeded}</span>; // i18n-ok
  else pill = <span className="tpill run">{String(value)}</span>;
  return (
    <div>
      {pill}
      {note && <div className="sub">{note}</div>}
    </div>
  );
}

export function PlainList({ items }: { items: ListItem[] }) {
  return (
    <ul className="plain-list">
      {items.map((it, i) => (
        <li key={i}>
          {typeof it === 'string' ? (
            it
          ) : (
            <>
              {it.id && <b>{it.id} </b>}
              {it.title}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function countUnmerged(tasks: CardTask[], git: BoardGit | null, target: string | null): number {
  if (!git) return 0;
  return tasks.filter((t) => {
    if (!t.branch || t.branch === target) return false;
    const bi = git.branches[t.branch];
    return !!bi && bi.exists && !bi.merged;
  }).length;
}

export function TaskTable({
  tasks,
  git,
  target,
  agents = {},
  openAgents,
  endedAgents,
  filter,
  onFilter,
  selectedId,
  shots = {},
}: {
  tasks: CardTask[];
  git: BoardGit | null;
  target: string | null;
  agents?: Record<string, string>;
  openAgents?: Set<string>;
  endedAgents?: Set<string>;
  filter: TaskFilter;
  onFilter: (f: TaskFilter) => void;
  selectedId?: string | null;
  shots?: Record<string, number>;
}) {
  const navigate = useNavigate();
  const openCount = openAgents?.size ?? 0;
  const workCount = tasks.filter((t) => isWorking(t, endedAgents)).length;
  const shownTasks = tasks.filter((t) => (filter === 'work' ? isWorking(t, endedAgents) : filter === 'open' ? !!openAgents?.has(t.extId) : true));
  const chips: [TaskFilter, ReactNode, number][] = [];
  if (workCount > 0 || filter === 'work') chips.push(['work', t('в работе'), workCount]);
  if (openCount > 0 || filter === 'open') chips.push(['open', <><span className="tab-open" />{t('открытые')}</>, openCount]);
  const selRef = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (selectedId) selRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);
  const rows = shownTasks.map((task) => {
    let merge: ReactNode = <span className="tpill muted">-</span>;
    let branch: ReactNode = <span className="sub">-</span>;
    if (task.branch) {
      const bi = git?.branches[task.branch];
      branch = (
        <div>
          <code>{task.branch}</code>
          {bi?.exists && bi.head && <code className="h"> {bi.head}</code>}
        </div>
      );
      if (git) {
        if (task.branch === target) merge = <span className="tpill muted">{t('это таргет')}</span>;
        else if (!bi || !bi.exists) merge = <span className="tpill bad">{t('ветки нет')}</span>;
        else if (bi.merged) merge = <span className="tpill ok">{t('да')}</span>;
        else merge = <span className="tpill warn">{t('нет')}</span>;
      }
    }
    let [label, tone] = TASK_STATES[task.state] ?? [task.state, 'muted'];
    if (task.state === 'todo' && task.liveChildren > 0) [label, tone] = TASK_STATES.in_progress;
    else if (task.state !== 'done' && task.liveChildren === 0 && endedAgents?.has(task.extId)) [label, tone] = [t('Завершен'), 'muted'];
    const agentId = agents[task.extId];
    const cls =
      [task.state === 'done' ? 'is-done' : '', agentId ? 'is-link' : '', selectedId === task.extId ? 'is-selected' : ''].filter(Boolean).join(' ') || undefined;
    return (
      <tr
        key={task.id}
        ref={selectedId === task.extId ? selRef : undefined}
        className={cls}
        onClick={
          agentId
            ? (e) => {
                if ((e.target as HTMLElement).closest('a, button, input, textarea, select')) return;
                if (window.getSelection()?.toString()) return;
                navigate(`/cards/${encodeURIComponent(agentId)}`);
              }
            : undefined
        }
        data-testid={`task-row-${task.extId}`}
      >
        <td className="td-id" data-label="ID">
          {task.extId}
          {openAgents?.has(task.extId) && <span className="tab-open" title={t('Вкладка agterm открыта')} data-testid={`task-open-${task.extId}`} />}
        </td>
        <td className="td-main" data-label={t('Задача')}>
          <div className="t">{task.title}</div>
          {task.liveChildren > 0 && agents[task.extId] && <StopButton cardId={agents[task.extId]} variant="row" />}
          {task.agent && (
            <div className="sub">
              {task.autoclose && task.state !== 'done' ? t('агент: {agent}, автозакрытие', { agent: task.agent }) : t('агент: {agent}', { agent: task.agent })}
            </div>
          )}
          {task.note && <div className="sub">{t('заметка: {note}', { note: task.note })}</div>}
          {shots[task.extId] > 0 && <div className="sub" data-testid={`task-shots-${task.extId}`}>{t('скриншоты до/после: {n}', { n: shots[task.extId] })}</div>}
        </td>
        <td data-label={t('Статус')}>
          <span className={`tpill ${tone}`}>{label}</span>
        </td>
        <td data-label={t('Ветка')}>{branch}</td>
        <td data-label={t('Браузер')}>
          <Check value={task.browser} note={task.browserNote} />
        </td>
        <td data-label={t('Ревью')}>
          <Check value={task.agReview} note={task.reviewNote} />
        </td>
        <td data-label={t('Влито')}>{merge}</td>
      </tr>
    );
  });

  return (
    <>
      {chips.length > 0 && (
        <div className="tt-filter">
          {[['all', t('все'), tasks.length] as [TaskFilter, ReactNode, number], ...chips].map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              className={filter === key ? 'fchip is-on' : 'fchip'}
              aria-pressed={filter === key}
              onClick={() => onFilter(key)}
              title={key === 'work' ? t('Задачи в работе, на ревью, в фиксах и на проверке') : key === 'open' ? t('Задачи с открытой вкладкой agterm') : t('Все подзадачи')}
              data-testid={`tasks-filter-${key}`}
            >
              {label}
              <span className="fchip-n">{n}</span>
            </button>
          ))}
        </div>
      )}
      {shownTasks.length === 0 && <div className="empty">{filter === 'work' ? t('Сейчас ничего не в работе') : t('Нет открытых вкладок')}</div>}
      <table className="table table-tasks">
        <thead>
          <tr>
            <th>ID</th>
            <th>{t('Задача')}</th>
            <th>{t('Статус')}</th>
            <th>{t('Ветка')}</th>
            <th>{t('Браузер')}</th>
            <th>{t('Ревью')}</th>
            <th>{target ? t('Влито в {target}', { target }) : t('Влито')}</th>
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    </>
  );
}
