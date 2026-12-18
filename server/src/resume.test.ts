import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Card, CardDetail, SentMessage } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { commitPrompt } from './cards.js';

const startSession = async (t: ReturnType<typeof setup>, id: string, cwd: string, tab: string, headers: Record<string, string> = {}) => {
  t.agterm.tabs.set(tab, `cc ${id}`);
  await t.req('POST', '/api/hooks/SessionStart', { session_id: id, cwd, transcript_path: `/nonexistent/${id}.jsonl`, hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': tab, 'X-Agterm-Pane': 'left', ...headers });
};

describe('commit button', () => {
  it('asks the agent to commit, with or without a message', async () => {
    const t = setup();
    await startSession(t, 'c1', '/work/repo', 'TAB-1');
    const plain = await t.json<SentMessage>('POST', '/api/cards/c1/commit', {});
    expect(plain.status).toBe(200);
    expect(t.agterm.sent.at(-1)).toMatchObject({ target: 'TAB-1', text: commitPrompt({}) });
    expect(commitPrompt({})).toContain('составь сам');
    await t.json('POST', '/api/cards/c1/commit', { message: 'fix: login\r\n\nbody' });
    expect(t.agterm.sent.at(-1)?.text).toBe('Закоммить текущие изменения с этим сообщением коммита, слово в слово. Без push.\n\nfix: login\n\nbody');
    await t.json('POST', '/api/cards/c1/commit', { push: true });
    expect(t.agterm.sent.at(-1)?.text).toBe('Закоммить текущие изменения. Сообщение коммита составь сам в стиле истории репо. После коммита сделай push.');
    await t.json('POST', '/api/cards/c1/commit', { message: 'fix', push: true });
    expect(t.agterm.sent.at(-1)?.text).toBe('Закоммить текущие изменения с этим сообщением коммита, слово в слово. После коммита сделай push.\n\nfix');
    expect((await t.json('POST', '/api/cards/c1/commit', { push: 'yes' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/c1/commit', { message: 5 })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/c1/commit', { message: 'x'.repeat(2001) })).status).toBe(400);
    t.agterm.tabs.delete('TAB-1');
    expect((await t.json('POST', '/api/cards/c1/commit', {})).status).toBe(409);
  });
});

describe('kb button', () => {
  it('sends the kb prompt and remembers the request time', async () => {
    const kbDefaultPrompt = () => 'Обнови КБ, если в этом есть необходимость.';
    const t = setup({ homeBoard: { start: true, title: null, columns: [], kbPrompt: kbDefaultPrompt() } });
    await startSession(t, 'k1', '/work/repo', 'TAB-K');
    const plain = await t.json<SentMessage>('POST', '/api/cards/k1/kb', {});
    expect(plain.status).toBe(200);
    expect(t.agterm.sent.at(-1)).toMatchObject({ target: 'TAB-K', text: kbDefaultPrompt() });
    const first = t.db.prepare('SELECT kb_requested_at FROM sessions WHERE id = ?').get('k1') as { kb_requested_at: number | null };
    expect(first.kb_requested_at).toBe(plain.body.createdAt);
    await t.json('POST', '/api/cards/k1/kb', { prompt: '  Обнови КБ про логин\r\n  ' });
    expect(t.agterm.sent.at(-1)?.text).toBe('Обнови КБ про логин');
    await t.json('POST', '/api/cards/k1/kb', { prompt: '   ' });
    expect(t.agterm.sent.at(-1)?.text).toBe(kbDefaultPrompt());
    expect((await t.json('POST', '/api/cards/k1/kb', { prompt: 5 })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/k1/kb', { prompt: 'x'.repeat(8001) })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/nope/kb', {})).status).toBe(404);
    t.agterm.tabs.delete('TAB-K');
    expect((await t.json('POST', '/api/cards/k1/kb', {})).status).toBe(409);
  });
});

describe('resume', () => {
  it('types claude --resume into the idle tab of the session', async () => {
    const t = setup();
    await startSession(t, 'r1', '/work/repo', 'TAB-R');
    t.services.sessions.update('r1', { title: 'задача' });
    await t.req('POST', '/api/hooks/SessionEnd', { session_id: 'r1', cwd: '/work/repo', hook_event_name: 'SessionEnd' }, { 'X-Agterm-Session': 'TAB-R', 'X-Agterm-Pane': 'left' });
    expect((await t.json<CardDetail>('GET', '/api/cards/r1')).body.activity).toBe('ended');
    const res = await t.json('POST', '/api/cards/r1/resume');
    expect(res).toMatchObject({ status: 200, body: { agtermSessionId: 'TAB-R', reused: true } });
    expect(t.agterm.sent.at(-1)).toEqual({ target: 'TAB-R', pane: 'left', text: "claude --resume 'r1'" });
    expect(t.agterm.created).toEqual([]);
  });

  it('opens a new tab when the old one is gone or busy and keeps the subtask lineage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-resume-'));
    const t = setup();
    await startSession(t, 'p1', dir, 'TAB-P');
    await startSession(t, 'w1', dir, 'TAB-W', { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker', 'X-Agc-Task': 'M3' });
    t.agterm.tabs.delete('TAB-W');
    const res = await t.json('POST', '/api/cards/w1/resume');
    expect(res).toMatchObject({ status: 200, body: { agtermSessionId: 'NEW-1', reused: false } });
    const created = t.agterm.created[0];
    expect(created.cwd).toBe(dir);
    expect(created.name).toBe('cc w1');
    expect(created.command).toContain("AGC_PARENT_SESSION='\\''p1'\\'' AGC_ROLE='\\''worker'\\'' AGC_TASK='\\''M3'\\'' claude --resume '\\''w1'\\''");
    expect(created.command).not.toContain('exec /bin/zsh -l');

    t.agterm.foregrounds.set('TAB-P:left', 'vim');
    await t.req('POST', '/api/hooks/SessionEnd', { session_id: 'p1', cwd: dir, hook_event_name: 'SessionEnd' }, { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' });
    const busy = await t.json('POST', '/api/cards/p1/resume');
    expect(busy).toMatchObject({ status: 200, body: { agtermSessionId: 'NEW-2', reused: false } });
    expect(t.agterm.created[1].after).toBe('TAB-P');
  });

  it('does not resume twice in a row and retries after a failed start', async () => {
    const t = setup();
    await startSession(t, 'd1', '/work/repo', 'TAB-D');
    t.services.sessions.update('d1', { title: 'задача' });
    await t.req('POST', '/api/hooks/SessionEnd', { session_id: 'd1', cwd: '/work/repo', hook_event_name: 'SessionEnd' }, { 'X-Agterm-Session': 'TAB-D', 'X-Agterm-Pane': 'left' });
    t.agterm.failWith = 'boom';
    expect((await t.json('POST', '/api/cards/d1/resume')).status).toBe(500);
    t.agterm.failWith = null;
    expect((await t.json('POST', '/api/cards/d1/resume')).status).toBe(200);
    expect((await t.json('POST', '/api/cards/d1/resume')).status).toBe(409);
    expect(t.agterm.sent.filter((m) => m.text.includes('--resume'))).toHaveLength(1);
  });

  it('refuses a live session that runs outside agterm', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'o1', cwd: '/work/repo', transcript_path: '/nonexistent/o1.jsonl', hook_event_name: 'SessionStart' });
    expect((await t.json('POST', '/api/cards/o1/resume')).status).toBe(409);
    expect(t.agterm.created).toEqual([]);
  });

  it('refuses when the agent still runs in its tab or agterm is down', async () => {
    const t = setup();
    await startSession(t, 'a1', '/work/repo', 'TAB-A');
    t.agterm.foregrounds.set('TAB-A:left', 'claude');
    expect((await t.json('POST', '/api/cards/a1/resume')).status).toBe(409);
    t.agterm.running = false;
    t.agterm.foregrounds.clear();
    expect((await t.json('POST', '/api/cards/a1/resume')).status).toBe(409);
    expect(t.agterm.sent).toEqual([]);
  });
});

