export interface TreeDir<F> {
  name: string;
  path: string;
  dirs: TreeDir<F>[];
  files: F[];
  additions: number;
  deletions: number;
  count: number;
}

interface TreeFile {
  path: string;
  additions: number;
  deletions: number;
}

const byName = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function buildTree<F extends TreeFile>(files: readonly F[]): TreeDir<F> {
  const root: TreeDir<F> = { name: '', path: '', dirs: [], files: [], additions: 0, deletions: 0, count: 0 };
  const index = new Map<string, TreeDir<F>>([['', root]]);
  for (const f of files) {
    const parts = f.path.split('/');
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/');
      let next = index.get(path);
      if (!next) {
        next = { name: parts[i], path, dirs: [], files: [], additions: 0, deletions: 0, count: 0 };
        index.set(path, next);
        dir.dirs.push(next);
      }
      dir.additions += f.additions;
      dir.deletions += f.deletions;
      dir.count++;
      dir = next;
    }
    dir.additions += f.additions;
    dir.deletions += f.deletions;
    dir.count++;
    dir.files.push(f);
  }
  const finish = (d: TreeDir<F>): TreeDir<F> => {
    let cur = d;
    while (cur !== root && cur.files.length === 0 && cur.dirs.length === 1) {
      const only = cur.dirs[0];
      cur = { ...only, name: `${cur.name}/${only.name}` };
    }
    cur.dirs = cur.dirs.map(finish).sort((a, b) => byName(a.name, b.name));
    cur.files = [...cur.files].sort((a, b) => byName(baseName(a.path), baseName(b.path)));
    return cur;
  };
  return finish(root);
}

export function filterTree<F extends TreeFile>(dir: TreeDir<F>, keep: (f: F) => boolean): TreeDir<F> | null {
  const files = dir.files.filter(keep);
  const dirs = dir.dirs.map((d) => filterTree(d, keep)).filter((d): d is TreeDir<F> => d !== null);
  if (!files.length && !dirs.length) return null;
  return {
    ...dir,
    files,
    dirs,
    additions: files.reduce((n, f) => n + f.additions, 0) + dirs.reduce((n, d) => n + d.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0) + dirs.reduce((n, d) => n + d.deletions, 0),
    count: files.length + dirs.reduce((n, d) => n + d.count, 0),
  };
}

export function treeOrder<F>(dir: TreeDir<F>): F[] {
  return [...dir.dirs.flatMap((d) => treeOrder(d)), ...dir.files];
}
