import { useEffect, useState, type ReactNode } from 'react';
import { Md } from '../components/Md.tsx';
import type { DiffFile, DiffScope } from '../../../shared/types.ts';
import type { CommitRange } from './commits.ts';
import './preview.css';
import { locale, t } from '../i18n.ts';

export type PreviewMode = 'diff' | 'preview';

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const MARKDOWN = /\.(md|markdown)$/i;

export const isImagePath = (path: string) => IMAGE.test(path);
export const isMarkdownPath = (path: string) => MARKDOWN.test(path);

export function hasPreview(f: DiffFile): boolean {
  if (f.status === 'deleted') return false;
  return isMarkdownPath(f.path) || (isImagePath(f.path) && /\.svg$/i.test(f.path));
}

export function fileUrl(cardId: string, scope: DiffScope, rev: 'old' | 'new', f: DiffFile, range?: CommitRange | null, since?: number | null): string {
  const q = new URLSearchParams({ path: f.path, rev, scope });
  if (since) q.set('since', String(since));
  if (scope === 'commits' && range) {
    q.set('from', range.from);
    q.set('to', range.to);
  }
  if (f.oldPath) q.set('oldPath', f.oldPath);
  return `/api/cards/${encodeURIComponent(cardId)}/file?${q}`;
}

interface Loaded<T> {
  state: 'loading' | 'ok' | 'error';
  value: T | null;
  error: string;
}

function useFetched<T>(url: string | null, read: (res: Response) => Promise<T>): Loaded<T> {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading', value: null, error: '' });
  useEffect(() => {
    if (!url) return;
    let alive = true;
    setLoaded({ state: 'loading', value: null, error: '' });
    fetch(url)
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(res.status === 404 ? t('файла нет в этой версии') : body?.error || res.statusText || `HTTP ${res.status}`);
        }
        return read(res);
      })
      .then((value) => alive && setLoaded({ state: 'ok', value, error: '' }))
      .catch((err: Error) => alive && setLoaded({ state: 'error', value: null, error: err.message }));
    return () => {
      alive = false;
    };
  }, [url]);
  return loaded;
}

export function PreviewToggle({ mode, onChange }: { mode: PreviewMode; onChange: (mode: PreviewMode) => void }) {
  return (
    <span className="dv-mode" role="group" aria-label={t('Вид файла')}>
      {(['diff', 'preview'] as const).map((m) => (
        <button key={m} type="button" className={mode === m ? 'is-on' : ''} aria-pressed={mode === m} onClick={() => onChange(m)} data-testid={`diff-mode-${m}`}>
          {m === 'diff' ? t('дифф') : t('превью')}
        </button>
      ))}
    </span>
  );
}

function MarkdownPreview({ url }: { url: string }) {
  const text = useFetched(url, (res) => res.text());
  if (text.state === 'loading') return <div className="empty">{t('Загрузка…')}</div>;
  if (text.state === 'error') return <div className="empty">{t('Не удалось показать файл: {error}', { error: text.error })}</div>;
  if (!text.value?.trim()) return <div className="empty">{t('Файл пустой')}</div>;
  return <Md text={text.value} className="dv-md" />;
}

const kb = (bytes: number) => (bytes < 1024 ? t('{n} Б', { n: bytes }) : t('{n} КБ', { n: (bytes / 1024).toLocaleString(locale, { maximumFractionDigits: bytes < 10240 ? 1 : 0 }) }));

function ImageSide({ side, url }: { side: 'old' | 'new'; url: string }) {
  const label = side === 'old' ? t('было') : t('стало');
  const blob = useFetched(url, (res) => res.blob());
  const [src, setSrc] = useState<string | null>(null);
  const [dims, setDims] = useState<string | null>(null);
  useEffect(() => {
    setDims(null);
    if (!blob.value) {
      setSrc(null);
      return;
    }
    const href = URL.createObjectURL(blob.value);
    setSrc(href);
    return () => URL.revokeObjectURL(href);
  }, [blob.value]);
  return (
    <figure className={side === 'old' ? 'dv-img-side is-old' : 'dv-img-side is-new'} data-testid={`diff-image-${side}`}>
      <figcaption className="dv-img-label">{label}</figcaption>
      {blob.state === 'loading' && <div className="empty">{t('Загрузка…')}</div>}
      {blob.state === 'error' && <div className="empty">{blob.error}</div>}
      {src && (
        <>
          <div className="dv-img-box">
            <img src={src} alt={label} onLoad={(e) => setDims(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight} px`)} onError={() => setDims(t('не удалось открыть картинку'))} />
          </div>
          <div className="dv-img-meta">{[dims, blob.value ? kb(blob.value.size) : null].filter(Boolean).join(' · ')}</div>
        </>
      )}
    </figure>
  );
}

function ImageCompare({ cardId, scope, file, range, since }: { cardId: string; scope: DiffScope; file: DiffFile; range?: CommitRange | null; since?: number | null }) {
  const hasOld = file.status !== 'added' && !file.untracked;
  const hasNew = file.status !== 'deleted';
  return (
    <div className={hasOld && hasNew ? 'dv-img-compare' : 'dv-img-compare is-single'}>
      {hasOld && <ImageSide side="old" url={fileUrl(cardId, scope, 'old', file, range, since)} />}
      {hasNew && <ImageSide side="new" url={fileUrl(cardId, scope, 'new', file, range, since)} />}
    </div>
  );
}

export function filePreview(cardId: string, scope: DiffScope, file: DiffFile, mode: PreviewMode, range?: CommitRange | null, since?: number | null): ReactNode | null {
  if (isImagePath(file.path) && (file.binary || mode === 'preview')) return <ImageCompare cardId={cardId} scope={scope} file={file} range={range} since={since} />;
  if (mode === 'preview' && isMarkdownPath(file.path) && file.status !== 'deleted') return <MarkdownPreview url={fileUrl(cardId, scope, 'new', file, range, since)} />;
  return null;
}
