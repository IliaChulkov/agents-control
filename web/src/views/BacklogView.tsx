import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { autoColumn } from '../../../shared/home.ts';
import type { BacklogItem, HomeColumn } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { AutoRunCheck } from '../components/AutoRunCheck.tsx';
import { LaunchForm, cachedLaunchOptions, loadLaunchOptions } from '../components/LaunchForm.tsx';
import { TicketTitle } from '../components/TicketTitle.tsx';
import { clock, relTime } from '../format.ts';
import { useArmed, useNow } from '../hooks.ts';
import { useHotkeys } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { showToast } from '../toast.ts';
import { useAppState } from '../store.ts';

const NO_COLUMN = t('Без колонки');

function ItemForm({ item, onDone }: { item?: BacklogItem; onDone: () => void }) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [autoRun, setAutoRun] = useState(item?.autoRun ?? false);
  const [prompt, setPrompt] = useState(item?.prompt ?? '');
  const [cwd, setCwd] = useState(item?.cwd ?? cachedLaunchOptions()?.defaults.cwd ?? '');
  const [dirs, setDirs] = useState<string[]>(cachedLaunchOptions()?.dirs ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    titleRef.current?.focus();
    loadLaunchOptions()
      .then((o) => {
        setDirs(o.dirs);
        setCwd((c) => c || o.defaults.cwd);
      })
      .catch(() => undefined);
  }, []);

  const save = async () => {
    if (busy) return;
    if (!title.trim()) {
      setError(t('Назови задачу'));
      titleRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const values = { title: title.trim(), prompt: prompt.trim(), cwd: cwd.trim(), autoRun };
      if (item) await api.backlogUpdate(item.id, values);
      else await api.backlogCreate(values);
      onDone();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('Не удалось сохранить'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="panel bl-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onDone();
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void save();
        }
      }}
      data-testid="backlog-form"
    >
      <input ref={titleRef} className="input" placeholder={t('Название, номер тикета первым')} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} data-testid="backlog-form-title" />
      <textarea className="input" rows={4} placeholder={t('Что сделать: задача для агента, можно оставить пустым')} value={prompt} onChange={(e) => setPrompt(e.target.value)} data-testid="backlog-form-prompt" />
      <input className="input" list={listId} placeholder={t('Папка, например ~/git/web')} value={cwd} onChange={(e) => setCwd(e.target.value)} data-testid="backlog-form-cwd" />
      <datalist id={listId}>
        {dirs.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>
      <AutoRunCheck checked={autoRun} onChange={setAutoRun} testid="backlog-auto-run" />
      <div className="bl-form-foot">
        <span className="sub">{t('⌘Enter сохраняет, Esc закрывает')}</span>
        <button type="button" className="btn btn-sm" onClick={onDone}>
          {t('Отмена')}
        </button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy} data-testid="backlog-form-save">
          {item ? t('Сохранить') : t('Отложить')}
        </button>
      </div>
      {error && <div className="sent-err">{error}</div>}
    </form>
  );
}

function Row({ item, now, selected, onLaunch, onEdit }: { item: BacklogItem; now: number; selected: boolean; onLaunch: () => void; onEdit: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [armed, arm, disarm] = useArmed(4000);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const remove = async () => {
    if (!armed) {
      arm();
      return;
    }
    disarm();
    try {
      await api.backlogDelete(item.id);
      showToast(t('Задача удалена из бэклога'));
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : t('Не удалось удалить'));
    }
  };
  const launched = item.state === 'launched';
  return (
    <div ref={ref} className={`vrow bl-row${selected ? ' is-selected' : ''}${launched ? ' bl-launched' : ''}`} data-testid={`backlog-row-${item.id}`}>
      <span className="vrow-main">
        <span className="vrow-title">
          <TicketTitle title={item.title} />
        </span>
        <span className="vrow-sub">
          <span>{item.cwd}</span>
          {item.sourceId && (
            <span>
              {t('из')}{' '}
              <Link to={`/cards/${encodeURIComponent(item.sourceId)}`} className="linkbtn">
                {item.sourceTitle ?? t('карточки')}
              </Link>
            </span>
          )}
          {launched && item.cardId && (
            <span>
              {t('запущена:')}{' '}
              <Link to={`/cards/${encodeURIComponent(item.cardId)}`} className="linkbtn">
                {t('карточка')}
              </Link>
            </span>
          )}
          {item.prompt && (
            <button type="button" className="linkbtn" onClick={() => setOpen((v) => !v)} data-testid={`backlog-prompt-toggle-${item.id}`}>
              {open ? t('скрыть задачу') : t('задача')}
            </button>
          )}
        </span>
        {open && item.prompt && <span className="bl-prompt">{item.prompt}</span>}
      </span>
      <span className="time" title={clock(item.createdAt)}>
        {relTime(item.createdAt, now)}
      </span>
      {!launched && (
        <span className="bl-actions">
          <button type="button" className="btn btn-sm btn-primary" onClick={onLaunch} data-testid={`backlog-launch-${item.id}`}>
            {t('Запустить')}
          </button>
          <button type="button" className="btn btn-sm" onClick={onEdit} data-testid={`backlog-edit-${item.id}`}>
            {t('Править')}
          </button>
        </span>
      )}
      <button type="button" className={armed ? 'btn btn-sm btn-danger' : 'btn btn-sm'} onClick={() => void remove()} data-testid={`backlog-delete-${item.id}`}>
        {armed ? t('Точно удалить?') : t('Удалить')}
      </button>
    </div>
  );
}

