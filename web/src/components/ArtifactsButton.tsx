import { t } from '../i18n.ts';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { CardArtifact } from '../../../shared/types.ts';
import { ApiError, api } from '../api.ts';
import { ago, clock, plural, shortPath } from '../format.ts';
import { useArmed, useNow } from '../hooks.ts';
import { usePopover } from '../popover.ts';
import { showToast } from '../toast.ts';
import { isTouch } from '../viewport.ts';
import { ContentLink } from './ContentLink.tsx';
import { Icon } from './Icon.tsx';

export function artifactPage(cardId: string, a: CardArtifact): string {
  return `/cards/${encodeURIComponent(cardId)}/artifacts/${encodeURIComponent(a.id)}`;
}

function failed(e: unknown, what: string): void {
  showToast(e instanceof ApiError ? e.message : what);
}

function where(a: CardArtifact): string {
  if (!a.path) return a.url ?? '';
  return shortPath(a.path.slice(0, a.path.lastIndexOf('/')) || '/');
}

/**
 * The artifact as a link that opens it the right way: markdown on a board page, a page or pdf in a new tab,
 * slides and documents in their Mac app (on a phone they download), a link at its URL.
 */
function ArtifactLink({ cardId, a, className, children, onDone }: { cardId: string; a: CardArtifact; className: string; children: ReactNode; onDone?: () => void }) {
  const title = a.missing ? t('Файла уже нет: {path}', { path: a.path ?? '' }) : (a.path ?? a.url ?? '');
  const testid = `artifact-open-${a.id}`;
  if (a.missing)
    return (
      <span className={`${className} is-missing`} title={title} data-testid={testid}>
        {children}
      </span>
    );
  if (a.kind === 'markdown')
    return (
      <Link to={artifactPage(cardId, a)} className={className} title={title} onClick={onDone} data-testid={testid}>
        {children}
      </Link>
    );
  if (a.kind === 'desktop' && !isTouch())
    return (
      <button
        type="button"
        className={className}
        title={`${title}\n${t('Открыть в приложении на маке')}`}
        onClick={() => {
          onDone?.();
          api.openArtifact(a.id).catch((e) => failed(e, t('Не удалось открыть')));
        }}
        data-testid={testid}
      >
        {children}
      </button>
    );
  const href = a.kind === 'link' ? (a.url ?? '#') : a.kind === 'desktop' ? `${a.file}?download=1` : (a.file ?? '#');
  return (
    <ContentLink href={href} className={className} title={title} onClick={onDone} data-testid={testid}>
      {children}
    </ContentLink>
  );
}

function ArtifactRow({ cardId, a, now, close }: { cardId: string; a: CardArtifact; now: number; close: () => void }) {
  const [armed, arm, disarm] = useArmed(4000);
  const remove = () => {
    if (!armed) return arm();
    disarm();
    api.deleteArtifact(a.id).catch((e) => failed(e, t('Не удалось убрать')));
  };
  return (
    <div className="art-row" role="none" data-testid={`artifact-${a.id}`}>
      <ArtifactLink cardId={cardId} a={a} className="tm-item art-main" onDone={close}>
        <span className="art-ext">{a.ext || 'url'}</span>
        <span className="tm-text">
          <span className="tm-name art-name">{a.name}</span>
          <span className="tm-hint art-where" title={clock(a.updatedAt)}>
            {a.missing ? `${t('файла уже нет')} · ` : ''}
            {where(a)} · {ago(a.updatedAt, now)}
          </span>
        </span>
      </ArtifactLink>
      {a.path && a.url && (
        <a href={a.url} target="_blank" rel="noopener noreferrer" className="linkbtn art-act" title={t('Опубликовано: {url}', { url: a.url })} onClick={close}>
          claude.ai
        </a>
      )}
      {a.path && !a.missing && !isTouch() && (
        <button
          type="button"
          className="linkbtn art-act"
          title={t('Показать в Finder')}
          aria-label={t('Показать в Finder')}
          onClick={() => api.openArtifact(a.id, true).catch((e) => failed(e, t('Не удалось открыть Finder')))}
          data-testid={`artifact-reveal-${a.id}`}
        >
          <Icon name="folder" />
        </button>
      )}
      <button
        type="button"
        className={armed ? 'linkbtn art-act sent-err' : 'linkbtn art-act'}
        title={t('Убрать из списка, файл останется')}
        aria-label={t('Убрать из списка')}
        onClick={remove}
        data-testid={`artifact-remove-${a.id}`}
      >
        {armed ? t('убрать?') : <Icon name="close" />}
      </button>
    </div>
  );
}

/** One artifact is a link right in the card header, several open a list. */
export function ArtifactsButton({ cardId, artifacts }: { cardId: string; artifacts: CardArtifact[] }) {
  const { open, setOpen, pos, btnRef, popRef } = usePopover(420, 360);
  const now = useNow(30_000);
  if (artifacts.length === 0) return null;
  if (artifacts.length === 1) {
    const a = artifacts[0];
    return (
      <ArtifactLink cardId={cardId} a={a} className="art-chip">
        <Icon name="doc" />
        <span className="art-chip-name">{a.name}</span>
      </ArtifactLink>
    );
  }
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={open ? 'art-chip is-on' : 'art-chip'}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('Файлы и страницы, которые сделали агенты карточки')}
        onClick={() => setOpen((v) => !v)}
        data-testid="card-artifacts-button"
      >
        <Icon name="doc" />
        {artifacts.length} {plural(artifacts.length, 'артефакт', 'артефакта', 'артефактов')}
      </button>
      {open && (
        <div ref={popRef} className="af-pop tm art-pop" role="menu" aria-label={t('Артефакты')} style={pos} data-testid="card-artifacts">
          <div className="tm-title">{t('Артефакты, сверху новые')}</div>
          {artifacts.map((a) => (
            <ArtifactRow key={a.id} cardId={cardId} a={a} now={now} close={() => setOpen(false)} />
          ))}
        </div>
      )}
    </>
  );
}
