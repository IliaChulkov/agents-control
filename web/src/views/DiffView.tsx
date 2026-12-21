import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { Card, CardDiff, DiffCommits, DiffFile, DiffScope, PrereviewItem, ReviewComment, ReviewState, ReviewThread } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { editorPhrase, useEditor } from '../components/OpenDirButtons.tsx';
import { ApproveMenu } from '../diff/ApproveMenu.tsx';
import { useContextLines } from '../diff/context.ts';
import { buildRows, extend, findScroller, firstVisible, indexRows, nextHunk, nextOnSide, openTarget, paintCursor, paintSel, rowEl, rowId, revealRow, type Sel } from '../diff/cursor.ts';
import { type CommitRange, rangeLabel, readRange } from '../diff/commits.ts';
import { CommitsMenu } from '../diff/CommitsMenu.tsx';
import { DiffFileView } from '../diff/DiffFileView.tsx';
import { type Draft, EMPTY, keyOf, readDraft, writeDraft } from '../diff/draft.ts';
import { FileTree } from '../diff/FileTree.tsx';
import { BotNote } from '../diff/BotNote.tsx';
import { type BotAction, botByKey, botKey, mergeInto, sameScope, toComment, usePrereview } from '../diff/prereview.ts';
import { readSplit, useNarrow, writeSplit } from '../diff/layout.ts';
import { Minimap } from '../diff/Minimap.tsx';
import { buildTree, treeOrder } from '../diff/tree.ts';
import { lineCount } from '../diff/hunk.ts';
import { isNoise, readHideNoise, writeHideNoise } from '../diff/noise.ts';
import { placeThreads } from '../diff/threads.ts';
import { RoundSummary, ThreadView, type ThreadActions } from '../diff/ThreadView.tsx';
import { hashFile, readViewed, type Viewed, writeViewed } from '../diff/viewed.ts';
import { plural } from '../format.ts';
import { blurActive, focusByTestId, isTyping, useHotkeys } from '../hotkeys.ts';
import { t } from '../i18n.ts';
import { useAppState } from '../store.ts';
import { Icon } from '../components/Icon.tsx';
import { showToast } from '../toast.ts';

const COLLAPSE_LINES = 400;

const SCOPE_LABEL: Record<Exclude<DiffScope, 'commits'>, string> = { project: t('Основная папка'), branch: t('Вся ветка'), work: t('Не закоммичено') };

function diffFailure(error: unknown): { message: string; missing?: 'card' | 'project' } {
  if (!(error instanceof ApiError)) return { message: t('Не удалось загрузить дифф') };
  if (error.status === 404) {
    if (error.message.startsWith('no review round ')) return { message: t('Раунд ревью недоступен для этой папки') };
    if (error.message === 'no project edits for this session') return { message: t('Дифф основной папки недоступен для этой сессии'), missing: 'project' };
    return { message: t('Карточки нет'), missing: 'card' };
  }
  if (error.status === 409) {
    return { message: error.message.startsWith('git diff failed') ? t('Дифф не показать: он слишком большой или git не ответил вовремя') : t('Дифф не показать: папки сессии нет или это не git-репозиторий') };
  }
  return { message: error.message };
}

