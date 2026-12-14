import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { CardArtifact } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { Icon } from '../components/Icon.tsx';
import { Md } from '../components/Md.tsx';
import { clock, shortPath } from '../format.ts';
import { t } from '../i18n.ts';
import { showToast } from '../toast.ts';
import { isTouch } from '../viewport.ts';

/** A markdown artifact rendered on the board: mermaid, code and pictures like in the chat. */
export function ArtifactView() {
  const { id = '', aid = '' } = useParams();
  const [art, setArt] = useState<CardArtifact | null>(null);
  const [title, setTitle] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setText(null);
    setError(null);
    api
      .card(id)
      .then(async (card) => {
        const a = card.artifacts.find((x) => x.id === aid) ?? null;
        if (!live) return;
        setTitle(card.title);
        setArt(a);
        if (!a?.file) throw new Error(a ? t('Это ссылка, а не файл') : t('Артефакт не найден'));
        const res = await fetch(a.file, { cache: 'no-store' });
        if (!res.ok) throw new Error(res.status === 404 ? t('Файла уже нет') : t('Ошибка {status}', { status: res.status }));
        const body = await res.text();
        if (live) setText(body);
      })
      .catch((e) => live && setError(e instanceof ApiError || e instanceof Error ? e.message : t('Не удалось загрузить')));
    return () => {
      live = false;
    };
  }, [id, aid]);

  useEffect(() => {
    if (art) document.title = `${art.name} · ${title}`;
  }, [art, title]);

  return (
    <div className="art-view" data-testid="artifact-view">
      <div className="art-view-head">
        <Link to={`/cards/${encodeURIComponent(id)}`} className="linkbtn">
          ← {title || t('карточка')}
        </Link>
        {art && (
          <>
            <h1 className="art-view-title">{art.name}</h1>
            <div className="art-view-meta">
              {art.path && <code title={art.path}>{shortPath(art.path)}</code>}
              <span>{clock(art.updatedAt)}</span>
              {art.file && (
                <a href={art.file} target="_blank" rel="noopener noreferrer" className="linkbtn">
                  {t('как текст')}
                </a>
              )}
              {art.url && (
                <a href={art.url} target="_blank" rel="noopener noreferrer" className="linkbtn">
                  claude.ai
                </a>
              )}
              {art.path && !isTouch() && (
                <button type="button" className="linkbtn" onClick={() => api.openArtifact(art.id, true).catch(() => showToast(t('Не удалось открыть Finder')))}>
                  <Icon name="folder" /> {t('в Finder')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
      {error && <p className="dh-warn">{error}</p>}
      {text != null && <Md text={text} className="art-view-body" />}
    </div>
  );
}
