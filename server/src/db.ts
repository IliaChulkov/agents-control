import { chmodSync, closeSync, openSync } from 'node:fs';
import Database from 'better-sqlite3';

export type DB = Database.Database;

/** A schema step: SQL, or a function for a step that must look at the schema first. */
export type Migration = string | ((db: DB) => void);

export const MIGRATIONS: Migration[] = [
  `
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    agent TEXT NOT NULL,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    cwd TEXT NOT NULL DEFAULT '',
    agterm_session_id TEXT,
    agterm_pane TEXT,
    agterm_pane_id TEXT,
    agterm_tab_name TEXT,
    agterm_status TEXT,
    transcript_path TEXT,
    title TEXT,
    status TEXT NOT NULL,
    waiting_reason TEXT,
    last_message TEXT,
    unread INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    last_event_at INTEGER NOT NULL,
    ended_at INTEGER
  );
  CREATE INDEX sessions_agterm ON sessions(agterm_session_id, agterm_pane);
  CREATE INDEX sessions_project ON sessions(project_id);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    session_id TEXT,
    type TEXT NOT NULL,
    payload TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX events_created ON events(created_at);
  CREATE INDEX events_session ON events(session_id);
  CREATE TABLE task_boards (
    project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    target_branch TEXT,
    base TEXT NOT NULL DEFAULT 'master',
    repo TEXT,
    later TEXT NOT NULL DEFAULT '[]',
    rejected TEXT NOT NULL DEFAULT '[]',
    notes TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    ext_id TEXT NOT NULL,
    title TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'todo',
    branch TEXT,
    browser TEXT,
    browser_note TEXT,
    ag_review TEXT,
    review_note TEXT,
    agent TEXT,
    note TEXT,
    session_id TEXT,
    position INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (project_id, ext_id)
  );
  CREATE TABLE votes (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    config TEXT NOT NULL,
    answer TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    answered_at INTEGER
  );
  CREATE INDEX votes_session ON votes(session_id);
  CREATE INDEX votes_project ON votes(project_id);
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    text TEXT NOT NULL,
    delivered INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_session ON messages(session_id);
  `,
  `
  ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;
  ALTER TABLE sessions ADD COLUMN role TEXT;
  ALTER TABLE sessions ADD COLUMN task_ext_id TEXT;
  ALTER TABLE sessions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN stage TEXT NOT NULL DEFAULT 'working';
  ALTER TABLE sessions ADD COLUMN stage_override TEXT;
  ALTER TABLE sessions ADD COLUMN stage_source TEXT;
  ALTER TABLE sessions ADD COLUMN stage_set_at INTEGER;
  ALTER TABLE sessions ADD COLUMN summary TEXT;
  ALTER TABLE sessions ADD COLUMN summary_title TEXT;
  ALTER TABLE sessions ADD COLUMN summary_source TEXT;
  ALTER TABLE sessions ADD COLUMN summary_at INTEGER;
  ALTER TABLE sessions ADD COLUMN agent_title TEXT;
  ALTER TABLE sessions ADD COLUMN session_title TEXT;
  ALTER TABLE sessions ADD COLUMN seen_at INTEGER;
  ALTER TABLE sessions ADD COLUMN last_stop_at INTEGER;
  ALTER TABLE sessions ADD COLUMN branch TEXT;
  ALTER TABLE sessions ADD COLUMN transcript_size_at_summary INTEGER;
  CREATE INDEX sessions_parent ON sessions(parent_session_id);

  UPDATE tasks SET session_id = NULL
    WHERE session_id IS NOT NULL AND id NOT IN (SELECT MAX(id) FROM tasks WHERE session_id IS NOT NULL GROUP BY session_id, ext_id);
  CREATE TABLE tasks_v2 (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    ext_id TEXT NOT NULL,
    title TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'todo',
    branch TEXT,
    browser TEXT,
    browser_note TEXT,
    ag_review TEXT,
    review_note TEXT,
    agent TEXT,
    note TEXT,
    session_id TEXT,
    position INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO tasks_v2 SELECT id, project_id, ext_id, title, state, branch, browser, browser_note, ag_review, review_note, agent, note, session_id, position, updated_at FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE tasks_v2 RENAME TO tasks;
  CREATE UNIQUE INDEX tasks_owner_ext ON tasks(session_id, ext_id);
  CREATE INDEX tasks_project ON tasks(project_id);

  CREATE TABLE card_boards (
    session_id TEXT PRIMARY KEY,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    target_branch TEXT,
    base TEXT NOT NULL DEFAULT 'master',
    repo TEXT,
    later TEXT NOT NULL DEFAULT '[]',
    rejected TEXT NOT NULL DEFAULT '[]',
    notes TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE agterm_children (
    agterm_session_id TEXT NOT NULL,
    pane TEXT NOT NULL,
    parent_session_id TEXT NOT NULL,
    role TEXT,
    task_ext_id TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (agterm_session_id, pane)
  );
  `,
  `
  ALTER TABLE sessions ADD COLUMN last_message_at INTEGER;
  UPDATE sessions SET last_message_at = last_event_at WHERE last_message IS NOT NULL;
  `,
  `
  ALTER TABLE sessions ADD COLUMN summary_emoji TEXT;
  ALTER TABLE sessions ADD COLUMN agent_emoji TEXT;
  `,
  `
  ALTER TABLE sessions ADD COLUMN context_tokens INTEGER;
  ALTER TABLE sessions ADD COLUMN context_model TEXT;
  ALTER TABLE sessions ADD COLUMN context_at INTEGER;
  `,
  `
  ALTER TABLE tasks ADD COLUMN autoclose INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN agterm_session_id TEXT;
  `,
  `
  ALTER TABLE sessions ADD COLUMN compacting_at INTEGER;
  `,
  `
  ALTER TABLE messages ADD COLUMN images TEXT;
  `,
  `
  ALTER TABLE sessions ADD COLUMN last_prompt TEXT;
  ALTER TABLE sessions ADD COLUMN last_prompt_at INTEGER;
  ALTER TABLE sessions ADD COLUMN step TEXT;
  ALTER TABLE sessions ADD COLUMN step_at INTEGER;
  `,
  `
  ALTER TABLE sessions ADD COLUMN last_question TEXT;
  `,
  `
  ALTER TABLE sessions ADD COLUMN user_title TEXT;
  `,
  `SELECT 1;`,
  `
  ALTER TABLE sessions ADD COLUMN pinned_at INTEGER;
  `,
  `
  ALTER TABLE tasks ADD COLUMN agent_ref TEXT;
  `,
  `
  CREATE TABLE home_columns (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    cwd TEXT,
    hidden INTEGER NOT NULL DEFAULT 0,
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
  ALTER TABLE home_columns ADD COLUMN fallback INTEGER NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE home_columns ADD COLUMN paths TEXT;
  `,
  `
  ALTER TABLE sessions ADD COLUMN edited_at INTEGER;
  ALTER TABLE sessions ADD COLUMN pipeline TEXT;
  ALTER TABLE sessions ADD COLUMN loop_text TEXT;
  ALTER TABLE sessions ADD COLUMN loop_count INTEGER;
  ALTER TABLE home_columns ADD COLUMN pipeline TEXT;
  CREATE TABLE launch_templates (
    id INTEGER PRIMARY KEY,
    column_id INTEGER REFERENCES home_columns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL DEFAULT '',
    agent TEXT,
    model TEXT,
    effort TEXT,
    worktree INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE backlog (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL DEFAULT '',
    cwd TEXT NOT NULL,
    project_path TEXT,
    source_session_id TEXT,
    state TEXT NOT NULL DEFAULT 'open',
    card_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE shots (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    task_ext_id TEXT,
    label TEXT NOT NULL,
    phase TEXT NOT NULL,
    file TEXT NOT NULL,
    mime TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX shots_card ON shots (card_id);
  `,
  `
  CREATE TABLE child_questions (
    id TEXT PRIMARY KEY,
    child_session_id TEXT NOT NULL,
    parent_session_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    task_ext_id TEXT,
    text TEXT NOT NULL,
    options TEXT,
    state TEXT NOT NULL,
    note TEXT,
    answer TEXT,
    answered_by TEXT,
    created_at INTEGER NOT NULL,
    escalated_at INTEGER,
    answered_at INTEGER
  );
  CREATE INDEX child_questions_card ON child_questions (card_id, state);
  CREATE INDEX child_questions_parent ON child_questions (parent_session_id, state);
  `,
  createReviewTables,
  `
  CREATE TABLE artifacts (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    session_id TEXT,
    key TEXT NOT NULL,
    path TEXT,
    url TEXT,
    title TEXT,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (card_id, key)
  );
  `,
  (db) => {
    if (columnsOf(db, 'terminals').has('card_id')) {
      if (!columnsOf(db, 'review_rounds').size) createReviewTables(db);
      addColumn(db, 'terminals', 'agent_tab', 'TEXT');
      return;
    }
    db.exec(`
      CREATE TABLE terminals (
        card_id TEXT PRIMARY KEY,
        agterm_session_id TEXT NOT NULL,
        cwd TEXT NOT NULL,
        agent_tab TEXT,
        created_at INTEGER NOT NULL
      );
    `);
  },
  // Issue of a session, the knowledge base marker, the quiet resume time and the table of duplicate agterm panes.
  // A database written by a pre-release build already has some of them, so every part is added only when it is missing.
  (db) => {
    addColumn(db, 'sessions', 'issue_id', 'TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS sessions_issue ON sessions(issue_id)');
    addColumn(db, 'sessions', 'kb_requested_at', 'INTEGER');
    addColumn(db, 'sessions', 'kb_updated_at', 'INTEGER');
    addColumn(db, 'sessions', 'quiet_resume_at', 'INTEGER');
    db.exec(`
      CREATE TABLE IF NOT EXISTS agterm_dupes (
        agterm_session_id TEXT NOT NULL,
        pane TEXT NOT NULL,
        session_id TEXT NOT NULL,
        seen_at INTEGER NOT NULL,
        PRIMARY KEY (agterm_session_id, pane)
      )
    `);
  },
  // Who sent a message the board typed into a tab, when it was another session (a subtask question, a parent answer).
  (db) => {
    addColumn(db, 'messages', 'origin', 'TEXT');
  },
  // Subtask questions sent before the origin column get it back: a question and its message to the parent share created_at.
  (db) => {
    db.exec(`
      UPDATE messages SET origin = (
        SELECT json_object(
          'kind', 'child',
          'sessionId', q.child_session_id,
          'task', q.task_ext_id,
          'title', (SELECT t.title FROM tasks t WHERE t.session_id = q.parent_session_id AND t.ext_id = q.task_ext_id),
          'tab', (SELECT s.agterm_tab_name FROM sessions s WHERE s.id = q.child_session_id)
        )
        FROM child_questions q WHERE q.parent_session_id = messages.session_id AND q.created_at = messages.created_at
        LIMIT 1
      )
      WHERE origin IS NULL AND EXISTS (
        SELECT 1 FROM child_questions q WHERE q.parent_session_id = messages.session_id AND q.created_at = messages.created_at
      )
    `);
  },
  (db) => {
    addColumn(db, 'launch_templates', 'auto_run', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'backlog', 'auto_run', 'INTEGER NOT NULL DEFAULT 0');
  },
  (db) => {
    addColumn(db, 'sessions', 'context_window', 'INTEGER');
    addColumn(db, 'sessions', 'context_compacted_at', 'INTEGER');
  },
  `CREATE TABLE agent_tabs (
    id TEXT PRIMARY KEY,
    seen INTEGER NOT NULL DEFAULT 0
  )`,
  (db) => {
    addColumn(db, 'review_rounds', 'project_checkout', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'review_threads', 'project_checkout', 'INTEGER NOT NULL DEFAULT 0');
  },
  `
  ALTER TABLE votes ADD COLUMN attention_at INTEGER;
  UPDATE votes SET attention_at = created_at WHERE status = 'open';
  `,
  `
  CREATE TABLE message_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    images TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'waiting',
    error TEXT,
    after_stop INTEGER NOT NULL,
    tab TEXT NOT NULL,
    thread TEXT
  );
  CREATE INDEX message_queue_session ON message_queue(session_id, position);
  `,
  `
  ALTER TABLE message_queue ADD COLUMN after_prompt INTEGER;
  ALTER TABLE message_queue ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
  `,
];

