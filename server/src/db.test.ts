import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Bus } from './bus.js';
import { MIGRATIONS, PRERELEASE_ADOPTED_VERSION, SCHEMA_VERSION, adoptPrereleaseDb, migrate, openDb, type DB } from './db.js';
import { Home } from './home.js';

/** The step that adds issue_id and the rest that a pre-release build added on every open. Later steps are plain ones. */
const ISSUE_STEP = MIGRATIONS.findIndex((m) => typeof m === 'function' && m.toString().includes('issue_id'));

/** Migrations 13-17 of a pre-release build, as it had them. The first 12 are the same in every build. */
const PRERELEASE: string[] = [
  `
  ALTER TABLE sessions ADD COLUMN issue_id TEXT;
  CREATE INDEX sessions_issue ON sessions(issue_id);
  `,
  `
  CREATE TABLE home_columns (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    cwd TEXT,
    collapsed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE home_column_cards (
    card_id TEXT PRIMARY KEY,
    column_id INTEGER NOT NULL REFERENCES home_columns(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX home_column_cards_column ON home_column_cards(column_id);
  CREATE TABLE home_column_pending (
    agterm_session_id TEXT PRIMARY KEY,
    column_id INTEGER NOT NULL REFERENCES home_columns(id) ON DELETE CASCADE,
    agent TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE home_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  ALTER TABLE sessions ADD COLUMN kb_requested_at INTEGER;
  `,
  `
  ALTER TABLE sessions ADD COLUMN kb_updated_at INTEGER;
  `,
  // The 17th step of the pre-release build only moved rows.
  `
  UPDATE home_columns SET position = position;
  `,
];

/** Later steps some pre-release databases have: the agterm_dupes table at 18, or pinned_at at 18 and agent_ref at 19. */
const AGTERM_DUPES = `CREATE TABLE agterm_dupes (agterm_session_id TEXT NOT NULL, pane TEXT NOT NULL, session_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (agterm_session_id, pane))`;
const MERGE_18 = `ALTER TABLE sessions ADD COLUMN pinned_at INTEGER`;
const MERGE_19 = `ALTER TABLE tasks ADD COLUMN agent_ref TEXT`;

function tmpFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'agc-db-')), 'agents.db');
}

/** A database file of a pre-release build at `version` (13-17) with a session, two columns, a card link and the all_collapsed setting. */
function prereleaseDb(version: number, extra: string[] = [], userVersion = version + extra.length): string {
  const file = tmpFile();
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  migrate(db, 12);
  for (const sql of PRERELEASE.slice(0, version - 12)) db.exec(sql);
  if (version >= 14) {
    db.prepare(`INSERT INTO projects (id, path, name, created_at) VALUES (1, '/w/core', 'core', 1)`).run();
    db.prepare(
      `INSERT INTO sessions (id, kind, agent, project_id, cwd, title, status, started_at, last_event_at, issue_id) VALUES ('s1', 'claude', 'claude', 1, '/w/core', 'ABC-1 fix', 'idle', 1, 1, 'ABC-1')`,
    ).run();
    db.prepare(`INSERT INTO tasks (project_id, ext_id, title, state, session_id, position, updated_at) VALUES (1, 'A', 'task', 'todo', 's1', 0, 1)`).run();
    const add = db.prepare('INSERT INTO home_columns (name, position, cwd, collapsed, created_at) VALUES (?, ?, ?, ?, 1)');
    add.run('YouTrack', 0, '~/core', 0);
    const core = Number(add.run('Core', 1, '~/core', 1).lastInsertRowid);
    db.prepare(`INSERT INTO home_column_cards (card_id, column_id, created_at) VALUES ('s1', ?, 1)`).run(core);
    db.prepare(`INSERT INTO home_settings (key, value) VALUES ('seeded', '1'), ('all_collapsed', '1')`).run();
  }
  if (version >= 16) db.prepare(`UPDATE sessions SET kb_requested_at = 5, kb_updated_at = 7 WHERE id = 's1'`).run();
  for (const sql of extra) db.exec(sql);
  db.pragma(`user_version = ${userVersion}`);
  db.close();
  return file;
}

function columns(db: DB, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
}

function version(db: DB): number {
  return db.pragma('user_version', { simple: true }) as number;
}

function dump(db: DB): unknown {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[]).map((t) => t.name);
  return {
    version: version(db),
    schema: db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all(),
    rows: Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()])),
  };
}

