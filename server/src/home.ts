import { homedir } from 'node:os';
import { isAbsolute, normalize } from 'node:path';
import { autoColumn, projectsAtStart } from '../../shared/home.js';
import type { TicketLinks } from '../../shared/tickets.js';
import type { Card, HomeBoard, HomeColumn, LaunchAgent, PipelineKind } from '../../shared/types.js';
import type { Bus } from './bus.js';
import type { DB } from './db.js';
import { badRequest, notFound } from './errors.js';
import { expandHome, tildify } from './launch.js';
import { YT_COLUMN } from './youtrack.js';
import { t } from '../../shared/i18n.js';

export interface HomeConfig {
  start: boolean;
  title: string | null;
  columns: { name: string; cwd: string | null; fallback?: boolean; paths?: string[] }[];
  tickets?: TicketLinks;
  kbColumns?: string[];
  /** `kb.prompt` of config.json. Without it the knowledge base button, its marker and the close confirm are off. */
  kbPrompt?: string | null;
}

/** Title of the project board when config.json has none, in the current language. */
export const homeTitle = (): string => t('Проекты');

export const PENDING_TTL_MS = 30 * 60_000;
const NAME_MAX = 60;
const CWD_MAX = 500;
const PATHS_MAX = 20;

interface ColumnRow {
  id: number;
  name: string;
  position: number;
  cwd: string | null;
  hidden: number;
  fallback: number;
  paths: string | null;
  pipeline: string | null;
}

export const PIPELINE_KINDS: PipelineKind[] = ['review', 'test'];
const COLUMN_FIELDS = 'id, name, position, cwd, hidden, fallback, paths, pipeline';