function createReviewTables(db: DB): void {
  db.exec(`
  CREATE TABLE review_rounds (
    id INTEGER PRIMARY KEY,
    card_id TEXT NOT NULL,
    n INTEGER NOT NULL,
    note TEXT,
    rev TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (card_id, n)
  );
  CREATE TABLE review_threads (
    id INTEGER PRIMARY KEY,
    card_id TEXT NOT NULL,
    round_id INTEGER REFERENCES review_rounds(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    n INTEGER NOT NULL,
    path TEXT NOT NULL,
    line INTEGER,
    from_line INTEGER,
    side TEXT NOT NULL,
    code TEXT,
    suggestion TEXT,
    text TEXT NOT NULL,
    snapshot TEXT,
    closed_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX review_threads_card ON review_threads (card_id, kind);
  CREATE INDEX review_threads_round ON review_threads (round_id);
  CREATE TABLE review_replies (
    id INTEGER PRIMARY KEY,
    thread_id INTEGER NOT NULL REFERENCES review_threads(id) ON DELETE CASCADE,
    author TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX review_replies_thread ON review_replies (thread_id);
  `);
}

export const EVENTS_TTL_MS = 7 * 24 * 3600 * 1000;

/** Mode 0600 on the file. `create` makes an empty one first, so it never exists with a wider mode. Errors are ignored. */
function privateFile(path: string, create: boolean): void {
  try {
    if (create) closeSync(openSync(path, 'a', 0o600));
    chmodSync(path, 0o600);
  } catch {
    // A read-only or foreign file: SQLite reports what matters when it opens it.
  }
}

