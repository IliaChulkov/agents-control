import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Card, CardDetail, SentMessage, SubtaskResult } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { isJsonWrite, isLocalAuthority } from './app.js';

const TAB = { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' };

describe('local-only api guard', () => {
  it('rejects foreign hosts and cross-site writes', async () => {
    const t = setup();
    expect((await t.app.request('/api/health', { headers: { host: 'evil.example:7788' } })).status).toBe(403);
    expect((await t.app.request('/api/health', { headers: { host: '127.0.0.1:7788' } })).status).toBe(200);
    const launch = (headers: Record<string, string>) =>
      t.app.request('/api/launch', { method: 'POST', headers: { 'content-type': 'text/plain', ...headers }, body: '{"agent":"claude"}' });
    expect((await launch({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await launch({ origin: 'null' })).status).toBe(403);
    expect((await launch({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await launch({ origin: 'http://127.0.0.1:7788' })).status).toBe(415);
    expect((await launch({ origin: 'http://127.0.0.1:7788', 'content-type': 'application/json; charset=utf-8' })).status).toBe(400);
    expect((await t.app.request('/api/health', { headers: { origin: 'https://evil.example' } })).status).toBe(200);
  });

  it('takes a write with a body only as application/json, files only on the upload and voice routes', async () => {
    const t = setup();
    const post = (path: string, headers: Record<string, string>, body?: string) => t.app.request(path, { method: 'POST', headers, body });
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx', 'text/json']) {
      const res = await post('/api/votes', { 'content-type': type }, '{"title":"x"}');
      expect([type, res.status]).toEqual([type, 415]);
    }
    expect((await post('/api/votes', { 'content-length': '13' }, '{"title":"x"}')).status).toBe(415);
    expect((await post('/api/votes', { 'transfer-encoding': 'chunked' }, '{"title":"x"}')).status).toBe(415);
    expect((await t.app.request('/api/push', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: '{"on":true}' })).status).toBe(415);
    expect((await t.app.request('/api/cards/x', { method: 'DELETE', headers: { 'content-type': 'text/plain' }, body: 'x' })).status).toBe(415);
    expect((await post('/api/hooks/Stop', { 'content-type': 'Application/JSON' }, '{}')).status).toBe(204);
    expect((await post('/api/hooks/Stop', {})).status).toBe(204);
    expect((await post('/api/hooks/Stop', { 'content-length': '0' })).status).toBe(204);
    expect((await post('/api/uploads', { 'content-type': 'image/png' }, 'not a picture')).status).toBe(400);
    expect((await post('/api/transcribe', { 'content-type': 'audio/webm' }, 'x')).status).not.toBe(415);
    expect(isJsonWrite('application/json', undefined, undefined)).toBe(true);
    expect(isJsonWrite(undefined, undefined, undefined)).toBe(true);
    expect(isJsonWrite(undefined, '5', undefined)).toBe(false);
  });

  it('forbids showing the board or the api in a frame', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'agc-dist-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>agents</title>');
    writeFileSync(join(dist, 'app.js'), 'x');
    const t = setup({ webDist: dist });
    for (const path of ['/', '/cards/x', '/app.js', '/api/health', '/api/nope', '/manifest.webmanifest', '/api/local-image']) {
      const res = await t.app.request(path);
      expect([path, res.headers.get('content-security-policy'), res.headers.get('x-frame-options')]).toEqual([path, "frame-ancestors 'none'", 'DENY']);
    }
    const denied = await t.app.request('/api/health', { headers: { host: 'evil.example' } });
    expect(denied.headers.get('x-frame-options')).toBe('DENY');
  });

  it('matches only loopback http authorities on allowed ports', () => {
    expect(isLocalAuthority('localhost:7788', [7788])).toBe(true);
    expect(isLocalAuthority('http://127.0.0.1:5178', [7788, 5178])).toBe(true);
    expect(isLocalAuthority('http://127.0.0.1:9999', [7788])).toBe(false);
    expect(isLocalAuthority('http://127.0.0.1.evil.example:7788', [7788])).toBe(false);
    expect(isLocalAuthority('https://localhost:7788', [7788])).toBe(false);
  });
});

describe('review fixes', () => {
  it('keeps autoclose and tab of subtasks across a status import', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agc-guard-'));
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd, hook_event_name: 'SessionStart' }, TAB);
    const r = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { agent: 'claude', model: 'claude-haiku-5-5', effort: 'low', title: 'Подзадача' });
    expect(r.body.task.autoclose).toBe(true);
    const status = { title: 'Работы', tasks: [{ id: 'M1', title: 'Подзадача', state: 'in_progress' }, { id: 'X', title: 'новая' }] };
    expect((await t.json('PUT', '/api/tasks/import', { status, claudeSessionId: 'p1', cwd })).status).toBe(200);
    const list = (await t.json<CardDetail>('GET', '/api/cards/p1')).body.taskList;
    expect(list.find((x) => x.extId === 'M1')?.autoclose).toBe(true);
    expect(list.find((x) => x.extId === 'X')?.autoclose).toBe(false);
    const row = t.db.prepare(`SELECT agterm_session_id FROM tasks WHERE ext_id = 'M1'`).get() as { agterm_session_id: string };
    expect(row.agterm_session_id).toBe(r.body.launch.agtermSessionId);
  });

  it('gives parallel subtasks distinct ids', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agc-guard-'));
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd, hook_event_name: 'SessionStart' }, TAB);
    const base = { agent: 'claude', model: 'claude-haiku-5-5', effort: 'low' };
    const [a, b] = await Promise.all([
      t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { ...base, title: 'A' }),
      t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { ...base, title: 'B' }),
    ]);
    expect([a.body.task.extId, b.body.task.extId].sort()).toEqual(['M1', 'M2']);
  });

  it('sends review and test actions into a child session', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agc-guard-'));
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd, hook_event_name: 'SessionStart' }, TAB);
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'kid', cwd, hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': 'TAB-K', 'X-Agterm-Pane': 'left', 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker' });
    t.agterm.tabs.set('TAB-K', 'kid');
    const sent = await t.json<SentMessage>('POST', '/api/cards/kid/action', { action: 'review', agents: 'codex' });
    expect(sent.status).toBe(200);
    expect(sent.body.delivered).toBe(true);
    expect(t.agterm.sent.at(-1)?.target).toBe('TAB-K');
  });

  it('does not mark a card done from a summary while the agent works again', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agc-guard-'));
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd, hook_event_name: 'SessionStart' }, TAB);
    await t.json('POST', '/api/hooks/UserPromptSubmit', { session_id: 'p1', cwd, hook_event_name: 'UserPromptSubmit', prompt: 'еще' }, TAB);
    t.services.summarizer.apply('p1', { title: 'Задача', summary: 'готово', emoji: '🧩', done: true }, null);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body.stage).not.toBe('done');
    await t.json('POST', '/api/hooks/Stop', { session_id: 'p1', cwd, hook_event_name: 'Stop' }, TAB);
    t.services.summarizer.apply('p1', { title: 'Задача', summary: 'готово', emoji: '🧩', done: true }, null);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body.stage).toBe('done');
  });

  it('keeps the first summary title while the summary itself updates', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agc-guard-'));
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd, hook_event_name: 'SessionStart' }, TAB);
    t.services.summarizer.apply('p1', { title: 'Первое название', summary: 'начали', emoji: '🧩', done: false }, null);
    t.services.summarizer.apply('p1', { title: 'Другое название', summary: 'сделали половину', emoji: '🧩', done: false }, null);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body).toMatchObject({ title: 'Первое название', titleSource: 'summary', summary: 'сделали половину' });
  });
});

