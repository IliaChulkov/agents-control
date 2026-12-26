import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { setup } from '../test/helpers.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { RemoteGate, SESSION_COOKIE, sessionToken } from './remoteauth.js';
import { realtimeSpeech, Speech } from './speech.js';
import { speechClips, speechParts, spokenQuestion } from '../../web/src/speech.ts';

describe('speech', () => {
  it('requires a nonempty token in the local file, independent of microphone settings and environment', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-speech-'));
    const config = (token: unknown) => {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ openai: { token }, voice: { enabled: false } }));
      return loadConfig({ AGC_HOME: home, OPENAI_API_KEY: 'ignored' }).openaiToken;
    };
    for (const token of [undefined, '   ', null, false, 123]) expect(config(token)).toBeNull();
    expect(config(' demo ')).toBe('demo');
    const run = vi.fn();
    const t = setup({ openaiToken: ' ', speechRunner: run });
    expect((await t.json('GET', '/api/health')).body.speech).toBe(false);
    expect((await t.req('POST', '/api/speech', { text: 'Hi' })).status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });

  it('serves audio through the authenticated phone entry without exposing the key', async () => {
    const run = vi.fn(async () => Buffer.alloc(48000));
    const t = setup({ openaiToken: 'private-key', speechRunner: run });
    const remote = { url: 'https://phone.example.com', name: 'phone', color: null };
    const app = createApp(t.services, { version: 'test', dataDir: '/tmp', webDist: '/tmp', remote });
    const gate = new RemoteGate({ url: remote.url, user: 'demo', password: 'pw' });
    const cookie = SESSION_COOKIE + '=' + sessionToken('pw', Math.floor(Date.now() / 1000) + 600);
    const call = (path: string, auth: string, origin = remote.url) => gate.handle(new Request(remote.url + path, {
      headers: { host: 'phone.example.com', origin, cookie: auth, 'content-type': 'application/json' },
      ...(path === '/api/speech' ? { method: 'POST', body: JSON.stringify({ text: 'Hello' }) } : {}),
    }), (r) => app.fetch(r));
    const health = await (await call('/api/health', cookie)).text();
    expect(health).not.toContain('private-key');
    expect(JSON.parse(health)).toMatchObject({ speech: true, voice: false });
    expect((await call('/api/speech', '')).status).toBe(401);
    expect((await call('/api/speech', cookie, 'https://other.example.com')).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
    const res = await call('/api/speech', cookie);
    expect(run).toHaveBeenCalledWith('private-key', 'Hello', expect.any(AbortSignal));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/wav');
    expect(res.headers.get('cache-control')).toContain('no-store');
    const wav = Buffer.from(await res.arrayBuffer());
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.length).toBe(48044);
  });

  it('limits input before billing and keeps upstream errors private', async () => {
    const run = vi.fn(async () => { throw new Error('private-key'); });
    const t = setup({ openaiToken: 'private-key', speechRunner: run });
    const speak = (text: unknown) => t.json('POST', '/api/speech', { text });
    expect((await speak('  ')).status).toBe(400);
    expect((await speak(1)).status).toBe(400);
    expect((await speak('a'.repeat(1001))).status).toBe(413);
    expect((await speak('a'.repeat(9000))).status).toBe(413);
    expect(run).not.toHaveBeenCalled();
    expect(await speak('Hello')).toMatchObject({ status: 502, body: { error: 'speech generation failed' } });
  });

  it('collects Realtime frames only for completed responses and closes on cancellation', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no listener');
    const connect = (headers: Record<string, string>) => new WebSocket('ws://127.0.0.1:' + addr.port, { headers });
    const received: string[] = [];
    server.on('connection', (socket, req) => {
      received.push(req.headers.authorization ?? '');
      socket.on('message', (data) => {
        const event = JSON.parse(data.toString());
        const text = JSON.parse(event.response.input[0].content[0].text).response_text;
        received.push(event.type, event.response.audio.output.voice, text);
        if (text === 'wait') return;
        for (const delta of ['AQI=', 'AwQ=']) socket.send(JSON.stringify({ type: 'response.output_audio.delta', delta }));
        socket.send(JSON.stringify({ type: 'response.done', response: { status: text } }));
      });
      socket.send(JSON.stringify({ type: 'session.created' }));
    });
    const controller = new AbortController();
    const run = (text: string) => realtimeSpeech('token', text, controller.signal, connect);
    try {
      expect(await run('completed')).toEqual(Buffer.from([1, 2, 3, 4]));
      expect(received).toEqual(['Bearer token', 'response.create', 'marin', 'completed']);
      await expect(run('incomplete')).rejects.toMatchObject({ status: 502 });
      const waiting = run('wait');
      await vi.waitFor(() => expect(received).toContain('wait'));
      controller.abort();
      await expect(waiting).rejects.toMatchObject({ status: 504 });
    } finally {
      for (const peer of server.clients) peer.terminate();
      server.close();
    }
  });

  it('bounds concurrent requests', async () => {
    const speech = new Speech('token', null, async () => Buffer.alloc(100));
    const generate = () => speech.generate('ok', new AbortController().signal);
    const pending = [generate(), generate()];
    await expect(generate()).rejects.toMatchObject({ status: 503 });
    await Promise.all(pending);
    await expect(generate()).resolves.toMatchObject({ mime: 'audio/wav' });
  });

  it('retries a failed clip without requesting earlier parts again', async () => {
    const fetchClip = vi.fn(async (_i: number) => new Blob(['audio']));
    const player = speechClips(fetchClip, new AbortController().signal);
    const url = await player.load(0);
    fetchClip.mockRejectedValueOnce(new Error('offline'));
    await expect(player.load(1)).rejects.toThrow('offline');
    const next = await Promise.all([player.load(1), player.load(1)]);
    expect(next[0]).toBe(next[1]);
    expect(await player.load(0)).toBe(url);
    expect(fetchClip.mock.calls.map(([index]) => index)).toEqual([0, 1, 1]);
    player.clear();
  });

  it('releases older blob URLs while retaining the current and prefetched audio', async () => {
    const blob = new Blob([new Uint8Array(5 * 1024 * 1024)]);
    const player = speechClips(async () => blob, new AbortController().signal);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    try {
      const first = await player.load(0);
      const current = await player.load(1);
      const next = await player.load(2);
      expect(revoke.mock.calls).toEqual([[first]]);
      expect(await player.load(1)).toBe(current);
      expect(await player.load(2)).toBe(next);
      player.clear();
      expect(revoke).toHaveBeenCalledTimes(3);
    } finally {
      revoke.mockRestore();
    }
  });

  it('omits nested link and image destinations, including query strings after parentheses', () => {
    const raw = '[Doc](https://example.org/a(b(c))?token=private) and [file](path(2)) ![test](/a(1)?private)';
    expect(speechParts(raw)).toEqual(['Doc and file']);
    expect(speechParts('[Doc](https://example.org/a\\)?private) more')).toEqual(['Doc more']);
  });

  it('keeps quoted and nested code out of speech until a matching closing fence', () => {
    expect(speechParts('First\n```md\n```js\nsecret\n```\nLast')).toEqual(['First\nLast']);
    expect(speechParts('> ~~~~\n> ~~~\n> secret\n> ~~~~~  \nLast')).toEqual(['Last']);
    expect(speechParts('> ```js\n> secret\n> ```')).toEqual([]);
  });

  it('reads the question and available choices without including previews or user drafts', () => {
    expect(spokenQuestion({ header: '', multiSelect: false, question: 'Which?', options: [{ label: 'One', description: 'First', preview: 'code' }, { label: 'Two' }] })).toBe('Which?\n1. One. First\n2. Two');
  });

  it('strips code fences, image paths and URLs and splits long replies without losing text', () => {
    expect(speechParts('## **Hello**\n[world](https://example.org/private)\n```js\nsecret()\n```\n![img](/tmp/private.png)\nhttps://example.org')).toEqual(['Hello\nworld']);
    expect(speechParts('~~~\ncode only')).toEqual([]);
    const text = 'Long sentence. '.repeat(200).trim();
    const chunks = speechParts(text);
    expect(chunks[0].length).toBeLessThanOrEqual(360);
    expect(chunks.every((s) => s.length <= 900)).toBe(true);
    expect(chunks.join(' ')).toBe(text);
    expect(speechParts('a'.repeat(359) + '🎵'.repeat(40))[0]).toBe('a'.repeat(359));
  });
});