export function openDb(path: string): DB {
  // The database holds prompts and answers: only the owner reads it. SQLite gives -wal and -shm the mode of the main file.
  if (path !== ':memory:') privateFile(path, true);
  const db = new Database(path);
  if (path !== ':memory:') {
    db.pragma('journal_mode = WAL');
    for (const suffix of ['-wal', '-shm']) privateFile(path + suffix, false);
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  adoptPrereleaseDb(db);
  migrate(db);
  return db;
}

function columnsOf(db: DB, table: string): Set<string> {
  return new Set((db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name));
}

function addColumn(db: DB, table: string, column: string, type: string): boolean {
  if (columnsOf(db, table).has(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  return true;
}

/** Version a pre-release database gets after adoption: MIGRATIONS up to the `paths` column of home_columns. */
export const PRERELEASE_ADOPTED_VERSION = 18;

/**
 * Adopts a database written by a pre-release build. Such a build numbered its migrations differently after 13:
 * its home_columns has `collapsed` and lacks `hidden`, whatever its user_version says (17, 18 or 19).
 * The database gets the columns of MIGRATIONS 14-18 it lacks and their user_version, so migrate() goes on from 19.
 * `collapsed` and the `all_collapsed` setting stay, so the pre-release build can still open the database.
 */
export function adoptPrereleaseDb(db: DB): boolean {
  const home = columnsOf(db, 'home_columns');
  if (!home.has('collapsed') || home.has('hidden')) return false;
  db.transaction(() => {
    addColumn(db, 'sessions', 'pinned_at', 'INTEGER');
    addColumn(db, 'tasks', 'agent_ref', 'TEXT');
    addColumn(db, 'home_columns', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE home_columns SET hidden = collapsed');
    addColumn(db, 'home_columns', 'fallback', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'home_columns', 'paths', 'TEXT');
    db.exec(`INSERT OR IGNORE INTO home_settings (key, value) SELECT 'all_hidden', value FROM home_settings WHERE key = 'all_collapsed'`);
    db.pragma(`user_version = ${PRERELEASE_ADOPTED_VERSION}`);
  })();
  return true;
}

export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(db: DB, upTo = MIGRATIONS.length): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < Math.min(upTo, MIGRATIONS.length); v++) {
    db.transaction(() => {
      const step = MIGRATIONS[v];
      if (typeof step === 'string') db.exec(step);
      else step(db);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

export function pruneEvents(db: DB, now = Date.now()): number {
  return db.prepare('DELETE FROM events WHERE created_at < ?').run(now - EVENTS_TTL_MS).changes;
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (value == null) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