export function DiffView() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const scopeParam = params.get('scope');
  const wanted = scopeParam === 'work' || scopeParam === 'branch' || scopeParam === 'commits' || scopeParam === 'project' ? scopeParam : null;
  const wantedRange = useMemo(() => (wanted === 'commits' ? readRange(params) : null), [wanted, params]);
  const rangeKey = wantedRange ? `${wantedRange.from}..${wantedRange.to}` : '';
  const sinceRaw = Number(params.get('since'));
  const since = wanted !== 'commits' && Number.isInteger(sinceRaw) && sinceRaw > 0 ? sinceRaw : null;
  const { cards } = useAppState();
  const [own, setOwn] = useState<Card | null>(null);
  const live: Card | undefined = cards[id] ?? (own?.id === id ? own : undefined);
  const inFeed = cards[id] != null;
  const [diff, setDiff] = useState<CardDiff | null>(null);
  const [commits, setCommits] = useState<DiffCommits | null>(null);
  const [error, setError] = useState<ReturnType<typeof diffFailure> | null>(null);
  const autoProject = useRef<{ id: string; tick: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => readDraft(id));
  const [reviews, setReviews] = useState<ReviewState | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [sending, setSending] = useState(false);
  const [approving, setApproving] = useState(false);
  const editor = editorPhrase(useEditor());
  const [viewed, setViewed] = useState<Viewed>(() => readViewed(id));
  const [hideNoise, setHideNoise] = useState(readHideNoise);
  const [query, setQuery] = useState('');
  const [split, setSplit] = useState(readSplit);
  const narrow = useNarrow();
  const fileRefs = useRef(new Map<string, HTMLElement>());
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<Sel | null>(null);
  const cursorRef = useRef<string | null>(null);
  const selRef = useRef<Sel | null>(null);
  const back = `/cards/${encodeURIComponent(id)}`;
  const pre = usePrereview(id);
  const [botSeed, setBotSeed] = useState<PrereviewItem | null>(null);

  const project = diff?.scope === 'project';
  const storageId = project ? `${id}:project` : id;
  const scopes = diff?.scopes.filter((s): s is Exclude<DiffScope, 'commits'> => s !== 'commits') ?? [];

  useLayoutEffect(() => {
    setDiff(null);
    setCommits(null);
  }, [id]);

  useLayoutEffect(() => {
    setDraft(readDraft(storageId));
    setEditing(null);
    setFolds({});
    setViewed(readViewed(storageId));
    setQuery('');
    setBotSeed(null);
    setReviews(null);
    setPicked(null);
    cursorRef.current = null;
    selRef.current = null;
  }, [storageId]);

  useEffect(() => {
    const bar = barRef.current;
    if (!root || !bar) return;
    const sync = () => root.style.setProperty('--dv-bar-h', `${bar.offsetHeight}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [root]);

  useEffect(() => {
    if (!id) return;
    const pinned = autoProject.current;
    autoProject.current = null;
    if (wanted === 'project' && since == null && pinned?.id === id && pinned.tick === tick) {
      setLoading(false);
      return;
    }
    let dead = false;
    setLoading(true);
    api
      .diff(id, wanted, wantedRange, since)
      .then((d) => {
        if (dead) return;
        if (!wanted && d.scope === 'project') {
          autoProject.current = { id, tick };
          const next = new URLSearchParams(params);
          next.set('scope', 'project');
          setParams(next, { replace: true });
        }
        setDiff(d);
        setError(null);
      })
      .catch((e) => {
        if (dead) return;
        if (e instanceof ApiError && e.status === 404) setDiff(null);
        setError(diffFailure(e));
      })
      .finally(() => !dead && setLoading(false));
    return () => {
      dead = true;
    };
  }, [id, wanted, rangeKey, since, tick]);

  const loadReviews = useCallback(() => {
    if (!id) return () => undefined;
    let dead = false;
    api.reviews(id, project).then(
      (r) => !dead && setReviews(r),
      () => undefined,
    );
    return () => {
      dead = true;
    };
  }, [id, project]);
  useEffect(() => loadReviews(), [loadReviews, tick]);

  useEffect(() => {
    if (!id) return;
    let dead = false;
    api.diffCommits(id).then(
      (c) => !dead && setCommits(c),
      () => undefined,
    );
    return () => {
      dead = true;
    };
  }, [id, tick]);

  useEffect(() => {
    if (!id || inFeed) return;
    let dead = false;
    const load = () => api.card(id).then((c) => !dead && setOwn(c), () => undefined);
    void load();
    const timer = window.setInterval(load, 5000);
    return () => {
      dead = true;
      window.clearInterval(timer);
    };
  }, [id, inFeed]);

  useEffect(() => {
    const root = document.documentElement;
    const sync = (e: KeyboardEvent) => root.classList.toggle('meta-down', e.metaKey || e.ctrlKey);
    const off = () => root.classList.remove('meta-down');
    window.addEventListener('keydown', sync);
    window.addEventListener('keyup', sync);
    window.addEventListener('blur', off);
    return () => {
      window.removeEventListener('keydown', sync);
      window.removeEventListener('keyup', sync);
      window.removeEventListener('blur', off);
      off();
    };
  }, []);

  const busy = live?.busy ?? false;
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) setTick((n) => n + 1);
    wasBusy.current = busy;
  }, [busy]);

  const update = useCallback(
    (next: Draft) => {
      setDraft(next);
      writeDraft(storageId, next);
    },
    [storageId],
  );

  const saveComment = (c: ReviewComment) => {
    update({ ...draft, comments: { ...draft.comments, [keyOf(c.path, c.side, c.line)]: c } });
    setEditing(null);
    if (botSeed && botKey(botSeed) === keyOf(c.path, c.side, c.line)) {
      pre.resolve([botSeed.id]);
      setBotSeed(null);
    }
  };

  useEffect(() => {
    if (botSeed && editing !== botKey(botSeed)) setBotSeed(null);
  }, [editing, botSeed]);
  const dropComment = (key: string) => {
    const comments = { ...draft.comments };
    delete comments[key];
    update({ ...draft, comments });
    setEditing(null);
  };

  const ctx = useContextLines(id, diff);
  const allFiles = useMemo(() => treeOrder(buildTree(diff?.files ?? [])), [diff]);
  const noise = useMemo(() => new Set(allFiles.filter(isNoise).map((f) => f.path)), [allFiles]);
  const tree = useMemo(() => buildTree(hideNoise ? allFiles.filter((f) => !noise.has(f.path)) : allFiles), [allFiles, noise, hideNoise]);
  const files = useMemo(() => treeOrder(tree), [tree]);
  const order = useMemo(() => new Map(allFiles.map((f, i) => [f.path, i])), [allFiles]);
  const hashes = useMemo(() => new Map(allFiles.map((f) => [f.path, hashFile(f)])), [allFiles]);
  const seen = useMemo(() => new Set(allFiles.filter((f) => viewed[f.path] != null && viewed[f.path] === hashes.get(f.path)).map((f) => f.path)), [allFiles, viewed, hashes]);
  const seenShown = files.filter((f) => seen.has(f.path)).length;
  const comments = useMemo(
    () =>
      Object.values(draft.comments).sort(
        (a, b) => (order.get(a.path) ?? 1e9) - (order.get(b.path) ?? 1e9) || a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0),
      ),
    [draft.comments, order],
  );
  const total = comments.length;
  const lost = useMemo(() => {
    if (!diff) return [];
    const present = new Set<string>();
    for (const orig of diff.files) {
      const f = ctx.view(orig).file;
      present.add(keyOf(f.path, 'new', null));
      for (const h of f.hunks) {
        for (const l of h.lines) {
          present.add(keyOf(f.path, l.type === 'del' ? 'old' : 'new', l.type === 'del' ? l.old : l.new));
          if (l.type === 'ctx') present.add(keyOf(f.path, 'old', l.old));
        }
      }
    }
    return comments.filter((c) => !present.has(keyOf(c.path, c.side, c.line)));
  }, [diff, comments, ctx.view]);
  const botItems = useMemo(() => (sameScope(pre.status, diff) ? (pre.status?.items ?? []) : []), [pre.status, diff]);
  const bot = useMemo(() => botByKey(botItems), [botItems]);
  const botLost = useMemo(() => {
    if (!diff || !botItems.length) return [];
    const present = new Set<string>();
    for (const orig of files) {
      const f = ctx.view(orig).file;
      present.add(keyOf(f.path, 'new', null));
      for (const h of f.hunks) for (const l of h.lines) present.add(keyOf(f.path, l.type === 'del' ? 'old' : 'new', l.type === 'del' ? l.old : l.new));
    }
    return botItems.filter((it) => !present.has(botKey(it)));
  }, [diff, files, botItems, ctx.view]);
  const fileOf = (path: string) => diff?.files.find((f) => f.path === path);
  const acceptBots = (items: PrereviewItem[]) => {
    if (!items.length) return;
    update({ ...draft, comments: mergeInto(draft.comments, items.map((it) => toComment(it, fileOf(it.path)))) });
    pre.resolve(items.map((it) => it.id));
  };
  const onBot = (it: PrereviewItem, action: BotAction) => {
    if (action === 'accept') acceptBots([it]);
    else if (action === 'drop') pre.resolve([it.id]);
    else {
      setBotSeed(it);
      setPicked(it.line == null ? null : { path: it.path, side: it.side, anchor: it.from ?? it.line, from: it.from ?? it.line, to: it.line });
      setFolds((s) => ({ ...s, [it.path]: true }));
      setEditing(botKey(it));
    }
  };
  const dropBots = (items: PrereviewItem[]) => {
    if (items.length && window.confirm(t('Выкинуть черновики ревьюера: {n}?', { n: items.length }))) pre.resolve(items.map((it) => it.id));
  };
  const callReviewer = () => {
    if (!diff) return;
    const left = pre.status?.items.length ?? 0;
    if (left && !window.confirm(t('Новый запуск заменит неразобранные черновики ревьюера: {n}. Запустить?', { n: left }))) return;
    void pre.start(diff.scope, diff.range);
  };
  const preState = pre.status?.state ?? 'idle';
  const otherScope = !botItems.length && (pre.status?.items.length ?? 0) > 0 ? pre.status : null;
  const showFirstBot = () => {
    const el = root?.querySelector('[data-testid="diff-bot-note"]');
    el?.scrollIntoView({ block: 'center' });
  };

  const canSend = !!diff && !loading && !error && (total > 0 || draft.note.trim() !== '') && !!live?.canMessage && !sending;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const m = await api.review(id, { comments, ...(draft.note.trim() ? { note: draft.note.trim() } : {}), ...(diff ? { scope: diff.scope, ...(diff.range ? { range: diff.range } : {}) } : {}), ...(diff?.since ? { since: diff.since } : {}) });
      if (m.delivered) {
        update(EMPTY);
        showToast(t('Замечания отправлены агенту'));
        navigate(back);
      } else showToast(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setSending(false);
    }
  };

  const emptyDraft = total === 0 && draft.note.trim() === '';
  const canApprove = !!diff && !loading && !error && (!project || (!diff.since && diff.files.length > 0)) && emptyDraft && !!live?.canMessage && !approving && !sending;

  const approve = async (text: string) => {
    if (!canApprove) return;
    setApproving(true);
    try {
      const instruction = project ? t('В папке {dir} закоммить только свои изменения в файлах {files}. Не включай чужие правки. Не делай push.', { dir: diff.cwd, files: JSON.stringify(diff.files.flatMap((f) => f.oldPath ? [f.oldPath, f.path] : [f.path])) }) : text;
      const m = await api.message(id, instruction);
      if (m.delivered) {
        showToast(t('Агенту отправлено: {text}', { text }));
        navigate(back);
      } else showToast(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
    } catch (e) {
      showToast(e instanceof ApiError ? e.message : t('Не удалось отправить'));
    } finally {
      setApproving(false);
    }
  };

  const openLine = (path: string, line: number | null) => {
    api.openFile(id, project ? `${diff.cwd}/${path}` : path, line, project ? undefined : 'worktree').then(
      (r) => r.opened || showToast(t('Не открылось: {error}', { error: r.error ?? path })),
      (e: unknown) => showToast(e instanceof Error ? e.message : t('Не удалось открыть файл')),
    );
  };

  const setScope = (scope: DiffScope, range?: CommitRange) => {
    const next = new URLSearchParams(params);
    next.set('scope', scope);
    next.delete('from');
    next.delete('to');
    next.delete('since');
    if (scope === 'commits' && range) {
      next.set('from', range.from);
      next.set('to', range.to);
    }
    setParams(next, { replace: true });
  };

  const setSince = (n: number | null) => {
    const next = new URLSearchParams(params);
    if (n == null) next.delete('since');
    else {
      next.set('since', String(n));
      if (project) next.set('scope', 'project');
      if (next.get('scope') === 'commits') next.set('scope', 'work');
      next.delete('from');
      next.delete('to');
    }
    setParams(next, { replace: true });
  };

  const openThreads = useMemo(() => {
    const by = new Map<string, ReviewThread[]>();
    if (!reviews || !diff || diff.scope === 'commits') return by;
    for (const t of [...reviews.rounds.flatMap((r) => r.threads), ...reviews.questions]) {
      if (t.closed) continue;
      by.set(t.path, [...(by.get(t.path) ?? []), t]);
    }
    return by;
  }, [reviews, diff]);

  const closeThreads = (match: (t: ReviewThread) => boolean) =>
    setReviews((r) => r && { rounds: r.rounds.map((x) => ({ ...x, threads: x.threads.map((t) => (match(t) ? { ...t, closed: true } : t)) })), questions: r.questions.map((t) => (match(t) ? { ...t, closed: true } : t)) });

  const failed = (e: unknown, fallback: string) => showToast(e instanceof ApiError ? e.message : fallback);
  const canMessage = !!live?.canMessage;
  const actions: ThreadActions = useMemo(
    () => ({
      canReply: canMessage,
      onReply: async (thread, text) => {
        try {
          const m = await api.reviewReply(id, thread.id, text);
          if (!m.delivered) {
            showToast(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
            return false;
          }
          showToast(t('Ответ ушел агенту'));
          loadReviews();
          return true;
        } catch (e) {
          failed(e, t('Не удалось отправить'));
          return false;
        }
      },
      onClose: (thread) => {
        closeThreads((x) => x.id === thread.id);
        api.reviewClose(id, thread.id).then(
          () => loadReviews(),
          (e: unknown) => {
            failed(e, t('Не удалось закрыть'));
            loadReviews();
          },
        );
      },
      onAsk: canMessage
        ? async (path, span, code, text) => {
            try {
              const m = await api.reviewQuestion(id, { path, from: span.from, to: span.to, code, text, ...(diff ? { scope: diff.scope, ...(diff.range ? { range: diff.range } : {}) } : {}), ...(diff?.since ? { since: diff.since } : {}) });
              if (!m.delivered) {
                showToast(m.error ? t('Не дошло: {error}', { error: m.error }) : t('Не дошло до вкладки'));
                return false;
              }
              showToast(t('Вопрос {ref} ушел агенту', { ref: m.thread?.ref ?? '' }));
              loadReviews();
              return true;
            } catch (e) {
              failed(e, t('Не удалось отправить'));
              return false;
            }
          }
        : undefined,
    }),
    [id, canMessage, loadReviews, diff],
  );

  const closeRound = (n: number) => {
    closeThreads((t) => t.round === n);
    api.reviewCloseRound(id, n).then(
      () => loadReviews(),
      (e: unknown) => {
        failed(e, t('Не удалось закрыть'));
        loadReviews();
      },
    );
  };

  const isOpen = (f: DiffFile) => folds[f.path] ?? (f.status !== 'deleted' && lineCount(f) <= COLLAPSE_LINES && !noise.has(f.path) && !seen.has(f.path));
  const openFiles = useMemo(() => files.filter(isOpen), [files, folds, noise, seen]);
  const shown = useMemo(() => new Map(files.map((f) => [f.path, ctx.view(f)])), [files, ctx.view]);
  const rows = useMemo(() => buildRows(openFiles.map((f) => shown.get(f.path)?.file ?? f)), [openFiles, shown]);
  const rowIdx = useMemo(() => indexRows(rows), [rows]);
  const strayThreads = useMemo(() => {
    const out: ReviewThread[] = [];
    const inDiff = new Set(files.map((f) => f.path));
    for (const [path, list] of openThreads) {
      if (!inDiff.has(path)) out.push(...list);
    }
    for (const f of files) {
      const list = openThreads.get(f.path);
      if (list) out.push(...placeThreads(shown.get(f.path)?.file ?? f, list).rest);
    }
    return out;
  }, [files, shown, openThreads]);
  const lastRound = reviews?.rounds[0] ?? null;

  useLayoutEffect(() => {
    if (!root) return;
    paintCursor(root, cursorRef.current);
    paintSel(root, rows, selRef.current);
  });

  const barH = () => barRef.current?.offsetHeight ?? 0;
  const putCursor = (i: number) => {
    const r = rows[i];
    if (!r || !root) return;
    cursorRef.current = r.id;
    paintCursor(root, r.id);
    const el = rowEl(root, r.id);
    const sc = findScroller(root);
    if (el && sc) revealRow(el, sc, barH());
  };
  const setSel = (sel: Sel | null) => {
    selRef.current = sel;
    if (root) paintSel(root, rows, sel);
  };
  const cursorAt = () => (cursorRef.current != null ? (rowIdx.get(cursorRef.current) ?? -1) : -1);
  const seed = () => {
    const sc = findScroller(root);
    const id = root && sc ? firstVisible(root, sc, barH()) : null;
    return (id != null ? rowIdx.get(id) : undefined) ?? 0;
  };
  const stepCursor = (d: 1 | -1) => {
    const i = cursorAt();
    setSel(null);
    putCursor(i < 0 ? seed() : Math.max(0, Math.min(rows.length - 1, i + d)));
  };
  const hunkCursor = (d: 1 | -1) => {
    const i = cursorAt();
    setSel(null);
    putCursor(i < 0 ? seed() : nextHunk(rows, i, d));
  };
  const extendCursor = (d: 1 | -1) => {
    const i = cursorAt();
    if (i < 0) return putCursor(seed());
    const cur = rows[i];
    const side = selRef.current && selRef.current.path === cur.path ? selRef.current.side : cur.side;
    const j = nextOnSide(rows, i, d, cur.path, side);
    if (j === i) return;
    setSel(extend(selRef.current, cur, rows[j]));
    putCursor(j);
  };
  const commentCursor = () => {
    let i = cursorAt();
    if (i < 0) {
      i = seed();
      putCursor(i);
    }
    const r = rows[i];
    if (!r) return;
    const sel = selRef.current;
    const saved = draft.comments[r.id];
    const range =
      sel && sel.path === r.path && sel.from < sel.to
        ? sel
        : saved && saved.line != null && saved.from != null && saved.from < saved.line
          ? { path: r.path, side: saved.side, anchor: saved.from, from: saved.from, to: saved.line }
          : { path: r.path, side: r.side, anchor: r.line, from: r.line, to: r.line };
    setSel(null);
    setPicked(range);
    setEditing(rowId(r.path, range.side, range.to));
  };
  const openCursor = () => {
    const i = cursorAt();
    if (i >= 0) openLine(rows[i].path, openTarget(rows[i]));
  };
  const onListClick = (e: MouseEvent<HTMLElement>) => {
    const rk = (e.target as HTMLElement).closest<HTMLElement>('[data-rk]')?.getAttribute('data-rk');
    if (!rk || !root) return;
    cursorRef.current = rk;
    paintCursor(root, rk);
    setSel(null);
  };

  const toggleViewed = (f: DiffFile) => {
    const next = { ...viewed };
    if (seen.has(f.path)) delete next[f.path];
    else next[f.path] = hashes.get(f.path) ?? '';
    setViewed(next);
    writeViewed(storageId, next);
    setFolds((s) => {
      const rest = { ...s };
      delete rest[f.path];
      return rest;
    });
  };
  const toggleNoise = () => {
    writeHideNoise(!hideNoise);
    setHideNoise(!hideNoise);
  };
  const markTop = () => {
    const top = files.find((f) => (fileRefs.current.get(f.path)?.getBoundingClientRect().bottom ?? 0) > (barRef.current?.getBoundingClientRect().bottom ?? 70)) ?? files[files.length - 1];
    if (top) toggleViewed(top);
  };
  const jump = (d: number) => {
    if (!files.length) return;
    const tops = files.map((f) => fileRefs.current.get(f.path)?.getBoundingClientRect().top ?? 0);
    const cur = tops.findIndex((t) => t > 60);
    const at = cur < 0 ? files.length - 1 : cur - 1;
    const next = Math.max(0, Math.min(files.length - 1, d > 0 ? at + 1 : tops[Math.max(at, 0)] < 50 ? at : at - 1));
    fileRefs.current.get(files[next].path)?.scrollIntoView({ block: 'start' });
  };

  useHotkeys([
    {
      keys: 'escape',
      typing: true,
      run: () => (isTyping(document.activeElement) ? blurActive() : selRef.current ? setSel(null) : navigate(back)),
    },
    { keys: 'r', run: () => setTick((n) => n + 1) },
    { keys: 'b', run: () => diff && setScope(scopes[(diff.scopes.indexOf(diff.scope) + 1) % scopes.length]), when: scopes.length > 1 },
    { keys: 'j', run: () => jump(1) },
    { keys: 'k', run: () => jump(-1) },
    { keys: 'v', run: markTop },
    { keys: 'arrowdown', run: () => stepCursor(1), when: rows.length > 0 },
    { keys: 'arrowup', run: () => stepCursor(-1), when: rows.length > 0 },
    { keys: 'shift+arrowdown', run: () => extendCursor(1), when: rows.length > 0 },
    { keys: 'shift+arrowup', run: () => extendCursor(-1), when: rows.length > 0 },
    { keys: 'n', run: () => hunkCursor(1), when: rows.length > 0 },
    { keys: 'p', run: () => hunkCursor(-1), when: rows.length > 0 },
    { keys: 'c', run: commentCursor, when: rows.length > 0 },
    { keys: 'enter', run: commentCursor, when: rows.length > 0 },
    { keys: 'o', run: openCursor, when: rows.length > 0 },
    { keys: '/', run: () => focusByTestId('diff-search', true) },
    { keys: 'mod+enter', typing: true, run: () => void send(), when: canSend && editing == null },
  ]);

  const title = live?.title ?? t('карточка');
  const commitsLabel = diff?.scope === 'commits' && diff.range ? rangeLabel(commits?.commits ?? [], diff.range) : null;

  return (
    <div className="dv" data-testid="diff-view" ref={setRoot}>
      <div className="dv-bar" ref={barRef}>
        <Link to={back} className="dv-back" data-testid="diff-back">
          ← {title}
        </Link>
        {diff && diff.scopes.length > 1 && (
          <div className="kb-chips" role="group" aria-label={t('Что показывать')}>
            {scopes.map((s) => (
              <button key={s} type="button" className={diff.scope === s ? 'fchip is-on' : 'fchip'} aria-pressed={diff.scope === s} onClick={() => setScope(s)} title={s === 'project' ? t('Только файлы, которые агент менял в основной папке проекта') : s === 'branch' ? t('Коммиты ветки и рабочая папка против {base} (B)', { base: diff.base ?? t('базы') }) : t('Только то, что еще не закоммичено (B)')} data-testid={`diff-scope-${s}`}>
                {s === 'work' && scopes.includes('project') ? t('Папка сессии') : SCOPE_LABEL[s]}
              </button>
            ))}
            {commits && commits.commits.length > 0 && <CommitsMenu commits={commits.commits} truncated={commits.truncated} range={diff.range ?? wantedRange} active={diff.scope === 'commits'} onPick={(r) => setScope('commits', r)} />}
          </div>
        )}
        <div className="kb-chips dv-split-toggle" role="group" aria-label={t('Раскладка строк')}>
          {([false, true] as const).map((on) => (
            <button
              key={String(on)}
              type="button"
              className={split === on ? 'fchip is-on' : 'fchip'}
              aria-pressed={split === on}
              onClick={() => {
                setSplit(on);
                writeSplit(on);
              }}
              title={on ? t('Старая версия слева, новая справа') : t('Удаленные и добавленные строки друг под другом')}
              data-testid={on ? 'diff-layout-split' : 'diff-layout-unified'}
            >
              {on ? t('Рядом') : t('Подряд')}
            </button>
          ))}
        </div>
        {diff && (
          <span className="sub" data-testid="diff-stat" title={commitsLabel ?? diff.cwd}>
            {diff.branch && <code>{diff.branch}</code>} {diff.scope === 'branch' && diff.base ? t('от {base}, ', { base: diff.base }) : ''}
            {commitsLabel ? `${commitsLabel}, ` : ''}
            {diff.since ? t('правки после раунда {n}, ', { n: diff.since }) : ''}
            {allFiles.length} {plural(allFiles.length, 'файл', 'файла', 'файлов')}, <span className="dv-plus">+{diff.additions}</span> <span className="dv-minus">−{diff.deletions}</span>
            {busy && t(', агент еще работает')}
          </span>
        )}
        {diff && allFiles.length > 0 && (
          <span className="sub" data-testid="diff-progress" title={t('Отметки хранятся в этом браузере. Файл, который изменился, теряет отметку')}>
            {t('{n} из {total} просмотрено', { n: seenShown, total: files.length })}
          </span>
        )}
        <button type="button" className="btn btn-sm" disabled={loading} onClick={() => setTick((n) => n + 1)} title={t('Обновить дифф (R)')} data-testid="diff-refresh">
          {loading ? t('Загружаю') : t('Обновить')}
        </button>
        <button
          type="button"
          className="btn btn-sm dv-bot-call"
          disabled={!diff || allFiles.length === 0 || preState === 'running' || pre.starting}
          onClick={callReviewer}
          title={preState === 'running' ? t('Ревьюер работает: читает дифф в отдельной вкладке agterm') : t('Позвать ревьюера: ревью этого диффа отдельным агентом. Его замечания появятся черновиками у строк')}
          data-testid="diff-bot-call"
        >
          <Icon name="review" />
          <span className="dv-bot-call-label">{preState === 'running' || pre.starting ? t('Ревьюер работает…') : t('Позвать ревьюера')}</span>
        </button>
        {botItems.length > 0 && (
          <button type="button" className="tpill dv-bot-badge" onClick={showFirstBot} title={t('Показать первый черновик ревьюера')} data-testid="diff-bot-badge">
            {botItems.length} {plural(botItems.length, 'черновик', 'черновика', 'черновиков')}
          </button>
        )}
        {emptyDraft && project && diff.since && allFiles.length > 0 && (
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => setSince(null)} data-testid="diff-approve-full">
            {t('Весь дифф для одобрения')}
          </button>
        )}
        {emptyDraft && !(project && diff.since) && (
          <ApproveMenu
            allowPush={!project}
            disabled={!canApprove}
            sending={approving}
            title={live?.canMessage ? t('Нет замечаний. Сказать агенту, что дифф принят') : t('Сессия не открыта во вкладке agterm. Агенту не написать')}
            onPick={(text) => void approve(text)}
          />
        )}
        <button
          type="button"
          className="btn btn-primary btn-sm dv-send"
          disabled={!canSend}
          onClick={() => void send()}
          title={live?.canMessage ? t('Отправить все замечания агенту одним сообщением (⌘Enter)') : t('Сессия не открыта во вкладке agterm. Замечания сохранятся в браузере')}
          data-testid="diff-send"
        >
          {sending ? t('Отправляю') : total > 0 ? t('Отправить агенту: {n} {comments}', { n: total, comments: plural(total, 'замечание', 'замечания', 'замечаний') }) : t('Отправить агенту')}
        </button>
      </div>

      {(botItems.length > 0 || otherScope || preState === 'error') && (
        <div className="dv-bot-bar" data-testid="diff-bot-bar">
          {botItems.length > 0 && (
            <>
              <span className="sub">
                {t('Черновики ревьюера: {n}.', { n: botItems.length })} {(['HIGH', 'MEDIUM', 'LOW'] as const).map((sv) => {
                  const n = botItems.filter((it) => it.severity === sv).length;
                  return n ? `${sv} ${n} ` : '';
                })}
              </span>
              <button type="button" className="btn btn-sm" onClick={() => acceptBots(botItems)} data-testid="diff-bot-accept-all">
                {t('Принять все')}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => dropBots(botItems)} data-testid="diff-bot-drop-all">
                {t('Выкинуть все')}
              </button>
            </>
          )}
          {otherScope && (
            <>
              <span className="sub">
                {otherScope.scope === 'project'
                  ? t('Черновики ревьюера ({n}) сделаны для основной папки', { n: otherScope.items.length })
                  : otherScope.scope === 'commits'
                    ? t('Черновики ревьюера ({n}) сделаны для других коммитов', { n: otherScope.items.length })
                    : otherScope.scope === 'branch'
                      ? t('Черновики ревьюера ({n}) сделаны для всей ветки', { n: otherScope.items.length })
                      : t('Черновики ревьюера ({n}) сделаны для незакоммиченного', { n: otherScope.items.length })}
              </span>
              {otherScope.scope && otherScope.scope !== 'commits' && (
                <button type="button" className="btn btn-sm" onClick={() => setScope(otherScope.scope as DiffScope)} data-testid="diff-bot-scope">
                  {t('Показать')}
                </button>
              )}
              {otherScope.scope === 'commits' && otherScope.range && (
                <button type="button" className="btn btn-sm" onClick={() => setScope('commits', otherScope.range ?? undefined)} data-testid="diff-bot-scope">
                  {t('Показать')}
                </button>
              )}
            </>
          )}
          {preState === 'error' && (
            <>
              <span className="sub dv-bot-error">{t('Ревью не удалось: {error}', { error: pre.status?.error ?? '' })}</span>
              <button type="button" className="linkbtn" onClick={() => pre.resolve([])} data-testid="diff-bot-dismiss">
                {t('скрыть')}
              </button>
            </>
          )}
        </div>
      )}

      {error && (
        <div className="empty empty-big">
          {error.message}
          {error.missing === 'project' && (
            <div>
              <button type="button" className="btn btn-sm" onClick={() => setScope('work')} data-testid="diff-project-reset">
                {t('Папка сессии')}
              </button>
            </div>
          )}
          {!error.missing && wanted === 'commits' && (
            <div>
              <button type="button" className="btn btn-sm" onClick={() => setScope('branch')} data-testid="diff-commits-reset">
                {t('Показать всю ветку')}
              </button>
            </div>
          )}
          {!error.missing && since != null && (
            <div>
              <button type="button" className="btn btn-sm" onClick={() => setSince(null)} data-testid="diff-since-reset">
                {t('Показать весь дифф')}
              </button>
            </div>
          )}
        </div>
      )}
      {!error && !diff && <div className="empty empty-big">{t('Загрузка')}</div>}
      {diff && allFiles.length === 0 && (
        <div className="empty empty-big" data-testid="diff-empty">
          {diff.since
            ? t('После раунда {n} агент ничего не менял', { n: diff.since })
            : project
              ? t('В основной папке нет незакоммиченных правок этой сессии')
              : diff.scope === 'work'
                ? t('В папке сессии нет незакоммиченных изменений')
                : diff.scope === 'commits'
                  ? t('Изменений нет в этих коммитах')
                  : t('Изменений нет')}
          {diff.since != null && (
            <div>
              <button type="button" className="btn btn-sm" onClick={() => setSince(null)} data-testid="diff-since-reset">
                {t('Показать весь дифф')}
              </button>
            </div>
          )}
        </div>
      )}

      {diff && allFiles.length > 0 && (
        <div className="dv-main">
          <nav className="dv-files" aria-label={t('Файлы')}>
            <div className="dv-tools">
              <input
                type="search"
                className="input dv-search"
                value={query}
                placeholder={t('Поиск по файлам ( / )')}
                aria-label={t('Поиск по файлам')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && query) {
                    e.stopPropagation();
                    setQuery('');
                  }
                }}
                data-testid="diff-search"
              />
              <label className="dv-noise-toggle" title={t('Lock-файлы, минифицированные файлы, логи, служебные папки и большие новые файлы')}>
                <input type="checkbox" checked={hideNoise} onChange={toggleNoise} data-testid="diff-hide-noise" />
                <span>{t('скрыть шум')}</span>
                <span className="sub" data-testid="diff-noise-count">
                  {noise.size}
                </span>
              </label>
            </div>
            {lastRound && <RoundSummary round={lastRound} since={since} onSince={setSince} onCloseRound={closeRound} />}
            <FileTree key={id} tree={tree} comments={comments} query={query} viewed={seen} noise={noise} onPick={(path) => fileRefs.current.get(path)?.scrollIntoView({ block: 'start' })} />
            <label className="dv-general">
              <span className="sub">{t('Общее замечание')}</span>
              <textarea className="input" rows={3} value={draft.note} placeholder={t('Необязательно: про весь дифф')} onChange={(e) => update({ ...draft, note: e.target.value })} data-testid="diff-note" />
            </label>
            {lost.length > 0 && (
              <div className="dv-lost" data-testid="diff-lost">
                <span className="sub">{t('Замечания к строкам, которых уже нет в диффе. Они тоже уйдут агенту')}</span>
                {lost.map((c) => (
                  <div key={keyOf(c.path, c.side, c.line)} className="dv-lost-row">
                    <span className="dv-lost-text" title={c.code}>
                      <code>
                        {c.path.split('/').pop()}
                        {c.line != null && `:${c.line}`}
                      </code>{' '}
                      {c.text}
                    </span>
                    <button type="button" className="linkbtn" onClick={() => dropComment(keyOf(c.path, c.side, c.line))} data-testid="diff-lost-delete">
                      {t('удалить')}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {strayThreads.length > 0 && (
              <div className="dv-stray" data-testid="diff-stray">
                <span className="sub">{t('Треды вне диффа на экране: строки нет, она вне показанных кусков или файл скрыт')}</span>
                {strayThreads.map((thread) => (
                  <ThreadView key={thread.id} t={thread} actions={actions} where />
                ))}
              </div>
            )}
            {botLost.length > 0 && (
              <div className="dv-lost" data-testid="diff-bot-lost">
                <span className="sub">{t('Черновики ревьюера к строкам, которых сейчас не видно в диффе')}</span>
                {botLost.map((it) => (
                  <BotNote key={it.id} item={it} onAction={onBot} editable={false} where={`${it.path.split('/').pop()}${it.line != null ? `:${it.line}` : ''}`} />
                ))}
              </div>
            )}
            {diff.truncated && <div className="sub">{t('Дифф большой, показан не весь')}</div>}
          </nav>

          <div className="dv-list" onClickCapture={onListClick}>
            {files.length === 0 && <div className="empty">{t('Все файлы скрыты как шум')}</div>}
            {files.map((f) => (
              <DiffFileView
                key={storageId + f.path}
                cardId={id}
                scope={diff.scope}
                range={diff.range}
                since={diff.since ?? null}
                file={shown.get(f.path)?.file ?? f}
                gaps={shown.get(f.path)?.gaps}
                gapBusy={ctx.isLoading(f.path)}
                onExpand={(g, dir) => ctx.expand(f, g, dir)}
                threads={openThreads.get(f.path)}
                actions={actions}
                bot={bot}
                onBot={onBot}
                seed={botSeed}
                open={isOpen(f)}
                noise={noise.has(f.path)}
                viewed={seen.has(f.path)}
                onViewed={() => toggleViewed(f)}
                onToggle={() => setFolds((s) => ({ ...s, [f.path]: !isOpen(f) }))}
                comments={draft.comments}
                editing={editing}
                onEdit={setEditing}
                onSave={saveComment}
                onDrop={dropComment}
                editor={editor}
                onOpenFile={openLine}
                split={split && !narrow}
                picked={picked?.path === f.path ? picked : null}
                onPick={(r) => setPicked(r && { ...r, path: f.path })}
                sectionRef={(el) => {
                  if (el) fileRefs.current.set(f.path, el);
                  else fileRefs.current.delete(f.path);
                }}
              />
            ))}
          </div>
          <Minimap root={root} version={[diff, openFiles, draft.comments, ctx.version]} />
        </div>
      )}
    </div>
  );
}
