import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { t } from '../../shared/i18n.js';
import type { CardArtifact } from '../../shared/types.js';
import type { DB } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import type { Home } from './home.js';
import { expandHome } from './launch.js';
import { openWith } from './openfile.js';
import { callerInput, type Sessions } from './sessions.js';

export const ARTIFACT_TITLE_MAX = 120;
export const ARTIFACT_MAX_BYTES = 50 * 1024 * 1024;
const ID_RE = /^[a-z0-9]{8,16}$/;

/** Files an agent writes that are worth finding later: documents, pages, slides, tables. Code is not an artifact. */
export const ARTIFACT_EXT = new Set([
  '.md', '.markdown', '.html', '.htm', '.pdf', '.pptx', '.ppt', '.key', '.docx', '.doc', '.rtf', '.odt', '.odp', '.ods',
  '.xlsx', '.xls', '.csv', '.numbers', '.pages',
]);

/** Opened by the Mac app for the file type, a browser can't show them. */
export const DESKTOP_EXT = new Set(['.pptx', '.ppt', '.key', '.docx', '.doc', '.rtf', '.odt', '.odp', '.ods', '.xlsx', '.xls', '.numbers', '.pages']);

const MIME: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** Only a page has files next to it worth serving: its styles, scripts, pictures, fonts, video and the pages it links. */
const PAGE_EXT = new Set(['.html', '.htm']);
export const ASSET_EXT = new Set([
  '.css', '.js', '.mjs', '.json', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.html', '.htm',
]);

/** `open` runs what it is given, so only documents go to it. The rest is shown in Finder. */
const NEVER_OPEN = new Set(['.command', '.app', '.sh', '.pkg', '.dmg', '.terminal', '.workflow', '.scpt', '.tool', '.action', '.zsh', '.bash']);

function httpUrl(raw: string | null): string | null {
  if (!raw || !/^https?:\/\//i.test(raw)) return null;
  try {
    return new URL(raw).toString();
  } catch {
    return null;
  }
}

function hasDotSegment(rel: string): boolean {
  return rel.split(/[\\/]/).some((part) => part === '' || part.startsWith('.'));
}

const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifacts?\/[A-Za-z0-9_-]+/;
const PROMPT_FILE = /--prompt-file[= ]+(?:"([^"]+)"|'([^']+)'|(\S+))/g;

interface ArtifactRow {
  id: string;
  card_id: string;
  session_id: string | null;
  key: string;
  path: string | null;
  url: string | null;
  title: string | null;
  source: 'hook' | 'agent';
  created_at: number;
  updated_at: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** Memory, settings and skills of Claude itself, dependencies and git internals are written by tools, not made for the user. */
export function isArtifactPath(file: string): boolean {
  if (!ARTIFACT_EXT.has(extname(file).toLowerCase())) return false;
  const parts = file.split(sep);
  if (parts.includes('node_modules') || parts.includes('.git')) return false;
  const claude = parts.indexOf('.claude');
  if (claude >= 0 && parts[claude + 1] !== 'plans') return false;
  return true;
}

export class Artifacts {
  constructor(
    private readonly db: DB,
    private readonly sessions: Sessions,
    private readonly homeDir: string,
    private readonly settings: Pick<Home, 'artifactsEnabled'>,
    private readonly opener: (args: string[]) => Promise<void> = openWith,
  ) {}

  private toArtifact(r: ArtifactRow): CardArtifact {
    const ext = r.path ? extname(r.path).toLowerCase() : '';
    const missing = r.path ? !statSync(r.path, { throwIfNoEntry: false })?.isFile() : false;
    return {
      id: r.id,
      name: r.title ?? (r.path ? basename(r.path) : (r.url ?? '')),
      path: r.path,
      url: r.url,
      kind: !r.path ? 'link' : ext === '.md' || ext === '.markdown' ? 'markdown' : DESKTOP_EXT.has(ext) ? 'desktop' : 'browser',
      ext: ext.slice(1),
      missing,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      file: r.path ? `/api/artifacts/${r.id}/f/${encodeURIComponent(basename(r.path))}` : null,
    };
  }

  forCard(cardId: string): CardArtifact[] {
    return (this.db.prepare('SELECT * FROM artifacts WHERE card_id = ? ORDER BY updated_at DESC').all(cardId) as ArtifactRow[]).map((r) => this.toArtifact(r));
  }

  private newId(): string {
    let id = '';
    do id = randomBytes(8).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
    while (id.length < 8 || this.db.prepare('SELECT 1 FROM artifacts WHERE id = ?').get(id));
    return id;
  }

