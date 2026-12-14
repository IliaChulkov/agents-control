import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardDetail, CardTerminal } from '../../shared/types.js';
import { createApp } from './app.js';
import { setup } from '../test/helpers.js';

const TAB = 'TAB-1';
const HEADERS = { 'X-Agterm-Session': TAB, 'X-Agterm-Pane': 'left' };

async function card(dir: string) {
  const t = setup({ home: dir });
  t.agterm.tabs.set(TAB, 'cc repo');
  await t.req('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: dir, hook_event_name: 'SessionStart' }, HEADERS);
  // A session that ends without a prompt is dropped with its card: give it one.
  await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 's1', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'почини тесты' }, HEADERS);
  return t;
}

describe('card terminal', () => {
  it('opens a shell tab next to the agent, runs commands, reads the screen and closes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-term-'));
    const t = await card(dir);

    const opened = await t.json<CardTerminal>('POST', '/api/cards/s1/terminal');
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ cwd: dir, alive: true });
    expect(t.agterm.created).toEqual([{ cwd: dir, name: expect.stringMatching(/^term /), after: TAB }]);
    expect((await t.json<CardTerminal>('POST', '/api/cards/s1/terminal')).status).toBe(200);
    expect(t.agterm.created).toHaveLength(1);
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.terminal).toMatchObject({ alive: true });

    expect((await t.json('POST', '/api/cards/s1/terminal/run', { text: 'ls -la' })).status).toBe(204);
    expect(t.agterm.sent.at(-1)).toEqual({ target: 'NEW-1', pane: null, text: 'ls -la' });
    expect((await t.json('POST', '/api/cards/s1/terminal/run', { text: '  ' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/s1/terminal/interrupt')).status).toBe(204);
    expect(t.agterm.keyed.at(-1)).toEqual({ target: 'NEW-1', pane: null, steps: ['\x03'] });

    t.agterm.screens.set('NEW-1', '$ ls\nfile.txt   \n\n\n');
    expect((await t.json('GET', '/api/cards/s1/terminal/screen')).body).toEqual({ text: '$ ls\nfile.txt' });

    expect((await t.req('DELETE', '/api/cards/s1/terminal')).status).toBe(204);
    expect(t.agterm.closed).toEqual(['NEW-1']);
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.terminal).toBeNull();
    expect((await t.json('POST', '/api/cards/s1/terminal/run', { text: 'ls' })).status).toBe(409);
  });

  it('closes the terminal when the session ends and forgets a tab closed by hand', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-term-'));
    const t = await card(dir);
    const both = await Promise.all([t.json('POST', '/api/cards/s1/terminal'), t.json('POST', '/api/cards/s1/terminal')]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(t.agterm.created).toHaveLength(1);
    const stale = { tabs: new Map([[TAB, { id: TAB, name: 'cc repo', cwd: dir, foreground: 'claude' }]]), panes: [] };
    t.services.terminals.sync(stale);
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.terminal).toMatchObject({ alive: true });
    t.db.prepare('UPDATE terminals SET created_at = created_at - 60000').run();
    t.services.terminals.sync(stale);
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.terminal).toBeNull();
    expect(t.agterm.closed).toEqual([]);

    await t.json('POST', '/api/cards/s1/terminal');
    await t.req('POST', '/api/hooks/SessionEnd', { session_id: 's1', cwd: dir, hook_event_name: 'SessionEnd' }, HEADERS);
    await new Promise((r) => setTimeout(r, 40));
    expect(t.agterm.closed).toEqual(['NEW-2']);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM terminals').get()).toEqual({ n: 0 });
    expect((await t.json('POST', '/api/cards/s1/terminal')).status).toBe(409);
  });

  it('hands the terminal to the next session of the same tab after /clear', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-term-'));
    const t = await card(dir);
    await t.json('POST', '/api/cards/s1/terminal');
    await t.req('POST', '/api/hooks/SessionEnd', { session_id: 's1', cwd: dir, hook_event_name: 'SessionEnd', reason: 'clear' }, HEADERS);
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 's2', cwd: dir, hook_event_name: 'SessionStart', source: 'clear' }, HEADERS);
    await new Promise((r) => setTimeout(r, 40));
    expect(t.agterm.closed).toEqual([]);
    expect((await t.json<CardDetail>('GET', '/api/cards/s2')).body.terminal).toMatchObject({ alive: true });
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.terminal).toBeNull();
  });

  it('is local only: the remote domain gets 403', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-term-'));
    const t = await card(dir);
    const app = createApp(t.services, { version: 'test', dataDir: '/tmp/agc-test', webDist: '/nonexistent', remote: { url: 'https://agents.example.com', name: 'mbp', color: null } });
    const remote = (method: string, path: string) => app.fetch(new Request(`http://127.0.0.1${path}`, { method, headers: { host: 'agents.example.com', origin: 'https://agents.example.com' } }));
    expect((await remote('POST', '/api/cards/s1/terminal')).status).toBe(403);
    expect((await remote('GET', '/api/cards/s1/terminal/screen')).status).toBe(403);
    expect((await remote('GET', '/api/cards/s1')).status).toBe(200);
    expect(t.agterm.created).toEqual([]);
  });
});
