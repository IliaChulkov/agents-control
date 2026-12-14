import { Fragment, useMemo, useState, type MouseEvent } from 'react';
import { Icon } from '../components/Icon.tsx';
import { isTouch } from '../viewport.ts';
import type { DiffFile, DiffHunk, DiffLine, DiffScope, PrereviewItem, ReviewComment, ReviewThread } from '../../../shared/types.ts';
import { BotNote } from './BotNote.tsx';
import type { BotAction } from './prereview.ts';
import { CommentBox } from './CommentBox.tsx';
import type { Dir, GapInfo } from './context.ts';
import { keyOf } from './draft.ts';
import type { CommitRange } from './commits.ts';
import { filePreview, hasPreview, PreviewToggle, type PreviewMode } from './FilePreview.tsx';
import { GapBar } from './GapBar.tsx';
import { hunkTitle, lineCount } from './hunk.ts';
import { HIGHLIGHT_MAX_LINES, highlightHunk, langOf, renderCode, useHighlighter, type Tok } from './highlight.tsx';
import { splitRows } from './splitRows.ts';
import { AskBox, ThreadView, type ThreadActions } from './ThreadView.tsx';
import { hunkCode, hunkSpan, placeThreads } from './threads.ts';
import { hunkWordDiff, type Seg } from './wordDiff.ts';
import { t } from '../i18n.ts';

export interface Range {
  side: 'old' | 'new';
  anchor: number;
  from: number;
  to: number;
}

const sideOf = (l: DiffLine): 'old' | 'new' => (l.type === 'del' ? 'old' : 'new');
const numOf = (l: DiffLine, side: 'old' | 'new') => (side === 'old' ? l.old : l.new);
const rangeLabel = (r: { from: number; to: number } | null, line: number | null) => (r && r.from < r.to ? t('Замечание к строкам {from}–{to}', { from: r.from, to: r.to }) : line != null ? t('Замечание к строке {n}', { n: line }) : t('Замечание'));

function SuggestionDiff({ code, suggestion }: { code: string; suggestion: string }) {
  const before = code ? code.split('\n') : [];
  const after = suggestion ? suggestion.split('\n') : [];
  return (
    <div className="dv-sugg" data-testid="diff-suggestion">
      {before.map((t, i) => (
        <div key={`d${i}`} className="dv-sugg-line dv-del">
          <span className="dv-sugg-sign">−</span>
          <span className="dv-sugg-text">{t}</span>
        </div>
      ))}
      {after.map((t, i) => (
        <div key={`a${i}`} className="dv-sugg-line dv-add">
          <span className="dv-sugg-sign">+</span>
          <span className="dv-sugg-text">{t}</span>
        </div>
      ))}
    </div>
  );
}

const STATUS_LABEL: Record<DiffFile['status'], string> = { added: t('новый'), deleted: t('удален'), modified: t('изменен'), renamed: t('переименован') };

export interface DiffFileViewProps {
  cardId: string;
  scope: DiffScope;
  range?: CommitRange | null;
  since?: number | null;
  file: DiffFile;
  open: boolean;
  noise: boolean;
  viewed: boolean;
  onViewed: () => void;
  onToggle: () => void;
  comments: Record<string, ReviewComment>;
  editing: string | null;
  onEdit: (key: string | null) => void;
  onSave: (c: ReviewComment) => void;
  onDrop: (key: string) => void;
  sectionRef: (el: HTMLElement | null) => void;
  editor: string;
  onOpenFile: (path: string, line: number | null) => void;
  split?: boolean;
  picked: Range | null;
  onPick: (r: Range | null) => void;
  gaps?: GapInfo[];
  gapBusy?: boolean;
  onExpand?: (g: number, dir: Dir) => void;
  threads?: ReviewThread[];
  actions?: ThreadActions;
  bot?: Record<string, PrereviewItem[]>;
  onBot?: (item: PrereviewItem, action: BotAction) => void;
  seed?: PrereviewItem | null;
}

const NO_THREADS: ReviewThread[] = [];