function groups(items: BacklogItem[], columns: HomeColumn[]): { name: string; items: BacklogItem[] }[] {
  const byColumn = new Map<string, BacklogItem[]>();
  for (const item of items) {
    const id = autoColumn({ projectPath: item.projectPath, cwd: item.cwd }, columns);
    const name = columns.find((c) => c.id === id)?.name ?? NO_COLUMN;
    byColumn.set(name, [...(byColumn.get(name) ?? []), item]);
  }
  const order = [...columns.map((c) => c.name), NO_COLUMN];
  return order.filter((n) => byColumn.has(n)).map((name) => ({ name, items: byColumn.get(name)! }));
}

export function BacklogView() {
  const { backlog, home, loaded } = useAppState();
  const now = useNow();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [launch, setLaunch] = useState<BacklogItem | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const open = backlog.filter((i) => i.state === 'open');
  const launched = backlog.filter((i) => i.state === 'launched');
  const grouped = groups(open, home?.columns ?? []);
  const order = grouped.flatMap((g) => g.items);
  const idx = selId ? order.findIndex((i) => i.id === selId) : -1;
  const busy = adding || editId !== null || launch !== null;

  const move = (d: number) => {
    if (order.length === 0) return;
    const next = idx < 0 ? (d > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, idx + d));
    setSelId(order[next].id);
  };

  useHotkeys([
    { keys: 'j', run: () => move(1), when: !busy },
    { keys: 'arrowdown', run: () => move(1), when: !busy },
    { keys: 'k', run: () => move(-1), when: !busy },
    { keys: 'arrowup', run: () => move(-1), when: !busy },
    { keys: 'enter', run: () => setLaunch(order[idx]), when: !busy && idx >= 0 },
    { keys: 'e', run: () => setEditId(order[idx].id), when: !busy && idx >= 0 },
    { keys: 'a', run: () => setAdding(true), when: !busy },
    { keys: 'escape', run: () => (idx >= 0 ? setSelId(null) : navigate('/')), when: !busy },
  ]);

  const markLaunched = (item: BacklogItem) => (cardId: string | null) => {
    api.backlogUpdate(item.id, cardId ? { cardId } : { launched: true }).catch(() => undefined);
  };

  return (
    <div className="votes-page backlog-page">
      <div className="bl-head">
        <h1 className="page-title">{t('Бэклог')}</h1>
        {!adding && (
          <button type="button" className="btn btn-sm" onClick={() => setAdding(true)} data-testid="backlog-add">
            {t('+ Задача')}
          </button>
        )}
      </div>
      <p className="sub">{t('Задачи на потом. Агент откладывает сюда работу, которую заметил по ходу (agc backlog add), или добавь сам. Ничего не запускается, пока ты не нажмешь "Запустить".')}</p>
      {adding && <ItemForm onDone={() => setAdding(false)} />}
      {open.length === 0 && !adding && <div className="empty empty-big">{loaded ? t('Бэклог пуст') : t('Загрузка')}</div>}
      {grouped.map((g) => (
        <section key={g.name}>
          <h2>
            {g.name} <span className="h2-aside">{g.items.length}</span>
          </h2>
          <div className="panel">
            {g.items.map((item) =>
              editId === item.id ? (
                <ItemForm key={item.id} item={item} onDone={() => setEditId(null)} />
              ) : (
                <Row key={item.id} item={item} now={now} selected={item.id === selId} onLaunch={() => setLaunch(item)} onEdit={() => setEditId(item.id)} />
              ),
            )}
          </div>
        </section>
      ))}
      {launched.length > 0 && (
        <section>
          <h2>{t('Запущено за неделю')}</h2>
          <div className="panel">
            {launched.map((item) => (
              <Row key={item.id} item={item} now={now} selected={false} onLaunch={() => undefined} onEdit={() => undefined} />
            ))}
          </div>
        </section>
      )}
      {launch && (
        <LaunchForm
          onClose={() => setLaunch(null)}
          initial={{ cwd: launch.cwd, prompt: launch.prompt || launch.title, name: launch.title, autoRun: launch.autoRun, onLaunched: markLaunched(launch) }}
        />
      )}
    </div>
  );
}
