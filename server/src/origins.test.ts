import { describe, expect, it } from 'vitest';
import type { ChatItem, MessageOrigin } from '../../shared/types.js';
import { openDb } from './db.js';
import { markOrigins } from './origins.js';

const origin: MessageOrigin = { kind: 'child', sessionId: 'c1', task: 'S1', title: 'Implementation in JetProfile', tab: 'impl 2' };

describe('markOrigins', () => {
  it('finds the sender of a prompt that Claude Code split into typed text and a paste', () => {
    const db = openDb(':memory:');
    const sent = '[agents-control] подзадача S1 "Implementation in JetProfile" спрашивает: что делать с .idea файлами?';
    db.prepare('INSERT INTO messages (session_id, text, delivered, created_at, origin) VALUES (?, ?, 1, 1, ?)').run('p1', sent, JSON.stringify(origin));
    db.prepare('INSERT INTO messages (session_id, text, delivered, created_at) VALUES (?, ?, 1, 2)').run('p1', 'мой вопрос');
    const split = '[agents-control] подзадача S1 "Implementation in JetPr\n\n<pasted_content id="e9e6">\nofile" спрашивает: что делать с .idea файлами?\n</pasted_content id="e9e6">\n';
    const items: ChatItem[] = [
      { i: 0, kind: 'user', text: split, ts: null },
      { i: 1, kind: 'user', text: 'мой вопрос', ts: null },
      { i: 2, kind: 'user', text: 'набрал в терминале', ts: null },
    ];
    const page = markOrigins(db, 'p1', { items, total: 3 });
    expect(page.items[0]).toMatchObject({ text: sent, from: origin });
    expect(page.items[1]).not.toHaveProperty('from');
    expect(page.items[2]).not.toHaveProperty('from');
  });
});