export function DiffFileView({ cardId, scope, range, since = null, file: f, open, noise, viewed, onViewed, onToggle, comments, editing, onEdit, onSave, onDrop, sectionRef, editor, onOpenFile, split = false, picked, onPick: setPicked, gaps, gapBusy = false, onExpand, threads = NO_THREADS, actions, bot, onBot, seed }: DiffFileViewProps) {
  const fileKey = keyOf(f.path, 'new', null);
  const fileNote = comments[fileKey];
  const [mode, setMode] = useState<PreviewMode>('diff');
  const bots = (key: string) => bot?.[key] ?? [];
  const botList = (key: string) => (onBot ? bots(key).map((it) => <BotNote key={it.id} item={it} onAction={onBot} />) : null);
  const seeded = (key: string, saved: string | undefined) => {
    const add = seed && keyOf(seed.path, seed.side, seed.line) === key ? seed.text : '';
    return saved && add ? `${saved}\n\n${add}` : saved || add;
  };
  const preview = open ? filePreview(cardId, scope, f, mode, range, since) : null;
  const placed = useMemo(() => placeThreads(f, threads), [f, threads]);
  const [asking, setAsking] = useState<number | null>(null);
  const threadList = (list: ReviewThread[] | undefined) => (actions && list?.length ? list.map((t) => <ThreadView key={t.id} t={t} actions={actions} />) : null);
  const lineThreads = (l: DiffLine) => (l.type !== 'del' && l.new != null ? threadList(placed.lines.get(l.new)) : null);
  const askButton = (hi: number) =>
    actions?.onAsk && (
      <button type="button" className={asking === hi ? 'dv-ask is-on' : 'dv-ask'} onClick={() => setAsking(asking === hi ? null : hi)} title={t('Спросить агента, зачем это изменение')} aria-label={t('Спросить агента про этот кусок')} data-testid="diff-hunk-ask">
        ?
      </button>
    );
  const hunkExtra = (h: DiffHunk, hi: number) => {
    const ask = asking === hi && actions?.onAsk ? actions.onAsk : null;
    const list = threadList(placed.hunks.get(hi));
    if (!ask && !list) return null;
    return (
      <>
        {list}
        {ask && <AskBox submit={(text) => ask(f.path, hunkSpan(h), hunkCode(h), text)} onCancel={() => setAsking(null)} />}
      </>
    );
  };

  const savedRange = (c: ReviewComment | undefined): Range | null => (c && c.line != null && c.from != null && c.from < c.line ? { side: c.side, anchor: c.from, from: c.from, to: c.line } : null);
  const current: Range | null = editing == null ? null : picked && editing === keyOf(f.path, picked.side, picked.to) ? picked : savedRange(comments[editing]);
  const inRange = (l: DiffLine) => {
    if (!current || current.from === current.to) return false;
    const n = numOf(l, current.side);
    return n != null && n >= current.from && n <= current.to && (current.side === 'old' || l.type !== 'del') && (current.side === 'new' || l.type !== 'add');
  };
  const rangeCode = (r: Range) =>
    f.hunks
      .flatMap((h) => h.lines)
      .filter((l) => {
        const n = numOf(l, r.side);
        return n != null && n >= r.from && n <= r.to && (r.side === 'old' ? l.type !== 'add' : l.type !== 'del');
      })
      .map((l) => l.text)
      .join('\n');

  const ctxSide = (l: DiffLine): 'old' | 'new' => (l.type === 'ctx' && !comments[keyOf(f.path, 'new', l.new)] && comments[keyOf(f.path, 'old', l.old)] ? 'old' : 'new');
  const rk = (l: DiffLine) => keyOf(f.path, sideOf(l), numOf(l, sideOf(l)));
  const unifiedSide = (l: DiffLine) => (l.type === 'ctx' ? ctxSide(l) : sideOf(l));

  const click = (e: MouseEvent, l: DiffLine, side: 'old' | 'new', key: string) => {
    const line = numOf(l, side);
    const shift = e.shiftKey && line != null && current != null && current.side === side;
    if (!shift && window.getSelection()?.toString()) return;
    if (shift) {
      const anchor = current.anchor;
      const r: Range = { side, anchor, from: Math.min(anchor, line), to: Math.max(anchor, line) };
      setPicked(r);
      onEdit(keyOf(f.path, side, r.to));
      return;
    }
    if (editing === key) {
      onEdit(null);
      return;
    }
    const sr = savedRange(comments[key]);
    setPicked(sr ?? (line != null ? { side, anchor: line, from: line, to: line } : null));
    onEdit(key);
  };

  const words = useMemo(() => new Map<DiffLine[], Map<number, Seg[]>>(), [f.hunks]);
  const wordsOf = (lines: DiffLine[]) => {
    let m = words.get(lines);
    if (!m) words.set(lines, (m = hunkWordDiff(lines)));
    return m;
  };

  const openAt = (lines: DiffLine[], i: number) => {
    const l = lines[i];
    if (l.new != null) return onOpenFile(f.path, l.new);
    const near = lines.slice(i + 1).find((x) => x.new != null) ?? [...lines.slice(0, i)].reverse().find((x) => x.new != null);
    onOpenFile(f.path, near?.new ?? null);
  };

  const gapAt = new Map((gaps ?? []).map((g) => [g.at, g]));
  const gapBar = (at: number) => {
    const g = gapAt.get(at);
    return g && onExpand ? <GapBar gap={g} busy={gapBusy} onExpand={onExpand} /> : null;
  };

  const lang = langOf(f.path);
  const hl = useHighlighter(open && !f.binary && lang != null && lineCount(f) <= HIGHLIGHT_MAX_LINES);
  const syntax = useMemo(() => {
    const m = new Map<DiffLine[], (Tok[] | null)[]>();
    if (hl && lang) for (const h of f.hunks) m.set(h.lines, highlightHunk(hl, lang, h.lines));
    return m;
  }, [hl, lang, f.hunks]);

  const info = (l: DiffLine, side: 'old' | 'new') => {
    const line = numOf(l, side);
    const key = keyOf(f.path, side, line);
    const saved = comments[key];
    const isEditing = editing === key;
    const ranged = isEditing && current && current.from < current.to ? current : savedRange(saved);
    return { side, line, key, saved, isEditing, ranged };
  };
  type Info = ReturnType<typeof info>;

  const noteBody = (l: DiffLine, n: Info) => {
    const r = current && current.from < current.to ? current : null;
    const code = r ? rangeCode(r) : l.text;
    return (
      <>
        <div className="dv-note-label">{rangeLabel(n.ranged, n.line)}</div>
        {n.isEditing ? (
          <CommentBox
            initial={seeded(n.key, n.saved?.text)}
            suggestable={n.side === 'new' && n.line != null}
            initialSuggestion={n.saved?.suggestion}
            original={code}
            onSave={(text, suggestion) => onSave({ path: f.path, line: n.line, ...(r ? { from: r.from } : {}), side: n.side, code, ...(suggestion != null ? { suggestion } : {}), text })}
            onCancel={() => onEdit(null)}
            onDelete={n.saved ? () => onDrop(n.key) : undefined}
          />
        ) : (
          <>
            <button
              type="button"
              className="dv-note"
              onClick={() => {
                setPicked(savedRange(n.saved) ?? (n.line != null ? { side: n.side, anchor: n.line, from: n.line, to: n.line } : null));
                onEdit(n.key);
              }}
              title={t('Изменить замечание')}
              data-testid="diff-comment"
            >
              {n.saved.text}
            </button>
            {n.saved.suggestion != null && <SuggestionDiff code={n.saved.code ?? ''} suggestion={n.saved.suggestion} />}
          </>
        )}
      </>
    );
  };

  const lineNo = (lines: DiffLine[], i: number, n: Info) => (
    <td
      className="dv-no"
      title={isTouch() ? undefined : t('⌘-клик: открыть в {editor}', { editor })}
      onClick={(e) => {
        if (!(e.metaKey || e.ctrlKey)) return;
        e.stopPropagation();
        openAt(lines, i);
      }}
      data-testid="diff-line-no"
    >
      {n.line ?? ''}
    </td>
  );

  const codeOf = (lines: DiffLine[], i: number) => renderCode(lines[i].text, syntax.get(lines)?.[i], wordsOf(lines).get(i));

  const lineTitle = t('Клик: замечание к строке. Shift-клик по другой строке: к диапазону');

  const row = (lines: DiffLine[], i: number) => {
    const l = lines[i];
    const n = info(l, unifiedSide(l));
    return (
      <Fragment key={i}>
        <tr
          data-rk={rk(l)}
          className={`dv-line dv-${l.type}${n.saved ? ' has-note' : ''}${n.isEditing || inRange(l) ? ' is-editing' : ''}`}
          onMouseDown={(e) => e.shiftKey && e.preventDefault()}
          onClick={(e) => !(e.metaKey || e.ctrlKey) && click(e, l, n.side, n.key)}
          title={lineTitle}
        >
          {lineNo(lines, i, n)}
          <td className="dv-sign">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ''}</td>
          <td className="dv-code">{codeOf(lines, i)}</td>
        </tr>
        {(n.saved || n.isEditing || bots(n.key).length > 0) && (
          <tr className="dv-note-row">
            <td colSpan={2} />
            <td>
              {(n.saved || n.isEditing) && noteBody(l, n)}
              {botList(n.key)}
            </td>
          </tr>
        )}
        {lineThreads(l) && (
          <tr className="dv-note-row dv-thread-row">
            <td colSpan={2} />
            <td>{lineThreads(l)}</td>
          </tr>
        )}
      </Fragment>
    );
  };

  const inRangeOn = (l: DiffLine, side: 'old' | 'new') => inRange(l) && current?.side === side;
  const splitSide = (l: DiffLine, side: 'old' | 'new') => (l.type === 'ctx' ? ctxSide(l) : side);

  const half = (lines: DiffLine[], idx: number | null, side: 'old' | 'new', mid: boolean) => {
    if (idx == null) return [<div key={`${side}n`} className={`dv-sn dv-void${mid ? ' dv-mid' : ''}`} />, <div key={`${side}c`} className="dv-sc dv-void" />];
    const l = lines[idx];
    const n = info(l, splitSide(l, side));
    const cls = `dv-cell dv-${l.type}${n.saved ? ' has-note' : ''}${n.isEditing || inRangeOn(l, n.side) ? ' is-editing' : ''}`;
    return [
      <div key={`${side}n`} className={`${cls} dv-sn${mid ? ' dv-mid' : ''}`} onClick={(e) => !(e.metaKey || e.ctrlKey) && click(e, l, n.side, n.key)} title={lineTitle}>
        <span
          onClick={(e) => {
            if (!(e.metaKey || e.ctrlKey)) return;
            e.stopPropagation();
            openAt(lines, idx);
          }}
          title={isTouch() ? undefined : t('⌘-клик: открыть в {editor}', { editor })}
          data-testid="diff-line-no"
        >
          {numOf(l, side) ?? ''}
        </span>
      </div>,
      <div
        key={`${side}c`}
        data-rk={side === sideOf(l) ? rk(l) : undefined}
        className={`${cls} dv-sc dv-code`}
        onMouseDown={(e) => e.shiftKey && e.preventDefault()}
        onClick={(e) => !(e.metaKey || e.ctrlKey) && click(e, l, n.side, n.key)}
        title={lineTitle}
      >
        {codeOf(lines, idx)}
      </div>,
    ];
  };

  const splitNote = (lines: DiffLine[], idx: number | null, side: 'old' | 'new') => {
    const n = idx == null || splitSide(lines[idx], side) !== side ? null : info(lines[idx], side);
    if (!n || idx == null || !(n.saved || n.isEditing || bots(n.key).length > 0)) return <div key={`${side}note`} className="dv-sp-note dv-void" style={{ gridColumn: side === 'old' ? '1 / 3' : '3 / 5' }} />;
    return (
      <div key={`${side}note`} className="dv-sp-note" style={{ gridColumn: side === 'old' ? '1 / 3' : '3 / 5' }}>
        {(n.saved || n.isEditing) && noteBody(lines[idx], n)}
        {botList(n.key)}
      </div>
    );
  };

  const splitHunk = (lines: DiffLine[]) =>
    splitRows(lines).map((r, k) => {
      const hasNote = [r.left != null && info(lines[r.left], splitSide(lines[r.left], 'old')), r.right != null && info(lines[r.right], splitSide(lines[r.right], 'new'))].some((n) => n && (n.saved || n.isEditing || bots(n.key).length > 0));
      const list = r.right != null ? lineThreads(lines[r.right]) : null;
      return (
        <Fragment key={k}>
          {half(lines, r.left, 'old', false)}
          {half(lines, r.right, 'new', true)}
          {hasNote && splitNote(lines, r.left, 'old')}
          {hasNote && splitNote(lines, r.right, 'new')}
          {list && <div className="dv-sp-thread">{list}</div>}
        </Fragment>
      );
    });

  return (
    <section className={viewed ? 'dv-file is-viewed' : 'dv-file'} ref={sectionRef} data-testid={`diff-file-${f.path}`}>
      <header className="dv-file-head">
        <button type="button" className="dv-fold" aria-expanded={open} onClick={onToggle} title={open ? t('Свернуть файл') : t('Развернуть файл')}>
          {open ? '▾' : '▸'}
        </button>
        <code className="dv-path">{f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path}</code>
        {hasPreview(f) && <PreviewToggle mode={mode} onChange={setMode} />}
        {noise && <span className="tpill muted dv-pill dv-noise-pill">{t('шум')}</span>}
        <span className={`tpill dv-pill ${f.status === 'added' ? 'ok' : f.status === 'deleted' ? 'bad' : 'muted'}`}>{f.untracked ? t('новый, не в git') : STATUS_LABEL[f.status]}</span>
        <span className="dv-file-n">
          <span className="dv-plus">+{f.additions}</span> <span className="dv-minus">−{f.deletions}</span>
        </span>
        {!isTouch() && f.status !== 'deleted' && (
          <button type="button" className="dv-open" onClick={() => onOpenFile(f.path, null)} title={t('Открыть файл в {editor}', { editor })} aria-label={t('Открыть файл в {editor}', { editor })} data-testid="diff-file-open">
            <Icon name="code" />
          </button>
        )}
        <button type="button" className="linkbtn" onClick={() => onEdit(editing === fileKey ? null : fileKey)} data-testid="diff-file-comment">
          {fileNote ? t('изменить замечание') : t('замечание к файлу')}
        </button>
        <label className="dv-viewed" title={t('Отметить файл просмотренным (V)')}>
          <input type="checkbox" checked={viewed} onChange={onViewed} data-testid="diff-file-viewed" />
          <span>{t('просмотрено')}</span>
        </label>
      </header>
      {(fileNote || editing === fileKey || bots(fileKey).length > 0) && (
        <div className="dv-file-note">
          {editing === fileKey ? (
            <CommentBox
              initial={seeded(fileKey, fileNote?.text)}
              onSave={(text) => onSave({ path: f.path, line: null, side: 'new', text })}
              onCancel={() => onEdit(null)}
              onDelete={fileNote ? () => onDrop(fileKey) : undefined}
            />
          ) : (
            fileNote && (
              <button type="button" className="dv-note" onClick={() => onEdit(fileKey)}>
                {fileNote.text}
              </button>
            )
          )}
          {botList(fileKey)}
        </div>
      )}
      {placed.file.length > 0 && actions && <div className="dv-file-note">{threadList(placed.file)}</div>}
      {open &&
        (preview ?? (f.binary ? (
          <div className="empty">{t('Бинарный файл')}</div>
        ) : f.hunks.length === 0 ? (
          <div className="empty">{f.truncated ? t('Файл слишком большой, строки не показаны') : t('Без изменений в тексте')}</div>
        ) : split && f.status !== 'added' && f.status !== 'deleted' && !f.untracked ? (
          <div className="dv-split" data-testid="diff-split">
            {f.hunks.map((h, hi) => {
              const t = hunkTitle(h);
              return (
                <Fragment key={hi}>
                  <div className="dv-sp-hunk" title={h.header}>
                    {gapBar(hi)}
                    <span className="dv-hunk-range">{t.range}</span>
                    {t.ctx && <code className="dv-hunk-ctx">{t.ctx}</code>}
                    {askButton(hi)}
                  </div>
                  {hunkExtra(h, hi) && <div className="dv-sp-thread">{hunkExtra(h, hi)}</div>}
                  {splitHunk(h.lines)}
                </Fragment>
              );
            })}
            {gapAt.has(f.hunks.length) && <div className="dv-sp-hunk">{gapBar(f.hunks.length)}</div>}
            {f.truncated && <div className="dv-sp-hunk">{t('файл длинный, дальше не показано')}</div>}
          </div>
        ) : (
          <table className="dv-table">
            <tbody>
              {f.hunks.map((h, hi) => {
                const t = hunkTitle(h);
                return (
                  <Fragment key={hi}>
                    <tr className="dv-hunk" title={h.header}>
                      <td colSpan={3}>
                        {gapBar(hi)}
                        <span className="dv-hunk-range">{t.range}</span>
                        {t.ctx && <code className="dv-hunk-ctx">{t.ctx}</code>}
                        {askButton(hi)}
                      </td>
                    </tr>
                    {hunkExtra(h, hi) && (
                      <tr className="dv-thread-row dv-hunk-thread">
                        <td colSpan={3}>{hunkExtra(h, hi)}</td>
                      </tr>
                    )}
                    {h.lines.map((_, i) => row(h.lines, i))}
                  </Fragment>
                );
              })}
              {gapAt.has(f.hunks.length) && (
                <tr className="dv-hunk">
                  <td colSpan={3}>{gapBar(f.hunks.length)}</td>
                </tr>
              )}
              {f.truncated && (
                <tr className="dv-hunk">
                  <td colSpan={3}>{t('файл длинный, дальше не показано')}</td>
                </tr>
              )}
            </tbody>
          </table>
        )))}
    </section>
  );
}