describe('vote hardening', () => {
  it('normalizes item fields and rejects non-text values', async () => {
    const t = setup();
    const ok = await t.json<{ id: string }>('POST', '/api/votes', { config: { title: 'T', items: [{ id: 1, title: 42, options: [{ key: 1, label: 2 }] }] } });
    expect(ok.status).toBe(200);
    const vote = (await t.json<{ config: { items: { title: unknown; options: { key: unknown; label: unknown }[] }[] } }>('GET', `/api/votes/${ok.body.id}`)).body;
    expect(vote.config.items[0]).toMatchObject({ title: '42', options: [{ key: '1', label: '2' }] });
    expect((await t.json('POST', '/api/votes', { config: { title: 'T', items: [{ id: 1, title: { x: 1 } }] } })).status).toBe(400);
    expect((await t.json('POST', '/api/votes', { config: { title: 'T', items: [{ id: 1, title: 'x', body: ['a'] }] } })).status).toBe(400);
    expect((await t.json('POST', '/api/votes', { config: { title: 'T', items: [{ id: 1, title: 'x', tags: [7] }] } })).status).toBe(400);
  });

  it('refuses answers to a closed vote', async () => {
    const t = setup();
    const created = await t.json<{ id: string }>('POST', '/api/votes', { config: { title: 'T', items: [{ id: 1, title: 'x' }] } });
    await t.json('POST', `/api/votes/${created.body.id}/close`);
    expect((await t.json('POST', `/api/votes/${created.body.id}/answer`, { answer: { counts: {} } })).status).toBe(409);
    expect((await t.json<{ status: string }>('GET', `/api/votes/${created.body.id}`)).body.status).toBe('closed');
  });
});
