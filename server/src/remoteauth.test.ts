import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { createApp } from './app.js';
import { remoteEntryConfig } from './config.js';
import { LOCK_MS, MAX_FAILURES, RemoteGate, SESSION_COOKIE, SESSION_MAX_AGE, SESSION_RENEW_AFTER, sessionLeft, sessionToken } from './remoteauth.js';

const URL_ = 'https://agents.example.com:8443';
const HOST = 'agents.example.com:8443';
const PASSWORD = 'correct-horse-battery-staple';

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

/** A cookie the gate handed out `ageSec` seconds before `nowMs`. */
function cookieAt(nowMs: number, ageSec = 0, password = PASSWORD): string {
  return `${SESSION_COOKIE}=${sessionToken(password, Math.floor(nowMs / 1000) - ageSec + SESSION_MAX_AGE)}`;
}

function make(now = { t: 1_000_000 }) {
  const t = setup();
  const app = createApp(t.services, { version: 'test', dataDir: '/tmp/agc-test', webDist: '/nonexistent', remote: { url: URL_, name: 'mbp', color: null } });
  const gate = new RemoteGate({ url: URL_, user: 'agc', password: PASSWORD, name: 'mbp', now: () => now.t, lockDelayMs: 0 });
  const call = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    gate.handle(new Request(`http://127.0.0.1${path}`, { ...init, headers: { host: HOST, ...headers } }), (r) => app.fetch(r));
  return { call, now };
}

