import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardDetail, SentMessage, SubtaskResult, UploadResult } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { Uploads, withImages } from './uploads.js';

const TAB = { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

function env() {
  const uploadsDir = mkdtempSync(join(tmpdir(), 'agc-up-'));
  const cwd = mkdtempSync(join(tmpdir(), 'agc-cwd-'));
  const t = setup({ uploadsDir });
  const upload = async (data: Buffer, type = 'image/png') => {
    const res = await t.app.request('/api/uploads', { method: 'POST', headers: { 'content-type': type }, body: new Uint8Array(data) });
    return { status: res.status, body: (await res.json()) as UploadResult };
  };
  return { t, uploadsDir, cwd, upload };
}

describe('uploads', () => {
  it('stores images by content type and serves them back', async () => {
    const { t, uploadsDir, upload } = env();
    const r = await upload(PNG);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ size: PNG.length, mime: 'image/png' });
    expect(r.body.id).toMatch(/\.png$/);
    expect(readFileSync(join(uploadsDir, r.body.id))).toEqual(PNG);
    const got = await t.app.request(`/api/uploads/${r.body.id}`);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await got.arrayBuffer())).toEqual(PNG);
    expect((await upload(Buffer.from('<svg/>'), 'image/svg+xml')).status).toBe(400);
    expect((await upload(Buffer.alloc(0))).status).toBe(400);
    expect((await t.app.request('/api/uploads/..%2F..%2Fetc%2Fpasswd')).status).toBe(400);
    expect((await t.app.request('/api/uploads/abc123-0123456789ab.png')).status).toBe(404);
  });

  it('appends image paths to the typed message and keeps ids in history', async () => {
    const { t, uploadsDir, cwd, upload } = env();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd, hook_event_name: 'SessionStart' }, TAB);
    t.agterm.tabs.set('TAB-P', 'tab');
    const a = (await upload(PNG)).body.id;
    const b = (await upload(PNG)).body.id;
    const sent = await t.json<SentMessage>('POST', '/api/cards/p1/message', { text: 'вот баг', images: [a, b, a] });
    expect(sent.body).toMatchObject({ text: 'вот баг', delivered: true, images: [a, b] });
    expect(t.agterm.sent[0].text).toBe(`вот баг (скриншоты, открой и посмотри: ${join(uploadsDir, a)} ${join(uploadsDir, b)})`);
    const only = await t.json<SentMessage>('POST', '/api/cards/p1/message', { images: [a] });
    expect(only.body).toMatchObject({ text: '', images: [a] });
    expect(t.agterm.sent[1].text).toBe(`(скриншот, открой и посмотри: ${join(uploadsDir, a)})`);
    expect((await t.json('POST', '/api/cards/p1/message', {})).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/message', { text: 'x', images: 'nope' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/message', { text: 'x', images: ['abc123-0123456789ab.png'] })).status).toBe(404);
    const detail = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(detail.sent[0].images).toEqual([a]);
    expect(detail.sent[1].images).toEqual([a, b]);
  });

  it('puts screenshots into the subtask prompt', async () => {
    const { t, uploadsDir, cwd, upload } = env();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd, hook_event_name: 'SessionStart' }, TAB);
    const id = (await upload(PNG)).body.id;
    const r = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low', title: 'Баг верстки', images: [id] });
    expect(r.status).toBe(200);
    expect(t.agterm.created[0].command).toContain('Скриншоты от пользователя');
    expect(t.agterm.created[0].command).toContain(join(uploadsDir, id));
  });

  it('puts screenshots into the first message of a new session', async () => {
    const { t, uploadsDir, cwd, upload } = env();
    const id = (await upload(PNG)).body.id;
    const base = { cwd, agent: 'claude', model: 'claude-sonnet-5-5', effort: 'low' };
    expect((await t.json('POST', '/api/launch', { ...base, prompt: 'глянь верстку', images: [id] })).status).toBe(200);
    expect(t.agterm.created[0].command).toContain(`глянь верстку (скриншот, открой и посмотри: ${join(uploadsDir, id)})`);
    expect((await t.json('POST', '/api/launch', { ...base, images: [id] })).status).toBe(200);
    expect(t.agterm.created[1].command).toContain(`(скриншот, открой и посмотри: ${join(uploadsDir, id)})`);
    expect(t.agterm.created[1].command).not.toContain('undefined');
    expect((await t.json('POST', '/api/launch', { ...base, images: ['abc123-0123456789ab.png'] })).status).toBe(404);
    expect((await t.json('POST', '/api/launch', { ...base, prompt: 'x'.repeat(12000), images: [id] })).status).toBe(200);
  });

  it('prunes old files only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-up-'));
    const u = new Uploads(dir);
    const old = await u.save(PNG);
    const fresh = await u.save(PNG);
    writeFileSync(join(dir, 'keep.txt'), 'x');
    const past = (Date.now() - 40 * 24 * 3600 * 1000) / 1000;
    utimesSync(join(dir, old.id), past, past);
    utimesSync(join(dir, 'keep.txt'), past, past);
    expect(u.prune()).toBe(1);
    expect(existsSync(join(dir, old.id))).toBe(false);
    expect(existsSync(join(dir, fresh.id))).toBe(true);
    expect(existsSync(join(dir, 'keep.txt'))).toBe(true);
    expect(withImages('a', [])).toBe('a');
  });
});
