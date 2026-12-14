import { t } from '../i18n.ts';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../api.ts';
import { showToast } from '../toast.ts';
import { isTouch } from '../viewport.ts';
import { Icon } from './Icon.tsx';

type Target = 'finder' | 'code';

const META: Record<Target, { key: string; testid: string }> = {
  finder: { key: 'f', testid: 'card-open-finder-button' },
  code: { key: 'v', testid: 'card-open-code-button' },
};

/** Editor of the service: its short name, null when the service has none (the folder then opens in Finder), undefined while unknown. */
export type Editor = string | null | undefined;

let known: Editor;
let loading: Promise<Editor> | null = null;

function loadEditor(): Promise<Editor> {
  loading ??= api.health().then(
    (h) => (known = h.editor || null),
    () => {
      loading = null;
      return undefined;
    },
  );
  return loading;
}

export function useEditor(): Editor {
  const [name, setName] = useState<Editor>(known);
  useEffect(() => {
    let live = true;
    void loadEditor().then((n) => live && setName(n));
    return () => {
      live = false;
    };
  }, []);
  return name;
}

/** Name of the editor inside a sentence like "open in {editor}". Without an editor macOS opens the file with its default app. */
export function editorPhrase(editor: Editor): string {
  return editor ?? (editor === null ? t('программе по умолчанию') : t('редакторе'));
}

export function OpenDirButtons({ cardId, onError, hide }: { cardId: string; onError?: (message: string | null) => void; hide?: Partial<Record<Target, boolean>> }) {
  const [busy, setBusy] = useState<Target | null>(null);
  const editor = useEditor();

  const open = async (target: Target) => {
    if (busy) return;
    setBusy(target);
    onError?.(null);
    try {
      const r = await api.openDir(cardId, target);
      if (!r.opened) {
        const message = r.error ? t('Не открылась: {error}', { error: r.error }) : t('Папка не открылась');
        if (onError) onError(message);
        else showToast(message);
      }
    } catch (e) {
      const message = e instanceof ApiError ? e.message : t('Не получилось открыть');
      if (onError) onError(message);
      else showToast(message);
    } finally {
      setBusy(null);
    }
  };

  if (isTouch()) return null;

  return (
    <>
      {(Object.keys(META) as Target[]).map((target) => {
        const noEditor = target === 'code' && editor === null;
        const label = target === 'finder' ? 'Finder' : noEditor ? t('Папка') : (editor ?? t('Редактор'));
        const key = META[target].key.toUpperCase();
        const title = noEditor
          ? t('Редактор не найден: папка задачи откроется в Finder. Назови свой редактор в editor файла config.json ({key})', { key })
          : t('Открыть папку задачи в {app}: worktree сессии или ветки задачи, если он есть, иначе репозиторий ({key})', { app: label, key });
        return (
          <button key={target} type="button" className="btn btn-sm" hidden={hide?.[target]} disabled={busy !== null} title={title} aria-keyshortcuts={META[target].key} onClick={() => void open(target)} data-testid={META[target].testid}>
            <Icon name={target === 'code' ? 'code' : 'folder'} />
            {label}
          </button>
        );
      })}
    </>
  );
}