interface PendingRow {
  agterm_session_id: string;
  column_id: number;
  agent: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export class Home {
  checks: Record<PipelineKind, string> = { review: '/ag-review', test: '/ag-test' };
  /** True when the `youtrack` block of config.json is filled in (`query` and `agile`). Set by the app wiring. */
  youtrack = false;
  private readonly home: string;
  private readonly config: HomeConfig;

  constructor(
    private readonly db: DB,
    private readonly bus: Bus,
    home?: string,
    config?: HomeConfig,
  ) {
    this.home = home ?? homedir();
    this.config = config ?? { start: projectsAtStart(), title: null, columns: [] };
    this.seed();
  }

  private seed(now = Date.now()): void {
    const done = this.db.prepare(`SELECT 1 FROM home_settings WHERE key = 'seeded'`).get();
    if (done) return;
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM home_columns').get() as { n: number }).n;
    if (n === 0 && this.config.columns.length === 0) return;
    const seed = this.config.columns.flatMap((c) => {
      try {
        return [{ name: this.name(c.name), cwd: this.cwd(c.cwd), fallback: c.fallback === true, paths: this.paths(c.paths ?? []) }];
      } catch {
        return [];
      }
    });
    this.db.transaction(() => {
      if (n === 0) {
        const insert = this.db.prepare('INSERT INTO home_columns (name, position, cwd, fallback, paths, created_at) VALUES (?, ?, ?, ?, ?, ?)');
        const fallback = seed.findIndex((c) => c.fallback);
        seed.forEach((c, i) => insert.run(c.name, i, c.cwd, i === fallback ? 1 : 0, c.paths.length ? JSON.stringify(c.paths) : null, now));
      }
      this.db.prepare(`INSERT INTO home_settings (key, value) VALUES ('seeded', '1')`).run();
    })();
  }

  private rows(): ColumnRow[] {
    return this.db.prepare(`SELECT ${COLUMN_FIELDS} FROM home_columns ORDER BY position, id`).all() as ColumnRow[];
  }

  columns(): HomeColumn[] {
    return this.rows().map((r) => ({
      id: r.id,
      name: r.name,
      position: r.position,
      cwd: r.cwd,
      paths: this.stored(r.paths),
      match: [...new Set([r.cwd, ...this.stored(r.paths)].filter((p): p is string => !!p).map((p) => expandHome(p, this.home)))],
      hidden: r.hidden === 1,
      fallback: r.fallback === 1,
      pipeline: this.saved(r.pipeline),
    }));
  }

  /** Prompt of the knowledge base button (`kb.prompt`), null when the feature is off. */
  get kbPrompt(): string | null {
    return this.config.kbPrompt?.trim() || null;
  }

  /**
   * A column of the projects board whose name contains "YouTrack". With YouTrack configured, a card in it
   * takes its issue from the first issue id in its title. Without YouTrack no column is special.
   */
  isYtColumn(column: { name: string }): boolean {
    return this.youtrack && YT_COLUMN.test(column.name);
  }

  /** Column of a card: the one it was put into by hand, else the one its folder matches. */
  columnOf(card: { id: string; projectPath: string | null; cwd: string }): HomeColumn | null {
    const columns = this.columns();
    const link = this.db.prepare('SELECT column_id FROM home_column_cards WHERE card_id = ?').get(card.id) as { column_id: number } | undefined;
    const id = link?.column_id ?? autoColumn(card, columns);
    return columns.find((c) => c.id === id) ?? null;
  }

  /** Top-level cards whose column (set by hand, else by folder) passes the test. */
  cardsIn(test: (column: HomeColumn) => boolean): Set<string> {
    const columns = this.columns();
    const wanted = new Set(columns.filter(test).map((c) => c.id));
    const out = new Set<string>();
    if (!wanted.size) return out;
    const rows = this.db
      .prepare(
        `SELECT s.id, s.cwd, p.path AS project_path, hc.column_id FROM sessions s
         LEFT JOIN projects p ON p.id = s.project_id
         LEFT JOIN home_column_cards hc ON hc.card_id = s.id
         WHERE s.parent_session_id IS NULL`,
      )
      .all() as { id: string; cwd: string; project_path: string | null; column_id: number | null }[];
    for (const r of rows) {
      const id = r.column_id ?? autoColumn({ projectPath: r.project_path, cwd: r.cwd }, columns);
      if (id != null && wanted.has(id)) out.add(r.id);
    }
    return out;
  }

  private saved(value: string | null): PipelineKind[] {
    const list = this.stored(value);
    return PIPELINE_KINDS.filter((k) => list.includes(k));
  }

  private kinds(value: unknown): PipelineKind[] {
    if (!Array.isArray(value)) throw badRequest('pipeline must be a list of review, test');
    for (const k of value) if (!PIPELINE_KINDS.includes(k as PipelineKind)) throw badRequest('pipeline must be a list of review, test');
    return PIPELINE_KINDS.filter((k) => value.includes(k));
  }

  get artifactsEnabled(): boolean {
    const row = this.db.prepare("SELECT value FROM home_settings WHERE key = 'artifacts_enabled'").get() as { value: string } | undefined;
    return row?.value !== '0';
  }

  setArtifactsEnabled(enabled: unknown): HomeBoard {
    if (typeof enabled !== 'boolean') throw badRequest('enabled must be a boolean');
    this.db.prepare("INSERT INTO home_settings (key, value) VALUES ('artifacts_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(enabled ? '1' : '0');
    return this.changed();
  }

  state(): HomeBoard {
    const columns = this.columns();
    const links = this.db.prepare('SELECT hc.card_id, hc.column_id FROM home_column_cards hc JOIN sessions s ON s.id = hc.card_id').all() as { card_id: string; column_id: number }[];
    const all = this.db.prepare(`SELECT value FROM home_settings WHERE key = 'all_hidden'`).get() as { value: string } | undefined;
    return {
      title: this.config.title ?? homeTitle(),
      start: this.config.start,
      columns,
      allHidden: all?.value === '1',
      artifactsEnabled: this.artifactsEnabled,
      cards: Object.fromEntries(links.map((l) => [l.card_id, l.column_id])),
      checks: this.checks,
      tickets: this.config.tickets ?? {},
      kbColumns: this.kbPrompt ? (this.config.kbColumns ?? []) : [],
      kbPrompt: this.kbPrompt,
      youtrack: this.youtrack,
    };
  }

  private changed(): HomeBoard {
    const home = this.state();
    this.bus.emit({ type: 'home.updated', home });
    return home;
  }

  requireColumn(id: unknown): ColumnRow {
    const n = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
    if (typeof n !== 'number' || !Number.isInteger(n)) throw badRequest('columnId must be a number');
    const row = this.db.prepare(`SELECT ${COLUMN_FIELDS} FROM home_columns WHERE id = ?`).get(n) as ColumnRow | undefined;
    if (!row) throw notFound('column not found');
    return row;
  }

  private name(value: unknown): string {
    if (typeof value !== 'string') throw badRequest('name must be a string');
    const name = value.replace(/\s+/g, ' ').trim();
    if (!name) throw badRequest('name is required');
    if (name.length > NAME_MAX) throw badRequest(`name is longer than ${NAME_MAX}`);
    return name;
  }

  private paths(value: unknown): string[] {
    if (!Array.isArray(value)) throw badRequest('paths must be a list of folders');
    if (value.length > PATHS_MAX) throw badRequest(`paths has more than ${PATHS_MAX} folders`);
    return [
      ...new Set(
        value
          .map((p) => {
            if (typeof p !== 'string' || !p.trim().endsWith('/*')) return this.cwd(p);
            const base = this.cwd(p.trim().slice(0, -2));
            return base == null ? null : `${base}/*`;
          })
          .filter((p): p is string => p != null),
      ),
    ];
  }

  private stored(value: string | null): string[] {
    if (!value) return [];
    try {
      const list = JSON.parse(value) as unknown;
      return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
    } catch {
      return [];
    }
  }

  private flag(value: unknown, field: string): boolean | null {
    if (value == null) return null;
    if (typeof value !== 'boolean') throw badRequest(`${field} must be a boolean`);
    return value;
  }

  private cwd(value: unknown): string | null {
    if (value == null) return null;
    if (typeof value !== 'string') throw badRequest('cwd must be a string or null');
    const raw = value.trim();
    if (!raw) return null;
    if (raw.length > CWD_MAX) throw badRequest(`cwd is longer than ${CWD_MAX}`);
    const abs = expandHome(raw, this.home);
    if (!isAbsolute(abs)) throw badRequest('cwd must be absolute or start with ~');
    return tildify(normalize(abs).replace(/(.)\/+$/, '$1'), this.home);
  }

  create(body: unknown, now = Date.now()): HomeBoard {
    const b = isObject(body) ? body : {};
    const name = this.name(b.name);
    const cwd = this.cwd(b.cwd);
    const fallback = this.flag(b.fallback, 'fallback') ?? false;
    const paths = this.paths(b.paths ?? []);
    const max = (this.db.prepare('SELECT MAX(position) AS m FROM home_columns').get() as { m: number | null }).m;
    this.db.transaction(() => {
      if (fallback) this.db.prepare('UPDATE home_columns SET fallback = 0').run();
      this.db.prepare('INSERT INTO home_columns (name, position, cwd, fallback, paths, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(name, (max ?? -1) + 1, cwd, fallback ? 1 : 0, paths.length ? JSON.stringify(paths) : null, now);
    })();
    return this.changed();
  }

  update(id: string, body: unknown): HomeBoard {
    if (!isObject(body)) throw badRequest('body must be an object');
    if (id === 'all') {
      if (typeof body.hidden !== 'boolean') throw badRequest('hidden must be a boolean');
      this.db.prepare(`INSERT INTO home_settings (key, value) VALUES ('all_hidden', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(body.hidden ? '1' : '0');
      return this.changed();
    }
    const row = this.requireColumn(id);
    const name = 'name' in body ? this.name(body.name) : row.name;
    const cwd = 'cwd' in body ? this.cwd(body.cwd) : row.cwd;
    if ('hidden' in body && typeof body.hidden !== 'boolean') throw badRequest('hidden must be a boolean');
    const hidden = typeof body.hidden === 'boolean' ? (body.hidden ? 1 : 0) : row.hidden;
    const fallback = this.flag(body.fallback, 'fallback');
    const paths = 'paths' in body ? this.paths(body.paths ?? []) : this.stored(row.paths);
    const pipeline = 'pipeline' in body ? this.kinds(body.pipeline ?? []) : this.saved(row.pipeline);
    if ('position' in body && (typeof body.position !== 'number' || !Number.isInteger(body.position) || body.position < 0)) {
      throw badRequest('position must be a non-negative integer');
    }
    this.db.transaction(() => {
      if (fallback) this.db.prepare('UPDATE home_columns SET fallback = 0').run();
      this.db
        .prepare('UPDATE home_columns SET name = ?, cwd = ?, hidden = ?, fallback = ?, paths = ?, pipeline = ? WHERE id = ?')
        .run(name, cwd, hidden, fallback == null ? row.fallback : fallback ? 1 : 0, paths.length ? JSON.stringify(paths) : null, pipeline.length ? JSON.stringify(pipeline) : null, row.id);
      if (typeof body.position === 'number') this.reorder(row.id, body.position);
    })();
    return this.changed();
  }

  private reorder(id: number, to: number): void {
    const ids = this.rows()
      .map((r) => r.id)
      .filter((x) => x !== id);
    ids.splice(Math.min(to, ids.length), 0, id);
    const set = this.db.prepare('UPDATE home_columns SET position = ? WHERE id = ?');
    ids.forEach((x, i) => set.run(i, x));
  }

  remove(id: string): HomeBoard {
    const row = this.requireColumn(id);
    this.db.prepare('DELETE FROM home_columns WHERE id = ?').run(row.id);
    return this.changed();
  }

  bind(cardId: string, body: unknown, now = Date.now()): HomeBoard {
    const raw = isObject(body) ? body.columnId : undefined;
    if (raw === undefined) throw badRequest('columnId is required (number or null)');
    if (raw === null) this.db.prepare('DELETE FROM home_column_cards WHERE card_id = ?').run(cardId);
    else this.link(cardId, this.requireColumn(raw).id, now);
    return this.changed();
  }

  private link(cardId: string, columnId: number, now: number): void {
    this.db
      .prepare('INSERT INTO home_column_cards (card_id, column_id, created_at) VALUES (?, ?, ?) ON CONFLICT(card_id) DO UPDATE SET column_id = excluded.column_id, created_at = excluded.created_at')
      .run(cardId, columnId, now);
  }

  expect(columnId: number, agtermSessionId: string, agent: LaunchAgent, now = Date.now()): boolean {
    this.db.prepare('DELETE FROM home_column_pending WHERE created_at < ?').run(now - PENDING_TTL_MS);
    if (!this.db.prepare('SELECT 1 FROM home_columns WHERE id = ?').get(columnId)) return false;
    this.db
      .prepare(
        'INSERT INTO home_column_pending (agterm_session_id, column_id, agent, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(agterm_session_id) DO UPDATE SET column_id = excluded.column_id, agent = excluded.agent, created_at = excluded.created_at',
      )
      .run(agtermSessionId, columnId, agent, now);
    const rows = this.db.prepare('SELECT id FROM sessions WHERE agterm_session_id = ? AND parent_session_id IS NULL ORDER BY started_at DESC').all(agtermSessionId) as { id: string }[];
    const hit = rows.find((r) => agent !== 'claude' || !r.id.startsWith('agterm:'));
    if (hit) this.claim({ id: hit.id, agtermSessionId }, now);
    return true;
  }

  claim(card: Pick<Card, 'id' | 'agtermSessionId'>, now = Date.now()): boolean {
    if (!card.agtermSessionId) return false;
    if (!card.id.startsWith('agterm:') && this.adopt(card.id, card.agtermSessionId, now)) {
      this.changed();
      return true;
    }
    const p = this.db
      .prepare('SELECT agterm_session_id, column_id, agent FROM home_column_pending WHERE agterm_session_id = ? AND created_at >= ?')
      .get(card.agtermSessionId, now - PENDING_TTL_MS) as PendingRow | undefined;
    if (!p) return false;
    if (p.agent === 'claude' && card.id.startsWith('agterm:')) return false;
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM home_column_pending WHERE agterm_session_id = ?').run(p.agterm_session_id);
      this.link(card.id, p.column_id, now);
    })();
    this.changed();
    return true;
  }

  private adopt(cardId: string, agtermSessionId: string, now: number): boolean {
    const prefix = `agterm:${agtermSessionId}:`;
    const old = this.db.prepare('SELECT card_id, column_id FROM home_column_cards WHERE substr(card_id, 1, ?) = ?').get(prefix.length, prefix) as { card_id: string; column_id: number } | undefined;
    if (!old) return false;
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM home_column_cards WHERE card_id = ?').run(old.card_id);
      if (!this.db.prepare('SELECT 1 FROM home_column_cards WHERE card_id = ?').get(cardId)) this.link(cardId, old.column_id, now);
    })();
    return true;
  }
}
