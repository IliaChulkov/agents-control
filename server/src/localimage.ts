import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, resolve } from 'node:path';
import { badRequest, notFound } from './errors.js';
import { expandHome } from './launch.js';
import { sniffImage } from './uploads.js';

export const LOCAL_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/** An svg is text: an optional BOM, xml declaration, comments and doctype, then the <svg> element. */
function isSvg(data: Buffer): boolean {
  const head = data.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '');
  return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head);
}

/**
 * A picture by its path on this Mac. The name only has to look like a picture; what is served is decided by the file itself:
 * the link is resolved first, and the bytes must be a png, jpeg, gif, webp or svg. A link named shot.png that points at a key file is refused.
 */
export async function readLocalImage(raw: string | undefined, home = homedir()): Promise<{ data: Buffer; mime: string }> {
  const path = raw?.trim();
  if (!path) throw badRequest('path is required');
  const abs = expandHome(path, home);
  if (!isAbsolute(abs)) throw badRequest('path must be absolute or start with ~');
  if (!MIME[extname(resolve(abs)).toLowerCase()]) throw badRequest(`only ${Object.keys(MIME).join(', ')} images`);
  const file = await realpath(resolve(abs)).catch(() => null);
  const st = file ? await stat(file).catch(() => null) : null;
  if (!file || !st || !st.isFile()) throw notFound('image not found');
  if (st.size > LOCAL_IMAGE_MAX_BYTES) throw badRequest(`image is larger than ${LOCAL_IMAGE_MAX_BYTES / 1024 / 1024} MB`);
  const data = await readFile(file);
  const mime = sniffImage(data)?.mime ?? (isSvg(data) ? MIME['.svg'] : null);
  if (!mime) throw badRequest('the file is not an image');
  return { data, mime };
}
