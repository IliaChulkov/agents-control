import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setup, tick } from '../test/helpers.js';
import Database from 'better-sqlite3';
import { SCHEMA_VERSION, migrate, openDb, pruneEvents } from './db.js';
import { findEditor, hasWinc, loadConfig } from './config.js';
import { editorLabel, openDirArgs } from './cards.js';

describe('app', () => {
  it('health', async () => {
    const t = setup();
    const res = await t.json('GET', '/api/health');
    expect(res.body).toEqual({ ok: true, version: 'test', agterm: true, pid: process.pid, dataDir: '/tmp/agc-test', editor: null, winc: hasWinc(), voice: false, speech: false, magicTitle: false });
    t.agterm.running = false;
    expect((await t.json('GET', '/api/health')).body.agterm).toBe(false);
    expect((await setup({ editor: 'Cursor' }).json('GET', '/api/health')).body.editor).toBe('Cursor');
    expect((await setup({ editor: 'Visual Studio Code' }).json('GET', '/api/health')).body.editor).toBe('VS Code');
    expect((await setup({ editor: 'IntelliJ IDEA Ultimate' }).json('GET', '/api/health')).body.editor).toBe('IDEA');
  });

  it('labels editors', () => {
    expect(editorLabel('IntelliJ IDEA')).toBe('IDEA');
    expect(editorLabel('IntelliJ IDEA Ultimate')).toBe('IDEA');
    expect(editorLabel('IntelliJ IDEA CE')).toBe('IDEA');
    expect(editorLabel('Visual Studio Code')).toBe('VS Code');
    expect(editorLabel(' visual studio code ')).toBe('VS Code');
    expect(editorLabel('IntelliJ IDEAL')).toBe('IntelliJ IDEAL');
    expect(editorLabel('WebStorm')).toBe('WebStorm');
    expect(editorLabel('PyCharm CE')).toBe('PyCharm');
    expect(editorLabel(null)).toBeNull();
  });

  it('opens the folder in the editor, or with a plain open (Finder) when there is no editor', () => {
    expect(openDirArgs('WebStorm', 'code', '/w/repo')).toEqual(['-a', 'WebStorm', '/w/repo']);
    expect(openDirArgs('WebStorm', 'finder', '/w/repo')).toEqual(['/w/repo']);
    expect(openDirArgs(null, 'code', '/w/repo')).toEqual(['/w/repo']);
    expect(openDirArgs('Visual Studio Code', 'winc', '/w/my repo')).toEqual(['-a', 'Winc', '/w/my repo']);
    expect(openDirArgs(null, 'winc', '/w/repo')).toEqual(['-a', 'Winc', '/w/repo']);
  });

  it('detects Winc separately from the default editor', () => {
    const dirs = ['/Applications', '/Users/me/Applications'];
    expect(hasWinc(dirs, () => false)).toBe(false);
    expect(hasWinc(dirs, (p) => p === '/Applications/winc.app')).toBe(true);
    expect(hasWinc(dirs, (p) => p === '/Users/me/Applications/Winc.app')).toBe(true);
    expect(findEditor(dirs, (p) => p === '/Applications/winc.app')).toBeNull();
  });

  it('picks the first installed editor: the JetBrains IDEs, then VS Code, Cursor, Zed, Sublime Text; none when nothing is installed', () => {
    const found = (paths: string[]) => (p: string) => paths.includes(p);
    const dirs = ['/Applications', '/Users/me/Applications'];
    expect(findEditor(dirs, found([]))).toBeNull();
    expect(findEditor(dirs, found(['/Applications/Sublime Text.app', '/Applications/Zed.app']))).toBe('Zed');
    expect(findEditor(dirs, found(['/Applications/Cursor.app', '/Users/me/Applications/Visual Studio Code.app']))).toBe('Visual Studio Code');
    expect(findEditor(dirs, found(['/Applications/Visual Studio Code.app', '/Users/me/Applications/WebStorm.app']))).toBe('WebStorm');
    expect(findEditor(dirs, found(['/Applications/Fleet.app', '/Applications/RustRover.app', '/Applications/PyCharm.app']))).toBe('PyCharm');
    expect(findEditor(dirs, found(['/Applications/WebStorm.app', '/Applications/IntelliJ IDEA CE.app']))).toBe('IntelliJ IDEA CE');
    expect(findEditor(dirs, found(['/Applications/IntelliJ IDEA CE.app']))).toBe('IntelliJ IDEA CE');
    expect(findEditor(dirs, found(['/Applications/IntelliJ IDEA.app', '/Users/me/Applications/IntelliJ IDEA Ultimate.app']))).toBe('IntelliJ IDEA Ultimate');
    expect(findEditor(dirs, found(['/Users/me/Applications/IntelliJ IDEA.app', '/Applications/IntelliJ IDEA CE.app']))).toBe('IntelliJ IDEA');
  });

  it('reads editor and launch from config.json', () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-cfg-'));
    expect(loadConfig({ AGC_HOME: home }).editor).toBe(findEditor());
    writeFileSync(join(home, 'config.json'), JSON.stringify({ editor: ' Cursor ', launch: { claude: { models: ['claude-x'] } } }));
    const config = loadConfig({ AGC_HOME: home });
    expect(config.editor).toBe('Cursor');
    expect(config.summarizer).toEqual({ enabled: true, claudeModel: 'haiku', codexModel: 'gpt-6-luna', renameSession: true });
    expect(config.launch.claude?.models).toEqual([{ id: 'claude-x', label: 'claude-x' }]);
  });

  it('unknown api routes return json 404', async () => {
    const t = setup();
    const res = await t.json('GET', '/api/nope');
    expect(res).toEqual({ status: 404, body: { error: 'not found' } });
  });

  it('stream sends hello, events and heartbeats, and unsubscribes on abort', async () => {
    const t = setup();
    const ac = new AbortController();
    const res = await t.app.request('/api/stream', { signal: ac.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    };
    await readUntil('"hello"');
    expect(t.services.bus.listenerCount()).toBe(1);
    t.services.bus.emit({ type: 'task.updated', projectId: 5 });
    await readUntil('task.updated');
    expect(text).toContain('data: {"type":"task.updated","projectId":5}');
    await readUntil('event: ping\ndata:\n\n');
    ac.abort();
    await reader.cancel().catch(() => undefined);
    for (let i = 0; i < 20 && t.services.bus.listenerCount() > 0; i++) await tick(10);
    expect(t.services.bus.listenerCount()).toBe(0);
  });

  it('serves web/dist with SPA fallback, or a hint when not built', async () => {
    const missing = setup();
    const hint = await missing.req('GET', '/');
    expect(await hint.text()).toContain('frontend is not built');

    const dist = mkdtempSync(join(tmpdir(), 'agc-dist-'));
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>agc</title>');
    writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
    const t = setup({ webDist: dist });
    const index = await t.req('GET', '/');
    expect(index.headers.get('content-type')).toContain('text/html');
    expect(await index.text()).toContain('<title>agc</title>');
    const asset = await t.req('GET', '/assets/app.js');
    expect(asset.headers.get('content-type')).toContain('javascript');
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect(await (await t.req('GET', '/sessions/abc')).text()).toContain('<title>agc</title>');
    expect(await (await t.req('GET', '/votes/xyz')).text()).toContain('<title>agc</title>');
    expect((await t.req('GET', '/assets/missing.js')).status).toBe(404);
    expect(await (await t.req('GET', '/..%2f..%2fetc%2fpasswd')).text()).toContain('<title>agc</title>');
  });
});