  /** Adds a file or a link to the card, or touches it if the card has it. A link to an artifact published from a file goes to that file. */
  private upsert(cardId: string, sessionId: string | null, a: { path: string | null; url: string | null; title: string | null; source: 'hook' | 'agent' }, now: number): ArtifactRow {
    const key = a.path ?? (a.url as string);
    const found = this.db.prepare('SELECT * FROM artifacts WHERE card_id = ? AND key = ?').get(cardId, key) as ArtifactRow | undefined;
    if (found) {
      this.db
        .prepare('UPDATE artifacts SET url = COALESCE(?, url), title = COALESCE(?, title), source = CASE WHEN ? = \'agent\' THEN \'agent\' ELSE source END, updated_at = ? WHERE id = ?')
        .run(a.url, a.title, a.source, now, found.id);
    } else {
      this.db
        .prepare('INSERT INTO artifacts (id, card_id, session_id, key, path, url, title, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(this.newId(), cardId, sessionId, key, a.path, a.url, a.title, a.source, now, now);
    }
    this.sessions.broadcast(cardId);
    return this.db.prepare('SELECT * FROM artifacts WHERE card_id = ? AND key = ?').get(cardId, key) as ArtifactRow;
  }

  private hookCardId(sessionId: string): string | null {
    if (!this.settings.artifactsEnabled) return null;
    return this.sessions.row(sessionId) ? this.sessions.rootOf(sessionId) : null;
  }

  /**
   * Write of a document creates an artifact, Edit of it moves it up the list. A publish with the Artifact tool adds its claude.ai link.
   * A file an agent wrote only to pass as --prompt-file to agc launch or backlog is a prompt, not an artifact: it is dropped.
   */
  onHook(event: string, body: Record<string, unknown>, now = Date.now()): void {
    if (event !== 'PostToolUse') return;
    const sessionId = str(body.session_id);
    const tool = str(body.tool_name);
    const input = isObject(body.tool_input) ? body.tool_input : null;
    if (!sessionId || !tool || !input) return;
    const cwd = str(body.cwd);
    const abs = (p: string | null) => (p ? resolve(cwd ?? '/', expandHome(p, this.homeDir)) : null);
    if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit') {
      const file = abs(str(input.file_path));
      if (!file || !isArtifactPath(file)) return;
      const cardId = this.hookCardId(sessionId);
      if (!cardId) return;
      if (tool !== 'Write' && !this.db.prepare('SELECT 1 FROM artifacts WHERE card_id = ? AND key = ?').get(cardId, file)) return;
      this.upsert(cardId, sessionId, { path: file, url: null, title: null, source: 'hook' }, now);
      return;
    }
    if (tool === 'Artifact') {
      const action = str(input.action) ?? 'publish';
      if (action !== 'publish') return;
      const url = (JSON.stringify(body.tool_response ?? '').match(ARTIFACT_URL) ?? [])[0] ?? httpUrl(str(input.url));
      if (!url) return;
      const cardId = this.hookCardId(sessionId);
      if (!cardId) return;
      const file = abs(str(input.file_path));
      const byUrl = this.db.prepare('SELECT * FROM artifacts WHERE card_id = ? AND url = ?').get(cardId, url) as ArtifactRow | undefined;
      if (byUrl && (!file || byUrl.path === file)) this.upsert(cardId, sessionId, { path: byUrl.path, url, title: null, source: 'hook' }, now);
      else this.upsert(cardId, sessionId, { path: file, url, title: str(input.title), source: 'hook' }, now);
      return;
    }
    if (tool === 'Bash') {
      const cmd = str(input.command);
      if (!cmd || !/\bagc\b/.test(cmd) || !cmd.includes('--prompt-file')) return;
      const cardId = this.hookCardId(sessionId);
      if (!cardId) return;
      let dropped = false;
      for (const m of cmd.matchAll(PROMPT_FILE)) {
        const file = abs(m[1] ?? m[2] ?? m[3]);
        if (!file) continue;
        dropped = this.db.prepare("DELETE FROM artifacts WHERE card_id = ? AND key = ? AND source = 'hook' AND url IS NULL").run(cardId, file).changes > 0 || dropped;
      }
      if (dropped) this.sessions.broadcast(cardId);
    }
  }

  private requireEnabled(): void {
    if (!this.settings.artifactsEnabled) throw conflict(t('Создание артефактов отключено в настройках'));
  }

