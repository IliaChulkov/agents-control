import { execFile } from 'node:child_process';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';
import { configureStatusLine } from '../../install/statusline.mjs';
import { setup } from '../test/helpers.js';

const agc = join(__dirname, '../../bin/agc');

function run(command: string, input: string, port: number) {
  return new Promise<string>((resolve, reject) => {
    const env = { ...process.env, AGC_PORT: String(port), AGC_INTERNAL: '' };
    const child = execFile('/bin/sh', ['-c', command], { env }, (err, stdout, stderr) => {
      if (err || stderr) reject(err ?? new Error(stderr));
      else resolve(stdout);
    });
    child.stdin!.end(input);
  });
}

it('passes the original stdin to the existing status line and sends only the session and window to the board', async () => {
  const t = setup();
  await t.json('POST', '/api/hooks/SessionStart', { session_id: 'demo', cwd: '/tmp' });
  t.services.feed.flush();
  const updates: number[] = [];
  t.services.bus.on((e) => {
    if (e.type === 'card.updated' && e.card.contextWindow) updates.push(e.card.contextWindow);
  });
  const received: unknown[] = [];
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: async (req) => {
    received.push(await req.clone().json());
    return t.app.fetch(req);
  } });
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const command = "printf 'custom: '; cat";
  const settings = { statusLine: { type: 'command', command, padding: 2 } };
  const input = JSON.stringify({ session_id: 'demo', context_window: { context_window_size: 200000, used_percentage: 25 }, cwd: '/private' }) + '\n';
  try {
    expect(configureStatusLine(settings, agc)).toBe(true);
    expect(configureStatusLine(settings, agc)).toBe(false);
    for (let i = 0; i < 2; i++) {
      expect(await run(settings.statusLine.command, input, port)).toBe('custom: ' + input);
      t.services.feed.flush();
    }
    expect(updates).toEqual([200000]);
    expect(received).toEqual(Array(2).fill({ session_id: 'demo', context_window_size: 200000 }));
  } finally {
    server.close();
  }
  expect(await run(settings.statusLine.command, input, port)).toBe('custom: ' + input);
  expect(await run(settings.statusLine.command, 'invalid', port)).toBe('custom: invalid');
  expect(configureStatusLine(settings, agc, true)).toBe(true);
  expect(settings.statusLine).toEqual({ type: 'command', command, padding: 2 });
});

it('removes a silent reporter on uninstall and leaves a user replacement alone', async () => {
  const settings: { statusLine?: { type: string; command: string } } = {};
  configureStatusLine(settings, agc);
  expect(await run(settings.statusLine!.command, '{}', 1)).toBe('');
  configureStatusLine(settings, agc, true);
  expect(settings).toEqual({});
  configureStatusLine(settings, agc);
  settings.statusLine!.command = 'echo updated';
  expect(configureStatusLine(settings, agc, true)).toBe(false);
  expect(settings.statusLine!.command).toBe('echo updated');
});