function expectAdopted(file: string): DB {
  const db = openDb(file);
  expect(version(db)).toBe(SCHEMA_VERSION);
  expect(columns(db, 'home_columns')).toEqual(expect.arrayContaining(['collapsed', 'hidden', 'fallback', 'paths', 'pipeline']));
  expect(columns(db, 'sessions')).toEqual(expect.arrayContaining(['issue_id', 'kb_requested_at', 'kb_updated_at', 'pinned_at', 'edited_at', 'pipeline', 'loop_text', 'loop_count']));
  expect(columns(db, 'tasks')).toContain('agent_ref');
  expect(columns(db, 'agterm_dupes')).toEqual(['agterm_session_id', 'pane', 'session_id', 'seen_at']);
  expect(columns(db, 'launch_templates')).toContain('worktree');
  expect(db.prepare('SELECT name, position, cwd, collapsed, hidden, fallback, paths, pipeline FROM home_columns ORDER BY position').all()).toEqual([
    { name: 'YouTrack', position: 0, cwd: '~/core', collapsed: 0, hidden: 0, fallback: 0, paths: null, pipeline: null },
    { name: 'Core', position: 1, cwd: '~/core', collapsed: 1, hidden: 1, fallback: 0, paths: null, pipeline: null },
  ]);
  expect(db.prepare('SELECT card_id, column_id FROM home_column_cards').all()).toEqual([{ card_id: 's1', column_id: 2 }]);
  expect(db.prepare(`SELECT key, value FROM home_settings WHERE key IN ('seeded', 'all_collapsed', 'all_hidden') ORDER BY key`).all()).toEqual([
    { key: 'all_collapsed', value: '1' },
    { key: 'all_hidden', value: '1' },
    { key: 'seeded', value: '1' },
  ]);
  expect(db.prepare('SELECT id, title, issue_id, kb_requested_at, kb_updated_at FROM sessions').all()).toEqual([{ id: 's1', title: 'ABC-1 fix', issue_id: 'ABC-1', kb_requested_at: 5, kb_updated_at: 7 }]);
  expect(db.prepare('SELECT ext_id, session_id FROM tasks').all()).toEqual([{ ext_id: 'A', session_id: 's1' }]);
  const board = new Home(db, new Bus()).state();
  expect(board.columns.map((c) => [c.name, c.hidden])).toEqual([
    ['YouTrack', false],
    ['Core', true],
  ]);
  expect(board.allHidden).toBe(true);
  expect(board.cards).toEqual({ s1: 2 });
  return db;
}

function expectReopenIsNoop(db: DB, file: string): void {
  const before = dump(db);
  db.close();
  const again = openDb(file);
  expect(dump(again)).toEqual(before);
  expect(adoptPrereleaseDb(again)).toBe(false);
  migrate(again);
  expect(dump(again)).toEqual(before);
  again.close();
}