describe('remote entry', () => {
  it('asks for basic auth and rejects a wrong host', async () => {
    const { call } = make();
    const res = await call('/api/health');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Basic realm="agents mbp", charset="UTF-8"');
    expect((await call('/api/health', { host: '127.0.0.1:7789', authorization: basic('agc', PASSWORD) })).status).toBe(403);
    expect((await call('/api/health', { authorization: basic('agc', 'nope') })).status).toBe(401);
    expect((await call('/api/health', { authorization: basic('root', PASSWORD) })).status).toBe(401);
  });

  it('serves the manifest and icons without a password for PWA install', async () => {
    const { call } = make();
    expect((await call('/manifest.webmanifest')).status).toBe(200);
    expect((await call('/icon-512.png')).status).toBe(200);
    expect((await call('/icon-512.png?x=1', { host: 'evil.example.com' })).status).toBe(403);
    expect((await call('/')).status).toBe(401);
    expect((await call('/api/health')).status).toBe(401);
  });

  it('lets basic auth in and hands out a 30 day session cookie', async () => {
    const { call, now } = make();
    const res = await call('/api/health', { authorization: basic('agc', PASSWORD) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${cookieAt(now.t)};`);
    expect(cookie).toMatch(/Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
  });

  it('accepts the session cookie without a password, renews it on page loads and once it is a day old', async () => {
    const { call, now } = make();
    const cookie = `theme=dark; ${cookieAt(now.t)}`;
    const api = await call('/api/health', { cookie });
    expect(api.status).toBe(200);
    expect(api.headers.get('set-cookie')).toBeNull();
    const page = await call('/inbox', { cookie, 'sec-fetch-dest': 'document' });
    expect(page.status).toBe(200);
    expect(page.headers.get('set-cookie')).toContain(SESSION_COOKIE);
    expect((await call('/api/health', { cookie: cookieAt(now.t, 0, 'other-password-123') })).status).toBe(401);

    const old = await call('/api/health', { cookie: cookieAt(now.t, SESSION_RENEW_AFTER) });
    expect(old.status).toBe(200);
    expect(old.headers.get('set-cookie')).toContain(`${cookieAt(now.t)};`);
  });

  it('refuses an expired, a stretched and an old-format cookie', async () => {
    const { call, now } = make();
    const fresh = cookieAt(now.t);
    expect((await call('/api/health', { cookie: fresh })).status).toBe(200);
    now.t += SESSION_MAX_AGE * 1000;
    expect((await call('/api/health', { cookie: fresh })).status).toBe(401);
    const [, sig] = sessionToken(PASSWORD, Math.floor(now.t / 1000) + 10).split('.');
    expect((await call('/api/health', { cookie: `${SESSION_COOKIE}=${Math.floor(now.t / 1000) + 999999}.${sig}` })).status).toBe(401);
    expect((await call('/api/health', { cookie: `${SESSION_COOKIE}=LJ0n0ZqkAbCdEfGhIjKlMnOpQrStUvWxYz012345678` })).status).toBe(401);
    expect(sessionLeft(sessionToken(PASSWORD, 2000), PASSWORD, 1_000_000)).toBe(1000);
    expect(sessionLeft(sessionToken(PASSWORD, 2000), 'other', 1_000_000)).toBeNull();
  });

  it('hides the process id and the data folder from a remote user', async () => {
    const { call, now } = make();
    const remote = (await (await call('/api/health', { cookie: cookieAt(now.t) })).json()) as Record<string, unknown>;
    expect(remote.ok).toBe(true);
    expect(remote).not.toHaveProperty('pid');
    expect(remote).not.toHaveProperty('dataDir');
    const local = (await setup().json('GET', '/api/health')).body as Record<string, unknown>;
    expect(local.pid).toBe(process.pid);
    expect(local.dataDir).toBe('/tmp/agc-test');
  });

  it('keeps the origin check for writes behind the entry', async () => {
    const { call } = make();
    const post = (origin: string) => call('/api/hooks/Stop', { cookie: cookieAt(1_000_000), origin, 'content-type': 'application/json' }, { method: 'POST', body: '{}' });
    expect((await post(URL_)).status).toBe(204);
    expect((await post('https://evil.example.com')).status).toBe(403);
  });

  it('does not lock on a browser repeating one stale password', async () => {
    const { call } = make();
    for (let i = 0; i < MAX_FAILURES * 3; i++) expect((await call('/api/health', { authorization: basic('agc', 'old-password') })).status).toBe(401);
    expect((await call('/api/health', { authorization: basic('agc', PASSWORD) })).status).toBe(200);
  });

  it('locks wrong sign-ins after too many different failures, never the right password, and unlocks later', async () => {
    const { call, now } = make();
    for (let i = 0; i < MAX_FAILURES; i++) expect((await call('/api/health', { authorization: basic('agc', `bad-${i}`) })).status).toBe(401);
    expect((await call('/api/health', { authorization: basic('agc', 'bad-again') })).status).toBe(429);
    expect((await call('/api/health', { authorization: basic('root', PASSWORD) })).status).toBe(429);
    expect((await call('/api/health', { authorization: basic('agc', PASSWORD) })).status).toBe(200);
    expect((await call('/api/health', { cookie: cookieAt(now.t) })).status).toBe(200);
    now.t += LOCK_MS + 1;
    expect((await call('/api/health', { authorization: basic('agc', 'bad-again') })).status).toBe(401);
    expect((await call('/api/health', { authorization: basic('agc', PASSWORD) })).status).toBe(200);
  });

  it('locks only the client that failed', async () => {
    const { call } = make();
    const from = (ip: string, password: string) => call('/api/health', { authorization: basic('agc', password), 'x-forwarded-for': ip });
    for (let i = 0; i < MAX_FAILURES; i++) expect((await from('203.0.113.7', `bad-${i}`)).status).toBe(401);
    expect((await from('203.0.113.7', 'bad-more')).status).toBe(429);
    expect((await from('198.51.100.2', 'bad-more')).status).toBe(401);
    expect((await from('198.51.100.2, 203.0.113.7', 'bad-more')).status).toBe(429);
    expect((await from('203.0.113.7', PASSWORD)).status).toBe(200);
  });
});

describe('remote entry config', () => {
  it('needs a public url and a password file', () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-remote-'));
    const file = { remote: { url: 'https://agents.example.com', user: 'me', entryPort: 9100 } };
    expect(remoteEntryConfig(file, home, 7788)).toBeNull();
    mkdirSync(join(home, 'remote'));
    writeFileSync(join(home, 'remote', 'password'), ' short \n');
    expect(remoteEntryConfig(file, home, 7788)).toBeNull();
    writeFileSync(join(home, 'remote', 'password'), `${PASSWORD}\n`);
    expect(remoteEntryConfig(file, home, 7788)).toEqual({ port: 9100, user: 'me', password: PASSWORD });
    expect(remoteEntryConfig({ remote: { url: 'https://agents.example.com', entryPort: 7788 } }, home, 7788)).toEqual({ port: 7789, user: 'agc', password: PASSWORD });
    expect(remoteEntryConfig({}, home, 7788)).toBeNull();
    expect(remoteEntryConfig({ remote: { url: 'http://agents.example.com' } }, home, 7788)).toBeNull();
  });
});
