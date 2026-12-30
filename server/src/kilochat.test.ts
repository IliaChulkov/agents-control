import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from './db.js';
import { KiloChat } from './kilochat.js';
import { setup } from '../test/helpers.js';

const DIR = '/w/agent-work';

function kiloDb() {
  const path = join(mkdtempSync(join(tmpdir(), 'agc-kilo-')), 'kilo.db');
  const k = new Database(path);
  k.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, time_created INTEGER NOT NULL);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
  `);
  let n = 0;
  const session = (id: string, at: number, directory = DIR, parent: string | null = null) =>
    k.prepare(`INSERT INTO session (id, parent_id, directory, time_created) VALUES (?, ?, ?, ?)`).run(id, parent, directory, at);
  const message = (sid: string, role: string, at: number, parts: Record<string, unknown>[], extra: Record<string, unknown> = {}) => {
    const mid = `msg_${String(++n).padStart(3, '0')}`;
    k.prepare(`INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)`).run(mid, sid, at, JSON.stringify({ role, ...extra }));
    parts.forEach((p, i) =>
      k.prepare(`INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)`).run(`prt_${mid}_${i}`, mid, sid, at + i, JSON.stringify(p)),
    );
  };
  return { path, session, message, close: () => k.close() };
}

function agcDb() {
  const db = openDb(':memory:');
  const card = (id: string, startedAt: number, endedAt: number | null = null, cwd = DIR, agent = 'kilo') =>
    db
      .prepare(`INSERT INTO sessions (id, kind, agent, cwd, status, unread, started_at, last_event_at, ended_at) VALUES (?, 'agterm', ?, ?, 'idle', 0, ?, ?, ?)`)
      .run(id, agent, cwd, startedAt, startedAt, endedAt);
  return { db, card };
}

describe('kilo chat', () => {
  it('drafts a handoff from the same Kilo history as the card', async () => {
    const k = kiloDb();
    k.session('ses_a', 1000);
    k.message('ses_a', 'user', 1200, [{ type: 'text', text: 'New task' }]);
    k.message('ses_a', 'assistant', 1300, [{ type: 'text', text: 'Plan' }]);
    k.close();
    const t = setup({ kiloDb: k.path, launch: { kilo: { enabled: true } } });
    t.db.prepare("INSERT INTO sessions (id, kind, agent, cwd, status, unread, started_at, last_event_at) VALUES ('a', 'agterm', 'kilo', ?, 'idle', 0, 1000, 1300)").run(DIR);
    const draft = await t.json('POST', '/api/cards/a/handoff-draft');
    expect(draft.body).toEqual({ task: 'New task\n\nPlan', generated: false });
  });

  it('turns kilo messages into chat items', () => {
    const k = kiloDb();
    k.session('ses_a', 1_000);
    k.message('ses_a', 'user', 1_000, [{ type: 'text', text: 'ответь: ок' }, { type: 'text', text: 'file body', synthetic: true }]);
    k.message('ses_a', 'assistant', 2_000, [
      { type: 'step-start' },
      { type: 'reasoning', text: 'thinking' },
      { type: 'tool', tool: 'bash', state: { status: 'completed' } },
      { type: 'tool', tool: 'read' },
      { type: 'tool', tool: 'bash' },
      { type: 'text', text: '\n\nок' },
      { type: 'text', text: '   ' },
      { type: 'step-finish' },
    ]);
    k.message('ses_a', 'user', 3_000, [{ type: 'text', text: 'еще' }]);
    k.message('ses_a', 'user', 3_100, [{ type: 'compaction', auto: true }]);
    k.message('ses_a', 'assistant', 3_200, [{ type: 'text', text: '## Objective ...' }], { agent: 'compaction', summary: true });
    k.message('ses_a', 'user', 3_300, [{ type: 'text', text: 'еще', synthetic: true }]);
    k.message('ses_a', 'assistant', 3_400, [{ type: 'text', text: 'Зеленый' }]);
    k.close();
    const a = agcDb();
    a.card('agterm:T1:left', 5_000);
    const chat = new KiloChat(a.db, k.path);
    expect(chat.sessionFor({ id: 'agterm:T1:left', cwd: DIR })).toBe('ses_a');
    const page = chat.read({ id: 'agterm:T1:left', cwd: DIR }, {});
    expect(page.total).toBe(6);
    expect(page.items).toMatchObject([
      { i: 0, kind: 'user', text: 'ответь: ок' },
      { i: 1, kind: 'tools', tools: [{ name: 'bash', count: 2 }, { name: 'read', count: 1 }] },
      { i: 2, kind: 'assistant', text: 'ок' },
      { i: 3, kind: 'user', text: 'еще' },
      { i: 4, kind: 'note', text: 'Контекст сжат' },
      { i: 5, kind: 'assistant', text: 'Зеленый' },
    ]);
    expect(chat.read({ id: 'agterm:T1:left', cwd: DIR }, { from: 4 }).items.map((x) => x.i)).toEqual([4, 5]);
    expect(chat.read({ id: 'agterm:T1:left', cwd: DIR }, { before: 2, limit: 1 }).items.map((x) => x.i)).toEqual([1]);
  });

  it('matches kilo cards in one folder to sessions by start order', () => {
    const k = kiloDb();
    k.session('ses_old', 0);
    k.session('ses_first', 100_000);
    k.session('ses_child', 101_000, DIR, 'ses_first');
    k.session('ses_other_dir', 102_000, '/w/elsewhere');
    k.session('ses_second', 160_000);
    k.close();
    const a = agcDb();
    a.card('agterm:A:left', 110_000, 150_000);
    a.card('agterm:B:left', 155_000);
    a.card('agterm:C:left', 170_000);
    a.card('claude-x', 100_000, null, DIR, 'claude');
    const chat = new KiloChat(a.db, k.path);
    expect(chat.sessionFor({ id: 'agterm:A:left', cwd: DIR })).toBe('ses_first');
    expect(chat.sessionFor({ id: 'agterm:B:left', cwd: DIR })).toBe('ses_second');
    expect(chat.sessionFor({ id: 'agterm:C:left', cwd: DIR })).toBeNull();
    expect(chat.sessionFor({ id: 'claude-x', cwd: DIR })).toBeNull();
    expect(chat.read({ id: 'agterm:C:left', cwd: DIR }, {})).toEqual({ items: [], total: 0 });
  });

  it('reads nothing while kilo is off', () => {
    const k = kiloDb();
    k.session('ses_a', 1_000);
    k.close();
    const a = agcDb();
    a.card('agterm:A:left', 1_000);
    const chat = new KiloChat(a.db, k.path, false);
    expect(chat.sessionFor({ id: 'agterm:A:left', cwd: DIR })).toBeNull();
    expect(chat.read({ id: 'agterm:A:left', cwd: DIR }, {})).toEqual({ items: [], total: 0 });
  });

  it('returns an empty chat when kilo is not installed', () => {
    const a = agcDb();
    a.card('agterm:A:left', 1_000);
    const chat = new KiloChat(a.db, '/nonexistent/kilo.db');
    expect(chat.read({ id: 'agterm:A:left', cwd: DIR }, {})).toEqual({ items: [], total: 0 });
  });
});
