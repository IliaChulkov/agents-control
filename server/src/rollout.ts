import { open, type FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import * as zlib from 'node:zlib';
import { t } from '../../shared/i18n.js';

const UUID = /([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\.jsonl(?:\.zst)?$/i;
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_LINE_BYTES = 40 * 1024 * 1024;

export function codexThreadId(path: string): string | null {
  const file = basename(path);
  return file.startsWith('rollout-') ? UUID.exec(file)?.[1] ?? null : null;
}

export function plainRollout(path: string): string {
  return path.endsWith('.zst') && codexThreadId(path) ? path.slice(0, -4) : path;
}

export async function openTranscript(path: string) {
  const plain = plainRollout(path);
  try {
    return { handle: await open(plain, 'r'), compressed: false };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || !codexThreadId(plain)) throw err;
    return { handle: await open(plain + '.zst', 'r'), compressed: true };
  }
}

const invalidArchive = () => new Error(t('Архив сессии Codex поврежден или неполон'));
const tooLarge = () => new Error(t('Превышен лимит чтения истории Codex'));

async function frameEnd(handle: FileHandle, start: number, size: number) {
  const header = Buffer.alloc(5);
  if ((await handle.read(header, 0, 5, start)).bytesRead !== 5 || header.readUInt32LE() !== 0xfd2fb528) throw invalidArchive();
  const flags = header[4];
  const single = !!(flags & 32);
  const dictionaryBytes = [0, 1, 2, 4][flags & 3];
  const contentSizeBytes = [single ? 1 : 0, 2, 4, 8][flags >>> 6];
  let pos = start + 5 + (single ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  for (;;) {
    if ((await handle.read(header, 0, 3, pos)).bytesRead !== 3) throw invalidArchive();
    const block = header.readUIntLE(0, 3);
    const kind = (block >>> 1) & 3;
    if (kind === 3) throw invalidArchive();
    pos += 3 + (kind === 1 ? 1 : block >>> 3);
    if (block & 1) {
      if (flags & 4) pos += 4;
      if (pos > size) throw invalidArchive();
      return pos;
    }
  }
}

async function* archiveChunks(handle: FileHandle) {
  if (!zlib.createZstdDecompress) throw new Error(t('Для чтения .jsonl.zst нужен Node.js с поддержкой Zstandard'));
  const { size } = await handle.stat();
  if (!size) throw invalidArchive();
  let total = 0;
  for (let start = 0; start < size;) {
    const end = await frameEnd(handle, start, size);
    const file = handle.createReadStream({ start, end: end - 1, autoClose: false });
    const decoder = zlib.createZstdDecompress({ chunkSize: 256 * 1024, params: { [zlib.constants.ZSTD_d_windowLogMax]: 28 } });
    const input = file.compose(decoder);
    try {
      for await (const chunk of input) {
        total += chunk.length;
        if (total > MAX_ARCHIVE_BYTES) throw tooLarge();
        yield chunk as Buffer;
      }
      if (decoder.bytesWritten !== end - start) throw invalidArchive();
    } finally {
      input.destroy();
    }
    start = end;
  }
}

export async function* rolloutLines(handle: FileHandle, compressed: boolean) {
  const input = compressed ? archiveChunks(handle) : handle.createReadStream();
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      length += end - start;
      if (length > MAX_LINE_BYTES) throw tooLarge();
      const part = chunk.subarray(start, end);
      if (newline < 0) {
        parts.push(part);
        break;
      }
      yield (parts.length ? Buffer.concat([...parts, part], length) : part).toString('utf8');
      parts.length = 0;
      length = 0;
      start = end + 1;
    }
  }
  if (length) yield Buffer.concat(parts, length).toString('utf8');
}
