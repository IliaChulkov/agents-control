import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export interface RemoteEntryConfig {
  port: number;
  user: string;
  password: string;
}

export interface RemoteGateOptions {
  url: string;
  user: string;
  password: string;
  name?: string | null;
  now?: () => number;
  /** How long a locked client waits for its 429: wrong guesses can't be tried fast. */
  lockDelayMs?: number;
  log?: (msg: string) => void;
}

export const SESSION_COOKIE = 'agc_session';
export const PUBLIC_PATHS = new Set(['/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png']);
/** A device stays signed in for 30 days after its last visit: the cookie carries its own expiry and is renewed while the board is in use. */
export const SESSION_MAX_AGE = 30 * 24 * 3600;
/** A cookie older than this is replaced on any request, so an installed app that never reloads the page stays signed in. */
export const SESSION_RENEW_AFTER = 24 * 3600;
export const MAX_FAILURES = 8;
export const LOCK_MS = 5 * 60_000;
export const LOCK_DELAY_MS = 1000;

function same(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/**
 * `<expiry in seconds>.<HMAC of it keyed by the password>`. The server keeps no list of sessions: a new password
 * (`agc remote password --rotate`) makes every cookie of every device invalid, and a cookie past its expiry is refused even if a browser kept it.
 */
export function sessionToken(password: string, expiresAt: number): string {
  return `${expiresAt}.${createHmac('sha256', password).update(`agc-session-v2:${expiresAt}`).digest('base64url')}`;
}

/** Seconds the cookie has left, or null when it is forged, expired or made with another password. */
export function sessionLeft(token: string, password: string, nowMs: number): number | null {
  const m = /^(\d{1,12})\.[A-Za-z0-9_-]+$/.exec(token);
  if (!m) return null;
  const expiresAt = Number(m[1]);
  if (!same(token, sessionToken(password, expiresAt))) return null;
  const left = expiresAt - Math.floor(nowMs / 1000);
  return left > 0 ? left : null;
}

function cookieValue(header: string | null, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function basicCredentials(header: string | null): { user: string; password: string } | null {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? '');
  if (!m) return null;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  return i < 0 ? null : { user: decoded.slice(0, i), password: decoded.slice(i + 1) };
}

function clientOf(req: Request): string {
  const hops = (req.headers.get('x-forwarded-for') ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  return hops.at(-1) ?? 'direct';
}

export class RemoteGate {
  private readonly host: string;
  private readonly realm: string;
  private failures = new Map<string, { client: string; at: number }>();

  constructor(private readonly opts: RemoteGateOptions) {
    this.host = new URL(opts.url).host;
    this.realm = `agents${opts.name ? ` ${opts.name.replace(/[^\w -]/g, '')}` : ''}`;
  }

  private cookie(now: number): string {
    return `${SESSION_COOKIE}=${sessionToken(this.opts.password, Math.floor(now / 1000) + SESSION_MAX_AGE)}; Path=/; Max-Age=${SESSION_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`;
  }

  private deny(status: 401 | 403 | 429, text: string): Response {
    const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' };
    if (status === 401) headers['WWW-Authenticate'] = `Basic realm="${this.realm}", charset="UTF-8"`;
    return new Response(text, { status, headers });
  }

  check(req: Request): { response: Response } | { cookie: string | null } {
    if (req.headers.get('host') !== this.host) return { response: this.deny(403, 'forbidden host') };
    if (req.method === 'GET' && PUBLIC_PATHS.has(new URL(req.url).pathname)) return { cookie: null };
    const now = (this.opts.now ?? Date.now)();
    const session = cookieValue(req.headers.get('cookie'), SESSION_COOKIE);
    const left = session ? sessionLeft(session, this.opts.password, now) : null;
    if (left != null) {
      const renew = req.headers.get('sec-fetch-dest') === 'document' || SESSION_MAX_AGE - left >= SESSION_RENEW_AFTER;
      return { cookie: renew ? this.cookie(now) : null };
    }
    const creds = basicCredentials(req.headers.get('authorization'));
    if (!creds) return { response: this.deny(401, 'authorization required') };
    // The right password always gets in, also while the client is locked: a neighbour behind the same address
    // who keeps guessing can't lock the owner out. Only wrong attempts are counted and slowed down.
    const userOk = same(creds.user, this.opts.user);
    const passwordOk = same(creds.password, this.opts.password);
    if (userOk && passwordOk) return { cookie: this.cookie(now) };
    const client = clientOf(req);
    for (const [key, f] of this.failures) if (now - f.at >= LOCK_MS) this.failures.delete(key);
    const failed = () => [...this.failures.values()].filter((f) => f.client === client).length;
    if (failed() >= MAX_FAILURES) return { response: this.deny(429, 'too many failed attempts, try again later') };
    const key = createHash('sha256').update(`${client}\n${creds.user}\n${creds.password}`).digest('hex');
    if (!this.failures.has(key)) {
      this.failures.set(key, { client, at: now });
      const n = failed();
      this.opts.log?.(`[remote] failed sign-in from ${client} (${n} different in the last ${LOCK_MS / 60_000} min)${n >= MAX_FAILURES ? ', locked' : ''}`);
    }
    return { response: this.deny(401, 'authorization required') };
  }

  async handle(req: Request, next: (req: Request) => Response | Promise<Response>): Promise<Response> {
    const verdict = this.check(req);
    if ('response' in verdict) {
      const wait = verdict.response.status === 429 ? (this.opts.lockDelayMs ?? LOCK_DELAY_MS) : 0;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return verdict.response;
    }
    const res = await next(req);
    if (!verdict.cookie) return res;
    const headers = new Headers(res.headers);
    headers.append('Set-Cookie', verdict.cookie);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}
