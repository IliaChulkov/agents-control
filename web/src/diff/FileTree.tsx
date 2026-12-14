import { Fragment, useMemo, useState } from 'react';
import type { DiffFile, ReviewComment } from '../../../shared/types.ts';
import { Icon } from '../components/Icon.tsx';
import { filterTree, type TreeDir } from './tree.ts';
import { plural } from '../format.ts';
import { t } from '../i18n.ts';

interface Props {
  tree: TreeDir<DiffFile>;
  comments: ReviewComment[];
  query: string;
  viewed: ReadonlySet<string>;
  noise: ReadonlySet<string>;
  onPick: (path: string) => void;
}

export function FileTree({ tree: full, comments, query, viewed, noise, onPick }: Props) {
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const needle = query.trim().toLowerCase();
  const tree = useMemo(() => (needle ? (filterTree(full, (f) => f.path.toLowerCase().includes(needle)) ?? { ...full, dirs: [], files: [] }) : full), [full, needle]);
  const notesIn = (path: string, dir: boolean) => comments.filter((c) => (dir ? c.path.startsWith(`${path}/`) : c.path === path)).length;

  const fileLink = (f: DiffFile, depth: number) => {
    const notes = notesIn(f.path, false);
    const seen = viewed.has(f.path);
    return (
      <button key={f.path} type="button" className={seen ? 'dv-file-link is-viewed' : 'dv-file-link'} style={{ paddingLeft: 6 + depth * 14 }} onClick={() => onPick(f.path)} title={f.path}>
        <span className={`dv-st dv-st-${f.status}`}>{f.status === 'added' ? 'A' : f.status === 'deleted' ? 'D' : f.status === 'renamed' ? 'R' : 'M'}</span>
        <span className="dv-file-name">{f.path.split('/').pop()}</span>
        {seen && (
          <span className="dv-tick" title={t('Просмотрено')} aria-label={t('Просмотрено')}>
            ✓
          </span>
        )}
        {noise.has(f.path) && <span className="dv-noise">{t('шум')}</span>}
        {notes > 0 && <span className="badge badge-attn">{notes}</span>}
        <span className="dv-file-n">
          <span className="dv-plus">+{f.additions}</span> <span className="dv-minus">−{f.deletions}</span>
        </span>
      </button>
    );
  };

  const renderDir = (d: TreeDir<DiffFile>, depth: number): React.ReactNode => {
    const inner = (
      <>
        {d.dirs.map((c) => renderDir(c, d.path ? depth + 1 : depth))}
        {d.files.map((f) => fileLink(f, d.path ? depth + 1 : depth))}
      </>
    );
    if (!d.path) return inner;
    const closed = needle ? false : (shut[d.path] ?? false);
    const notes = closed ? notesIn(d.path, true) : 0;
    return (
      <Fragment key={`dir:${d.path}`}>
        <button
          type="button"
          className="dv-dir"
          style={{ paddingLeft: 6 + depth * 14 }}
          aria-expanded={!closed}
          onClick={() => setShut((s) => ({ ...s, [d.path]: !closed }))}
          title={`${d.path}: ${d.count} ${plural(d.count, 'файл', 'файла', 'файлов')}`}
          data-testid={`diff-dir-${d.path}`}
        >
          <span className={closed ? 'dv-dir-chev' : 'dv-dir-chev is-open'}>
            <Icon name="chevron" />
          </span>
          <span className="dv-dir-name">{d.name}</span>
          {notes > 0 && <span className="badge badge-attn">{notes}</span>}
          {closed && (
            <span className="dv-file-n">
              <span className="dv-plus">+{d.additions}</span> <span className="dv-minus">−{d.deletions}</span>
            </span>
          )}
        </button>
        {!closed && inner}
      </Fragment>
    );
  };

  if (needle && tree.dirs.length === 0 && tree.files.length === 0) return <div className="sub dv-tree-empty">{t('Ничего не найдено')}</div>;
  return <>{renderDir(tree, 0)}</>;
}
