import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { UploadResult } from '../../shared/types.js';
import { badRequest, notFound } from './errors.js';
import { t } from '../../shared/i18n.js';

export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const UPLOAD_TTL_MS = 30 * 24 * 3600 * 1000;
export const IMAGES_MAX = 8;
const ID_RE = /^[a-z0-9]{6,12}-[a-f0-9]{12}\.(png|jpg|gif|webp)$/;

const TYPES: { ext: string; mime: string; match: (b: Buffer) => boolean }[] = [
  { ext: 'png', mime: 'image/png', match: (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a },
  { ext: 'jpg', mime: 'image/jpeg', match: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', mime: 'image/gif', match: (b) => b.length > 6 && b.subarray(0, 4).toString('latin1') === 'GIF8' },
  { ext: 'webp', mime: 'image/webp', match: (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];

export function sniffImage(data: Buffer): { ext: string; mime: string } | null {
  const t = TYPES.find((x) => x.match(data));
  return t ? { ext: t.ext, mime: t.mime } : null;
}

export class Uploads {
  constructor(readonly dir: string, private readonly retained?: () => Set<string>) {}

  async save(data: Buffer, now = Date.now()): Promise<UploadResult> {
    if (!data.length) throw badRequest('image is empty');
    if (data.length > UPLOAD_MAX_BYTES) throw badRequest(`image is larger than ${UPLOAD_MAX_BYTES / 1024 / 1024} MB`);
    const type = TYPES.find((t) => t.match(data));
    if (!type) throw badRequest('only png, jpeg, gif and webp images are supported');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const id = `${now.toString(36)}-${randomBytes(6).toString('hex')}.${type.ext}`;
    await writeFile(join(this.dir, id), data, { mode: 0o600 });
    return { id, size: data.length, mime: type.mime };
  }

  path(id: string): string {
    if (!ID_RE.test(id)) throw badRequest(`bad image id: ${id}`);
    const file = join(this.dir, id);
    try {
      if (!statSync(file).isFile()) throw new Error('not a file');
    } catch {
      throw notFound(`image not found: ${id}`);
    }
    return file;
  }

  resolve(value: unknown): { id: string; path: string }[] {
    if (value == null) return [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw badRequest('images must be an array of ids');
    if (value.length > IMAGES_MAX) throw badRequest(`no more than ${IMAGES_MAX} images`);
    return [...new Set(value as string[])].map((id) => ({ id, path: this.path(id) }));
  }

  async read(id: string): Promise<{ data: Buffer; mime: string }> {
    const data = await readFile(this.path(id));
    const type = TYPES.find((t) => t.match(data));
    return { data, mime: type?.mime ?? 'application/octet-stream' };
  }

  prune(now = Date.now(), ttlMs = UPLOAD_TTL_MS): number {
    let removed = 0;
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    const retained = this.retained?.();
    for (const name of names) {
      if (retained?.has(name) || !ID_RE.test(name)) continue;
      const file = join(this.dir, name);
      try {
        if (now - statSync(file).mtimeMs > ttlMs) {
          unlinkSync(file);
          removed++;
        }
      } catch {
        continue;
      }
    }
    return removed;
  }
}

export function withImages(text: string, paths: string[]): string {
  if (!paths.length) return text;
  const list = paths.join(' ');
  const tail = paths.length === 1 ? t('(скриншот, открой и посмотри: {paths})', { paths: list }) : t('(скриншоты, открой и посмотри: {paths})', { paths: list });
  return [text, tail].filter(Boolean).join(' ');
}