describe('db', () => {
  it('migrates idempotently and prunes old events', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-db-'));
    const db = openDb(join(dir, 'agents.db'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    const now = Date.now();
    db.prepare('INSERT INTO events (session_id, type, created_at) VALUES (?, ?, ?)').run('s', 'old', now - 8 * 24 * 3600 * 1000);
    db.prepare('INSERT INTO events (session_id, type, created_at) VALUES (?, ?, ?)').run('s', 'new', now);
    expect(pruneEvents(db, now)).toBe(1);
    expect(db.prepare('SELECT type FROM events').all()).toEqual([{ type: 'new' }]);
    db.close();
  });

  it('migrates v1 data to v2 keeping sessions, votes and tasks', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db, 1);
    expect(db.pragma('user_version', { simple: true })).toBe(1);
    const now = Date.now();
    db.prepare(`INSERT INTO projects (id, path, name, created_at) VALUES (1, '/w/repo', 'repo', ?)`).run(now);
    db.prepare(`INSERT INTO sessions (id, kind, agent, project_id, cwd, title, status, unread, started_at, last_event_at) VALUES ('s1', 'claude', 'claude', 1, '/w/repo', 'old', 'idle', 2, ?, ?)`).run(now, now);
    db.prepare(`INSERT INTO votes (id, session_id, project_id, title, config, status, created_at) VALUES ('v1', 's1', 1, 't', '{}', 'open', ?)`).run(now);
    const insertTask = db.prepare(`INSERT INTO tasks (project_id, ext_id, title, state, session_id, position, updated_at) VALUES (1, ?, ?, 'todo', ?, ?, ?)`);
    insertTask.run('A', 'legacy', null, 0, now);
    insertTask.run('B', 'owned', 's1', 1, now);
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(db.prepare(`SELECT id, title, unread, stage, hidden, parent_session_id FROM sessions`).all()).toEqual([
      { id: 's1', title: 'old', unread: 2, stage: 'working', hidden: 0, parent_session_id: null },
    ]);
    expect(db.prepare(`SELECT ext_id, session_id FROM tasks ORDER BY position`).all()).toEqual([
      { ext_id: 'A', session_id: null },
      { ext_id: 'B', session_id: 's1' },
    ]);
    expect(db.prepare(`SELECT id, attention_at FROM votes`).all()).toEqual([{ id: 'v1', attention_at: now }]);
    db.prepare(`INSERT INTO tasks (project_id, ext_id, title, state, session_id, position, updated_at) VALUES (1, 'B', 'other card', 'todo', 's2', 0, ?)`).run(now);
    expect(() => db.prepare(`INSERT INTO tasks (project_id, ext_id, title, state, session_id, position, updated_at) VALUES (1, 'B', 'dupe', 'todo', 's1', 0, ?)`).run(now)).toThrow();
    db.close();
  });
});
