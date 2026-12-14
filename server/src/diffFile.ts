import { open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, sep } from 'node:path';
import type { DiffTarget } from './diff.js';
import { badRequest, HttpError, notFound } from './errors.js';
import type { BlobReader, GitRunner } from './git.js';

export const FILE_MAX_BYTES = 10 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.md': 'text/plain; charset=utf-8',
  '.markdown': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export interface FileQuery {
  path?: string | null;
  oldPath?: string | null;
  rev?: string | null;
  scope?: string | null;
  from?: string | null;
  to?: string | null;
  since?: string | null;
}

export interface FileBlob {
  data: Buffer;
  mime: string;
}

function cleanPath(raw: string | null | undefined, name: string): string {
  const path = raw ?? '';
  if (!path.trim()) throw badRequest(`${name} is required`);
  if (path.length > 1000 || path.includes('\0') || path.includes('\\') || isAbsolute(path) || path.startsWith('/') || /^[a-zA-Z]:/.test(path)) throw badRequest(`${name} must be a relative path inside the repository`);
  if (path.split('/').some((part) => part === '..' || part === '.' || part === '')) throw badRequest(`${name} must be a relative path inside the repository`);
  return path;
}

const tooBig = () => new HttpError(413, `file is larger than ${FILE_MAX_BYTES / 1024 / 1024} MB`);

async function readNew(top: string, path: string): Promise<Buffer> {
  const root = await realpath(top).catch(() => null);
  const file = root ? await realpath(join(top, path)).catch(() => null) : null;
  if (!root || !file) throw notFound('file not found');
  if (file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep)) throw badRequest('path is outside the repository');
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) throw notFound('file not found');
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw notFound('file not found');
    if (st.size > FILE_MAX_BYTES) throw tooBig();
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function readRev(run: GitRunner, blob: BlobReader, top: string, against: string, path: string): Promise<Buffer> {
  const spec = `${against}:${path}`;
  const size = await run(['cat-file', '-s', spec], top);
  if (size.code !== 0) throw notFound('file not found');
  if (Number(size.stdout.trim()) > FILE_MAX_BYTES) throw tooBig();
  const type = await run(['cat-file', '-t', spec], top);
  if (type.code !== 0 || type.stdout.trim() !== 'blob') throw notFound('file not found');
  const r = await blob(['cat-file', 'blob', spec], top, FILE_MAX_BYTES + 1);
  if (r.code !== 0) throw notFound('file not found');
  return r.data;
}

export function fileMime(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

export async function cardFile(run: GitRunner, blob: BlobReader, target: Pick<DiffTarget, 'cwd' | 'against' | 'newRev'>, q: FileQuery): Promise<FileBlob> {
  const rev = q.rev ?? 'new';
  if (rev !== 'old' && rev !== 'new') throw badRequest('rev must be old or new');
  const path = cleanPath(q.path, 'path');
  const oldPath = q.oldPath ? cleanPath(q.oldPath, 'oldPath') : null;
  const data = rev === 'old' ? await readRev(run, blob, target.cwd, target.against, oldPath ?? path) : target.newRev ? await readRev(run, blob, target.cwd, target.newRev, path) : await readNew(target.cwd, path);
  return { data, mime: fileMime(rev === 'old' ? (oldPath ?? path) : path) };
}
