import { t } from '../i18n.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from 'react';
import { Icon } from './Icon.tsx';
import { ApiError, api } from '../api.ts';

const MAX_IMAGES = 8;
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export interface Attached {
  key: string;
  id: string | null;
  url: string;
  error: string | null;
}

let seq = 0;

function imageFiles(list: DataTransferItemList | FileList | null | undefined): File[] {
  if (!list) return [];
  const out: File[] = [];
  for (const entry of Array.from(list as ArrayLike<DataTransferItem | File>)) {
    const file = entry instanceof File ? entry : entry.kind === 'file' ? entry.getAsFile() : null;
    if (file && TYPES.includes(file.type)) out.push(file);
  }
  return out;
}

export function useImageAttach() {
  const [items, setItems] = useState<Attached[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const urls = useRef(new Set<string>());

  useEffect(() => {
    const set = urls.current;
    return () => {
      for (const u of set) URL.revokeObjectURL(u);
      set.clear();
    };
  }, []);

  const add = useCallback((files: File[]) => {
    if (!files.length) return;
    setHint(null);
    setItems((prev) => {
      const room = MAX_IMAGES - prev.length;
      if (room <= 0) {
        setHint(t('Не больше {n} картинок', { n: MAX_IMAGES }));
        return prev;
      }
      const next: Attached[] = [];
      for (const file of files.slice(0, room)) {
        const key = `img${++seq}`;
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        const tooBig = file.size > MAX_BYTES;
        next.push({ key, id: null, url, error: tooBig ? t('больше 10 МБ') : null });
        if (tooBig) continue;
        api
          .upload(file)
          .then((r) => setItems((list) => list.map((it) => (it.key === key ? { ...it, id: r.id } : it))))
          .catch((e) => setItems((list) => list.map((it) => (it.key === key ? { ...it, error: e instanceof ApiError ? e.message : t('не загрузилось') } : it))));
      }
      if (files.length > room) setHint(t('Не больше {n} картинок, лишние пропустил', { n: MAX_IMAGES }));
      return [...prev, ...next];
    });
  }, []);

  const remove = useCallback((key: string) => {
    setItems((list) => {
      const it = list.find((x) => x.key === key);
      if (it) {
        URL.revokeObjectURL(it.url);
        urls.current.delete(it.url);
      }
      return list.filter((x) => x.key !== key);
    });
  }, []);

  const clear = useCallback(() => {
    setItems((list) => {
      for (const it of list) {
        URL.revokeObjectURL(it.url);
        urls.current.delete(it.url);
      }
      return [];
    });
    setHint(null);
  }, []);

  const onPaste = useCallback(
    (e: ReactClipboardEvent) => {
      const files = imageFiles(e.clipboardData?.items);
      if (!files.length) return;
      e.preventDefault();
      add(files);
    },
    [add],
  );

  const dropProps = {
    onDragOver: (e: ReactDragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setDragging(false);
    },
    onDrop: (e: ReactDragEvent) => {
      setDragging(false);
      const files = imageFiles(e.dataTransfer.files);
      if (!files.length) return;
      e.preventDefault();
      add(files);
    },
  };

  const ids = items.filter((x) => x.id && !x.error).map((x) => x.id as string);
  const pending = items.some((x) => !x.id && !x.error);
  return { items, ids, pending, hint, dragging, add, remove, clear, onPaste, dropProps };
}

export function AttachStrip({ items, onRemove, testid }: { items: Attached[]; onRemove: (key: string) => void; testid: string }) {
  if (!items.length) return null;
  return (
    <div className="att-strip" data-testid={testid}>
      {items.map((it, i) => (
        <div key={it.key} className={it.error ? 'att is-err' : it.id ? 'att' : 'att is-busy'} title={it.error ?? (it.id ? t('Загружено') : t('Загружаю'))}>
          <a href={it.url} target="_blank" rel="noreferrer" tabIndex={-1}>
            <img src={it.url} alt={t('Картинка {n}', { n: i + 1 })} />
          </a>
          {it.error && <span className="att-err">{it.error}</span>}
          <button type="button" className="att-x" aria-label={t('Убрать картинку {n}', { n: i + 1 })} onClick={() => onRemove(it.key)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export function AttachButton({ onFiles, testid }: { onFiles: (files: File[]) => void; testid: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="icon-btn att-btn" onClick={() => ref.current?.click()} title={t('Прикрепить картинку')} aria-label={t('Прикрепить картинку')} data-testid={testid}>
        <span aria-hidden="true">+</span>
        <Icon name="image" />
      </button>
      <input
        ref={ref}
        type="file"
        accept={TYPES.join(',')}
        multiple
        hidden
        onChange={(e) => {
          onFiles(imageFiles(e.target.files));
          e.target.value = '';
        }}
      />
    </>
  );
}

export function SentImages({ ids }: { ids: string[] }) {
  if (!ids.length) return null;
  return (
    <span className="att-sent">
      {ids.map((id) => (
        <a key={id} href={`/api/uploads/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer">
          <img src={`/api/uploads/${encodeURIComponent(id)}`} alt="" loading="lazy" />
        </a>
      ))}
    </span>
  );
}
