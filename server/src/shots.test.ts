import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardDetail, CardShot } from '../../shared/types.js';
import { setup } from '../test/helpers.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

describe('before/after screenshots', () => {
  it('copies a screenshot into the card, serves it, deletes it and drops them with the card', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-shots-'));
    const src = join(dir, 'chrome.png');
    writeFileSync(src, PNG);
    const t = setup({ home: dir });
    const shotsDir = t.services.shots.dir;
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: dir, hook_event_name: 'SessionStart' });

    const before = await t.json<CardShot>('POST', '/api/shots', { path: src, phase: 'before', label: 'фильтры', claudeSessionId: 's1' });
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ label: 'фильтры', phase: 'before', taskExtId: null });
    const after = await t.json<CardShot>('POST', '/api/shots', { path: src, phase: 'after', label: 'фильтры', task: 'S1', claudeSessionId: 's1' });
    expect(after.body.taskExtId).toBe('S1');

    const res = await t.req('GET', before.body.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);

    const card = await t.json<CardDetail>('GET', '/api/cards/s1');
    expect(card.body.shots.map((s) => s.id)).toEqual([before.body.id, after.body.id]);

    writeFileSync(join(dir, 'notes.txt'), 'hello');
    expect((await t.json('POST', '/api/shots', { path: join(dir, 'notes.txt'), phase: 'after', claudeSessionId: 's1' })).status).toBe(400);
    expect((await t.json('POST', '/api/shots', { path: src, phase: 'later', claudeSessionId: 's1' })).status).toBe(400);
    expect((await t.json('POST', '/api/shots', { path: join(dir, 'nope.png'), phase: 'after', claudeSessionId: 's1' })).status).toBe(404);
    expect((await t.json('POST', '/api/shots', { path: src, phase: 'after', task: 'S 1', claudeSessionId: 's1' })).status).toBe(400);

    expect((await t.req('DELETE', `/api/shots/${before.body.id}`)).status).toBe(204);
    expect((await t.req('GET', before.body.url)).status).toBe(404);
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.shots).toHaveLength(1);

    expect((await t.req('DELETE', '/api/cards/s1')).status).toBe(200);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM shots').get()).toEqual({ n: 0 });
    expect(existsSync(shotsDir) ? readdirSync(shotsDir).filter((n) => n === 's1') : []).toEqual([]);
    expect(existsSync(src)).toBe(true);
  });

  it('uses the Codex thread and its registered subtask even if a different card is more recent in the same folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-shots-'));
    const path = join(dir, 'screen.png');
    writeFileSync(path, PNG);
    const t = setup({ home: dir });
    const thread = '01a297be-66c2-75c1-a49a-cbb733074538';
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'parent', cwd: join(dir, 'worktree') });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'worker', cwd: dir }, {
      'X-Agc-Parent': 'parent', 'X-Agc-Task': 'S3', 'X-Agterm-Session': 'tab', 'X-Agterm-Pane': 'left',
    });
    t.services.sessions.update('worker', { agent: 'codex', kind: 'agterm', transcript_path: join(dir, `rollout-2026-12-21T11-36-07-${thread}.jsonl`) });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'unrelated', cwd: dir });
    t.services.sessions.update('unrelated', { last_event_at: Date.now() + 10000 });
    const add = (args: Record<string, string>) => t.json<CardShot>('POST', '/api/shots', { path, phase: 'before', callerCwd: dir, ...args });
    expect((await add({})).status).toBe(409);
    expect((await add({ codexThreadId: 'missing' })).status).toBe(404);
    expect((await add({ agtermSessionId: 'wrong' })).status).toBe(404);
    expect((await add({ claudeSessionId: 'missing' })).status).toBe(404);
    expect((await add({ cardId: 'missing' })).status).toBe(404);
    expect(t.db.prepare('SELECT count(*) AS n FROM shots').get()).toEqual({ n: 0 });
    const byThread = await add({ codexThreadId: thread });
    expect(byThread.status).toBe(200);
    expect(byThread.body.taskExtId).toBe('S3');
    const byTab = await add({ agtermSessionId: 'tab', agtermPane: 'left' });
    expect(byTab.body.taskExtId).toBe('S3');
    const explicit = await add({ cardId: 'parent', task: 'S4' });
    expect(explicit.body.taskExtId).toBe('S4');
    expect(t.services.shots.forCard('parent').map((shot) => shot.id)).toEqual([byThread.body.id, byTab.body.id, explicit.body.id]);
    expect(t.services.shots.forCard('unrelated')).toEqual([]);
    expect(t.services.shots.forCard('worker')).toEqual([]);
    t.services.sessions.update('worker', { status: 'ended' });
    expect((await add({ codexThreadId: thread })).status).toBe(404);
    expect((await add({})).status).toBe(200);
    expect(t.services.shots.forCard('unrelated')).toHaveLength(1);
  });

  it('groups matches by card and only infers a task when all callers agree', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-shots-'));
    const path = join(dir, 'screen.png');
    writeFileSync(path, PNG);
    const t = setup({ home: dir });
    const start = (id: string, headers: Record<string, string>) =>
      t.req('POST', '/api/hooks/SessionStart', { session_id: id, cwd: dir }, headers);
    const add = (args: Record<string, string>) => t.json<CardShot>('POST', '/api/shots', { path, phase: 'after', ...args });
    await start('root', { 'X-Agterm-Session': 'tab', 'X-Agterm-Pane': 'left' });
    await start('child', { 'X-Agterm-Session': 'tab', 'X-Agterm-Pane': 'right', 'X-Agc-Parent': 'root', 'X-Agc-Task': 'S1' });
    expect((await add({ callerCwd: dir })).body.taskExtId).toBeNull();
    expect((await add({ agtermSessionId: 'tab' })).body.taskExtId).toBeNull();
    expect((await add({ agtermSessionId: 'tab', agtermPane: 'split' })).body.taskExtId).toBe('S1');
    expect((await add({ callerCwd: dir, task: 'S1' })).body.taskExtId).toBe('S1');
    await start('third', {});
    t.services.sessions.update('third', { last_event_at: 1 });
    expect((await add({ callerCwd: dir })).status).toBe(409);
    expect(t.services.shots.forCard('root')).toHaveLength(4);
    expect(t.services.shots.forCard('third')).toEqual([]);
  });

  it('uses a live Claude session over an inherited Codex id and rejects stale Claude ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-shots-'));
    const path = join(dir, 'screen.png');
    writeFileSync(path, PNG);
    const t = setup({ home: dir });
    const codexThreadId = '01a297be-66c2-75c1-a49a-cbb733074538';
    for (const id of ['claude', 'codex']) await t.req('POST', '/api/hooks/SessionStart', { session_id: id, cwd: dir });
    t.services.sessions.update('codex', { agent: 'codex', kind: 'agterm', transcript_path: join(dir, `rollout-${codexThreadId}.jsonl`) });
    const req = { path, phase: 'before', callerCwd: dir, claudeSessionId: 'claude', codexThreadId };
    expect((await t.req('POST', '/api/shots', req)).status).toBe(200);
    t.services.sessions.update('claude', { status: 'ended' });
    expect((await t.req('POST', '/api/shots', req)).status).toBe(404);
    expect(t.services.shots.forCard('claude')).toHaveLength(1);
    expect(t.services.shots.forCard('codex')).toEqual([]);
    expect((await t.req('POST', '/api/shots', { ...req, cardId: 'claude' })).status).toBe(200);
  });

  it('prunes screenshots 30 days after the card closed, keeps live cards', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-shots-'));
    const src = join(dir, 'chrome.png');
    writeFileSync(src, PNG);
    const t = setup({ home: dir });
    for (const id of ['s1', 's2', 's3']) await t.json('POST', '/api/hooks/SessionStart', { session_id: id, cwd: dir, hook_event_name: 'SessionStart' });
    // A session without a prompt or a title is empty: closing removes it with its screenshots.
    t.db.prepare(`UPDATE sessions SET title = 'task'`).run();
    const add = async (id: string) => (await t.json<CardShot>('POST', '/api/shots', { path: src, phase: 'before', claudeSessionId: id })).body.id;
    const closedNow = await add('s1');
    const closedLong = await add('s2');
    const addedLate = await add('s2');
    const live = await add('s3');
    for (const id of ['s1', 's2']) await t.json('POST', '/api/hooks/SessionEnd', { session_id: id, cwd: dir, hook_event_name: 'SessionEnd' });
    const past = Date.now() - 31 * 24 * 3600 * 1000;
    for (const id of [closedNow, closedLong, live]) t.db.prepare('UPDATE shots SET created_at = ? WHERE id = ?').run(past, id);
    t.db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(past, 's2');
    t.db.prepare(`INSERT INTO shots (id, card_id, task_ext_id, label, phase, file, mime, created_at) VALUES ('gone0001', 'gone', NULL, 'x', 'after', ?, 'image/png', ?)`).run(join(dir, 'gone.png'), past);

    const fileOf = (id: string) => (t.db.prepare('SELECT file FROM shots WHERE id = ?').get(id) as { file: string }).file;
    const [prunedFile, keptFile] = [fileOf(closedLong), fileOf(addedLate)];
    expect(t.services.shots.prune()).toBe(2);
    const left = (t.db.prepare('SELECT id FROM shots').all() as { id: string }[]).map((r) => r.id).sort();
    expect(left).toEqual([closedNow, addedLate, live].sort());
    expect((await t.req('GET', `/api/shots/${addedLate}`)).status).toBe(200);
    expect((await t.req('GET', `/api/shots/${closedLong}`)).status).toBe(404);
    expect([existsSync(prunedFile), existsSync(keptFile)]).toEqual([false, true]);
    expect(existsSync(src)).toBe(true);
  });
});