describe('rename', () => {
  it('sets a user title over agent and summary titles and resets it with an empty one', async () => {
    const t = setup();
    await startSession(t, 'n1', '/work/repo', 'TAB-N');
    t.services.sessions.update('n1', { agent_title: 'от агента', summary_title: 'от саммари' });
    const renamed = await t.json<CardDetail>('POST', '/api/cards/n1/title', { title: '  Мое   название ' });
    expect(renamed).toMatchObject({ status: 200, body: { title: 'Мое название', titleSource: 'user' } });
    expect((await t.json<CardDetail>('GET', '/api/cards/n1')).body).toMatchObject({ title: 'Мое название', titleSource: 'user' });
    expect((await t.json('POST', '/api/cards/n1/title', { title: 'x'.repeat(201) })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/n1/title', { title: 5 })).status).toBe(400);
    const reset = await t.json<CardDetail>('POST', '/api/cards/n1/title', { title: '' });
    expect(reset.body).toMatchObject({ title: 'от агента', titleSource: 'agent' });
    expect((await t.json('POST', '/api/cards/nope/title', { title: 'a' })).status).toBe(404);
  });
});

describe('release note button', () => {
  it('sends /release-note into the session tab', async () => {
    const t = setup();
    await startSession(t, 'rn1', '/work/repo', 'TAB-RN');
    expect((await t.json<SentMessage>('POST', '/api/cards/rn1/release-note')).body).toMatchObject({ delivered: true, text: '/release-note' });
    expect(t.agterm.sent.at(-1)).toMatchObject({ target: 'TAB-RN', text: '/release-note' });
    t.agterm.tabs.delete('TAB-RN');
    expect((await t.json('POST', '/api/cards/rn1/release-note')).status).toBe(409);
  });
});

describe('seen', () => {
  it('clears the unseen badge of the agterm tab when the card is opened', async () => {
    const t = setup();
    await startSession(t, 's1', '/work/repo', 'TAB-S');
    expect((await t.json('POST', '/api/cards/s1/seen')).status).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect(t.agterm.marked).toEqual(['TAB-S']);
    t.agterm.tabs.delete('TAB-S');
    expect((await t.json('POST', '/api/cards/s1/seen')).status).toBe(200);
    expect(t.agterm.marked).toEqual(['TAB-S']);
  });
});

describe('pin', () => {
  it('pins a card, keeps it on the default board when it is old, and unpins it', async () => {
    const t = setup();
    await startSession(t, 'p1', '/work/repo', 'TAB-P1');
    t.services.sessions.update('p1', { title: 'задача' });
    await t.req('POST', '/api/hooks/SessionEnd', { session_id: 'p1', cwd: '/work/repo', hook_event_name: 'SessionEnd' }, { 'X-Agterm-Session': 'TAB-P1', 'X-Agterm-Pane': 'left' });
    t.services.sessions.update('p1', { last_event_at: Date.now() - 3 * 24 * 3600 * 1000 });
    const ids = async () => (await t.json<Card[]>('GET', '/api/cards')).body.map((c) => c.id);
    expect(await ids()).not.toContain('p1');
    const pinned = await t.json<Card>('POST', '/api/cards/p1/pin', { pinned: true });
    expect(pinned.status).toBe(200);
    expect(pinned.body.pinnedAt).toEqual(expect.any(Number));
    expect(await ids()).toContain('p1');
    const again = await t.json<Card>('POST', '/api/cards/p1/pin', { pinned: true });
    expect(again.body.pinnedAt).toBe(pinned.body.pinnedAt);
    expect((await t.json<Card>('POST', '/api/cards/p1/pin', { pinned: false })).body.pinnedAt).toBeNull();
    expect(await ids()).not.toContain('p1');
    expect((await t.json('POST', '/api/cards/p1/pin', { pinned: 'yes' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/nope/pin', { pinned: true })).status).toBe(404);
  });
});

describe('transcript path', () => {
  it('keeps the real transcript when a resume from another folder reports a missing one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-transcript-'));
    const real = join(dir, 't1.jsonl');
    writeFileSync(real, '');
    const t = setup();
    const path = () => (t.db.prepare('SELECT transcript_path FROM sessions WHERE id = ?').get('t1') as { transcript_path: string }).transcript_path;
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 't1', cwd: dir, transcript_path: real, hook_event_name: 'SessionStart' });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 't1', cwd: '/elsewhere', transcript_path: join(dir, 'missing', 't1.jsonl'), source: 'resume', hook_event_name: 'SessionStart' });
    expect(path()).toBe(real);
    const moved = join(dir, 'moved.jsonl');
    writeFileSync(moved, '');
    await t.req('POST', '/api/hooks/Stop', { session_id: 't1', cwd: dir, transcript_path: moved, hook_event_name: 'Stop' });
    expect(path()).toBe(moved);
  });
});