describe('db schema', () => {
  it('keeps existing task and template prompts with auto-run off when upgrading version 28', () => {
    const file = tmpFile();
    const old = new Database(file);
    migrate(old, 28);
    old.exec(`
      INSERT INTO launch_templates (name, prompt, created_at) VALUES ('template', 'Do this', 1);
      INSERT INTO backlog (id, title, prompt, cwd, created_at, updated_at) VALUES ('a', 'Task', 'Do this', '/w', 1, 1);
    `);
    old.close();
    const db = openDb(file);
    for (const table of ['launch_templates', 'backlog']) {
      expect(db.prepare(`SELECT prompt, auto_run FROM ${table}`).all()).toEqual([{ prompt: 'Do this', auto_run: 0 }]);
    }
    expectReopenIsNoop(db, file);
  });

  it.each([23, 24])('keeps terminals and restores missing review tables at version %i', (v) => {
    const file = tmpFile();
    const old = new Database(file);
    migrate(old, 22);
    old.exec(`
      CREATE TABLE terminals (card_id TEXT PRIMARY KEY, agterm_session_id TEXT NOT NULL, cwd TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO terminals VALUES ('s1', 'tab', '/work/shop', 1);
    `);
    old.pragma('user_version = 23');
    if (v === 24) {
      old.exec("ALTER TABLE terminals ADD COLUMN agent_tab TEXT; UPDATE terminals SET agent_tab = 'agent'");
      migrate(old, 24);
    }
    old.close();

    const db = openDb(file);
    expect(version(db)).toBe(SCHEMA_VERSION);
    expect(db.prepare('SELECT * FROM terminals').all()).toEqual([{ card_id: 's1', agterm_session_id: 'tab', cwd: '/work/shop', created_at: 1, agent_tab: v === 24 ? 'agent' : null }]);
    for (const table of ['review_rounds', 'review_threads', 'review_replies', 'artifacts']) expect(columns(db, table)).toContain('id');
    expectReopenIsNoop(db, file);
  });

  it('adopts a pre-release database at version 17', () => {
    const file = prereleaseDb(17);
    const db = expectAdopted(file);
    expectReopenIsNoop(db, file);
  });

  it('adopts a pre-release database at version 18 with agterm_dupes', () => {
    const file = prereleaseDb(17, [AGTERM_DUPES, `INSERT INTO agterm_dupes (agterm_session_id, pane, session_id, seen_at) VALUES ('tab', 'left', 's1', 9)`], 18);
    const db = expectAdopted(file);
    expect(db.prepare('SELECT * FROM agterm_dupes').all()).toEqual([{ agterm_session_id: 'tab', pane: 'left', session_id: 's1', seen_at: 9 }]);
    expectReopenIsNoop(db, file);
  });

  it('adopts a pre-release database with pinned_at at 18 and agent_ref at 19', () => {
    for (const extra of [[MERGE_18, `UPDATE sessions SET pinned_at = 3`], [MERGE_18, MERGE_19, `UPDATE sessions SET pinned_at = 3`, `UPDATE tasks SET agent_ref = 'ref'`]]) {
      const file = prereleaseDb(17, extra, 17 + extra.filter((s) => s.startsWith('ALTER')).length);
      const db = expectAdopted(file);
      expect(db.prepare('SELECT pinned_at FROM sessions').get()).toEqual({ pinned_at: 3 });
      expect(db.prepare('SELECT agent_ref FROM tasks').get()).toEqual({ agent_ref: extra.includes(MERGE_19) ? 'ref' : null });
      expectReopenIsNoop(db, file);
    }
  });

  it('stops at the adopted version before the later migrations run', () => {
    const db = new Database(prereleaseDb(17));
    expect(adoptPrereleaseDb(db)).toBe(true);
    expect(version(db)).toBe(PRERELEASE_ADOPTED_VERSION);
    expect(columns(db, 'home_columns')).toEqual(['id', 'name', 'position', 'cwd', 'collapsed', 'created_at', 'hidden', 'fallback', 'paths']);
    expect(adoptPrereleaseDb(db)).toBe(false);
    db.close();
  });

  it('leaves an adopted database readable by the pre-release build', () => {
    const db = expectAdopted(prereleaseDb(17));
    expect(version(db)).toBeGreaterThanOrEqual(18);
    expect(db.prepare('SELECT id, name, position, cwd, collapsed FROM home_columns ORDER BY position, id').all()).toHaveLength(2);
    db.prepare(`INSERT INTO home_columns (name, position, cwd, created_at) VALUES ('Новая', 2, NULL, 1)`).run();
    db.prepare('UPDATE home_columns SET name = ?, cwd = ?, collapsed = ? WHERE id = ?').run('Core', '~/core', 0, 2);
    expect(db.prepare(`SELECT value FROM home_settings WHERE key = 'all_collapsed'`).get()).toEqual({ value: '1' });
    expect(db.prepare('SELECT kb_requested_at, kb_updated_at, issue_id FROM sessions').all()).toHaveLength(1);
    db.close();
  });

  it('gives a fresh database the whole schema in MIGRATIONS', () => {
    const db = openDb(':memory:');
    expect(version(db)).toBe(SCHEMA_VERSION);
    expect(columns(db, 'sessions')).toEqual(expect.arrayContaining(['issue_id', 'kb_requested_at', 'kb_updated_at', 'quiet_resume_at']));
    expect(columns(db, 'agterm_dupes')).toEqual(['agterm_session_id', 'pane', 'session_id', 'seen_at']);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'sessions_issue'`).get()).toEqual({ name: 'sessions_issue' });
    expect(columns(db, 'home_columns')).not.toContain('collapsed');
    const before = dump(db);
    migrate(db);
    expect(dump(db)).toEqual(before);
  });

  it('opens a database of the last pre-release version that already has the columns and the table of the last step', () => {
    const file = tmpFile();
    const old = new Database(file);
    old.pragma('foreign_keys = ON');
    migrate(old, ISSUE_STEP);
    // What the pre-release build added outside MIGRATIONS on every open.
    old.exec(`
      ALTER TABLE sessions ADD COLUMN issue_id TEXT;
      CREATE INDEX sessions_issue ON sessions(issue_id);
      ALTER TABLE sessions ADD COLUMN kb_requested_at INTEGER;
      ALTER TABLE sessions ADD COLUMN kb_updated_at INTEGER;
      ALTER TABLE sessions ADD COLUMN quiet_resume_at INTEGER;
      ${AGTERM_DUPES};
      INSERT INTO sessions (id, kind, agent, cwd, status, started_at, last_event_at, issue_id, kb_requested_at, kb_updated_at, quiet_resume_at) VALUES ('s1', 'claude', 'claude', '/w', 'idle', 1, 1, 'ABC-1', 5, 7, 9);
      INSERT INTO agterm_dupes (agterm_session_id, pane, session_id, seen_at) VALUES ('tab', 'left', 's1', 9);
    `);
    expect(version(old)).toBe(ISSUE_STEP);
    const schemaOf = (d: DB) => d.prepare(`SELECT type, name, sql FROM sqlite_master ORDER BY type, name`).all();
    const schema = schemaOf(old);
    migrate(old, ISSUE_STEP + 1);
    expect(schemaOf(old)).toEqual(schema);
    old.close();

    const db = openDb(file);
    expect(version(db)).toBe(SCHEMA_VERSION);
    expect(columns(db, 'backlog')).toContain('auto_run');
    expect(columns(db, 'launch_templates')).toContain('auto_run');
    expect(columns(db, 'messages')).toContain('origin');
    expect(db.prepare('SELECT id, issue_id, kb_requested_at, kb_updated_at, quiet_resume_at FROM sessions').all()).toEqual([{ id: 's1', issue_id: 'ABC-1', kb_requested_at: 5, kb_updated_at: 7, quiet_resume_at: 9 }]);
    expect(db.prepare('SELECT * FROM agterm_dupes').all()).toEqual([{ agterm_session_id: 'tab', pane: 'left', session_id: 's1', seen_at: 9 }]);
    expectReopenIsNoop(db, file);
  });

  it('gives a database one step behind, without those columns, the same schema as a fresh one', () => {
    const file = tmpFile();
    const old = new Database(file);
    migrate(old, ISSUE_STEP);
    expect(columns(old, 'sessions')).not.toContain('issue_id');
    old.close();
    const db = openDb(file);
    const fresh = openDb(':memory:');
    expect(dump(db)).toEqual(dump(fresh));
    expect(typeof MIGRATIONS[ISSUE_STEP]).toBe('function');
  });

  it('just migrates a database at version 18 that is not a pre-release one', () => {
    const file = tmpFile();
    const main = new Database(file);
    main.pragma('foreign_keys = ON');
    migrate(main, 18);
    expect(version(main)).toBe(18);
    main.prepare(`INSERT INTO home_columns (name, position, cwd, hidden, fallback, paths, created_at) VALUES ('Repo', 0, '~/repo', 1, 1, '["~/x/*"]', 1)`).run();
    main.prepare(`INSERT INTO home_settings (key, value) VALUES ('all_hidden', '1')`).run();
    expect(adoptPrereleaseDb(main)).toBe(false);
    main.close();

    const db = openDb(file);
    expect(version(db)).toBe(SCHEMA_VERSION);
    expect(columns(db, 'home_columns')).toEqual(['id', 'name', 'position', 'cwd', 'hidden', 'created_at', 'fallback', 'paths', 'pipeline']);
    expect(db.prepare('SELECT name, hidden, fallback, paths FROM home_columns').all()).toEqual([{ name: 'Repo', hidden: 1, fallback: 1, paths: '["~/x/*"]' }]);
    expect(db.prepare(`SELECT value FROM home_settings WHERE key = 'all_hidden'`).get()).toEqual({ value: '1' });
    expect(columns(db, 'sessions')).toEqual(expect.arrayContaining(['issue_id', 'kb_requested_at', 'kb_updated_at', 'pinned_at', 'edited_at']));
    expectReopenIsNoop(db, file);
  });
});