  /** agc artifact add: a file the agent made with a script, or a link. */
  async add(body: unknown, now = Date.now()): Promise<CardArtifact> {
    this.requireEnabled();
    if (!isObject(body)) throw badRequest('body must be an object');
    const title = str(body.title);
    if (title && title.length > ARTIFACT_TITLE_MAX) throw badRequest(`title is longer than ${ARTIFACT_TITLE_MAX}`);
    const raw = str(body.path);
    if (!raw) throw badRequest('path is required');
    let path: string | null = null;
    let url: string | null = null;
    if (/^https?:\/\//i.test(raw)) {
      try {
        url = new URL(raw).toString();
      } catch {
        throw badRequest('bad url');
      }
    } else {
      const abs = expandHome(raw, this.homeDir);
      if (!isAbsolute(abs)) throw badRequest('path must be absolute or start with ~');
      path = resolve(abs);
      const st = await stat(path).catch(() => null);
      if (!st || !st.isFile()) throw notFound(`no file ${path}`);
    }
    const resolved = await this.sessions.resolve(callerInput(body));
    if (!resolved.sessionId || !this.sessions.row(resolved.sessionId)) throw notFound('no card for this session');
    this.requireEnabled();
    const caller = str(body.claudeSessionId);
    return this.toArtifact(this.upsert(resolved.sessionId, caller, { path, url, title, source: 'agent' }, now));
  }

  private row(id: string): ArtifactRow {
    const r = ID_RE.test(id) ? (this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined) : undefined;
    if (!r) throw notFound('artifact not found');
    return r;
  }

  /** A folder that holds more than the page: the home folder, a folder above it, the disk root. Nothing next to an artifact there is served. */
  private async tooWide(dir: string): Promise<boolean> {
    const home = await realpath(this.homeDir).catch(() => resolve(this.homeDir));
    return dir === sep || home === dir || home.startsWith(dir.endsWith(sep) ? dir : dir + sep);
  }

  /**
   * The artifact file itself, or a file next to a page: it links its css, scripts, pictures and other pages by relative paths.
   * Next to a page only assets are served (ASSET_EXT), never a hidden file or folder, never a file outside the page's folder,
   * and nothing at all when the page lies right in the home folder or above it. Other artifacts serve only themselves.
   */
  async read(id: string, rel: string): Promise<{ data: Buffer; mime: string; name: string }> {
    const r = this.row(id);
    if (!r.path) throw notFound('artifact is a link');
    const own = !rel || rel === basename(r.path);
    let file: string | null;
    if (own) {
      const dir = await realpath(dirname(r.path)).catch(() => null);
      file = await realpath(r.path).catch(() => null);
      // An artifact that is a link out of its folder is not followed.
      if (!dir || !file || !file.startsWith(dir.endsWith(sep) ? dir : dir + sep)) throw notFound('file not found');
    } else {
      if (!PAGE_EXT.has(extname(r.path).toLowerCase())) throw notFound('file not found');
      if (rel.includes('\0') || isAbsolute(rel) || hasDotSegment(rel) || !ASSET_EXT.has(extname(rel).toLowerCase())) throw notFound('file not found');
      const dir = await realpath(dirname(r.path)).catch(() => null);
      if (!dir) throw notFound('artifact folder is gone');
      if (await this.tooWide(dir)) throw notFound('file not found');
      file = await realpath(resolve(dir, rel)).catch(() => null);
      if (!file || !file.startsWith(dir + sep) || hasDotSegment(relative(dir, file)) || !ASSET_EXT.has(extname(file).toLowerCase())) throw notFound('file not found');
    }
    if (!file) throw notFound('file not found');
    const st = await stat(file).catch(() => null);
    if (!st || !st.isFile()) throw notFound('file not found');
    if (st.size > ARTIFACT_MAX_BYTES) throw badRequest(`file is larger than ${ARTIFACT_MAX_BYTES / 1024 / 1024} MB`);
    return { data: await readFile(file), mime: MIME[extname(own ? r.path : file).toLowerCase()] ?? 'application/octet-stream', name: basename(own ? r.path : file) };
  }

  /** Opens a document in its Mac app. Anything else, a script or an app above all, is only shown in Finder: `open` would run it. */
  async open(id: string, reveal: boolean): Promise<void> {
    const r = this.row(id);
    if (!r.path) throw badRequest('artifact is a link');
    if (!statSync(r.path, { throwIfNoEntry: false })?.isFile()) throw notFound('file is gone');
    const real = await realpath(r.path).catch(() => r.path as string);
    const exts = [extname(r.path).toLowerCase(), extname(real).toLowerCase()];
    const document = exts.every((e) => DESKTOP_EXT.has(e) && !NEVER_OPEN.has(e));
    await this.opener(reveal || !document ? ['-R', r.path] : [r.path]);
  }

  remove(id: string): void {
    const r = this.row(id);
    this.db.prepare('DELETE FROM artifacts WHERE id = ?').run(id);
    this.sessions.broadcast(r.card_id);
  }

  /** The files stay: they are the user's, only the list goes. */
  removeForCards(ids: string[]): void {
    for (const id of ids) this.db.prepare('DELETE FROM artifacts WHERE card_id = ?').run(id);
  }
}
