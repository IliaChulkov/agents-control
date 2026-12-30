import { execFile } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import type { AttentionReason, Card } from '../../shared/types.js';
import { plural, t } from '../../shared/i18n.js';

export interface NtfyTarget {
  server: string;
  topic: string;
  token: string | null;
}

export interface PushConfig {
  ntfy: NtfyTarget | null;
  reasons: AttentionReason[];
  delayMs: number;
  idleMs: number;
  skillState: string | null;
  muted: string | null;
  flag: string | null;
}

export const ALL_REASONS: AttentionReason[] = ['question', 'plan', 'permission', 'blocked', 'vote', 'answered'];

const LABEL: Record<AttentionReason, () => string> = {
  question: () => t('Вопрос'),
  plan: () => t('План на согласование'),
  permission: () => t('Разрешение'),
  blocked: () => t('Заблокирован'),
  vote: () => t('Голосование'),
  answered: () => t('Ответил'),
};

const TAGS: Record<AttentionReason, string> = {
  question: 'question',
  plan: 'clipboard',
  permission: 'lock',
  blocked: 'rotating_light',
  vote: 'ballot_box',
  answered: 'speech_balloon',
};

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;

export type IdleProbe = () => Promise<number | null>;

export const macIdleMs: IdleProbe = () =>
  new Promise((resolve) => {
    execFile('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      const m = err ? null : /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout);
      resolve(m ? Math.floor(Number(m[1]) / 1e6) : null);
    });
  });

export const SKILL_WINDOW_MS = 90_000;

export function skillMuted(file: string, agtermSessionId: string | null): boolean {
  if (!agtermSessionId) return false;
  try {
    const ids = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(ids) && ids.includes(agtermSessionId);
  } catch {
    return false;
  }
}

export function skillNotified(stateFile: string, sessionId: string, sinceMs: number, now = Date.now()): boolean {
  try {
    const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { history?: { ts?: number; session?: string }[] };
    return (state.history ?? []).some((h) => h.session === sessionId && typeof h.ts === 'number' && now - h.ts * 1000 < sinceMs);
  } catch {
    return false;
  }
}

export interface PushOptions {
  config: PushConfig;
  baseUrl: string;
  fetch?: Fetch;
  idle?: IdleProbe;
  machine?: string | null;
  now?: () => number;
  log?: (msg: string) => void;
}

function flat(text: string | null, max = 300): string {
  if (!text) return '';
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function pushMessage(card: Card, baseUrl: string, topic: string, machine: string | null = null) {
  const reason = card.attention ?? 'answered';
  const body = [flat(card.ask) || flat(card.summary), card.projectName].filter(Boolean).join('\n');
  return {
    topic,
    title: `${LABEL[reason]()}${machine ? ` · ${machine}` : ''}: ${flat(card.title, 120)}`,
    message: body || LABEL[reason](),
    click: `${baseUrl.replace(/\/+$/, '')}/cards/${encodeURIComponent(card.id)}`,
    priority: reason === 'answered' ? 3 : 4,
    tags: [TAGS[reason]],
  };
}

export class Push {
  private readonly attention = new Map<string, AttentionReason | null>();
  private readonly cards = new Map<string, Card>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly fetch: Fetch;

  private readonly startedAt: number;

  constructor(private readonly opts: PushOptions) {
    this.startedAt = (opts.now ?? Date.now)();
    this.fetch = opts.fetch ?? ((url, init) => globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(5000) }));
  }

  get enabled(): boolean {
    return this.opts.config.ntfy != null;
  }

  get on(): boolean {
    const { flag } = this.opts.config;
    return this.enabled && (!flag || existsSync(flag));
  }

  get switchable(): boolean {
    return this.enabled && this.opts.config.flag != null;
  }

  setOn(on: boolean): boolean {
    const { flag } = this.opts.config;
    if (!this.enabled || !flag) return this.on;
    if (on) writeFileSync(flag, `${new Date().toISOString().slice(0, 19)}\n`);
    else if (existsSync(flag)) unlinkSync(flag);
    if (!on) for (const id of [...this.timers.keys()]) this.cancel(id);
    return this.on;
  }

  onCard(card: Card): void {
    if (!this.enabled) return;
    const known = this.attention.has(card.id) || card.lastEventAt > this.startedAt;
    const prev = this.attention.get(card.id) ?? null;
    const next = card.activity === 'attention' && !card.hidden ? card.attention : null;
    this.attention.set(card.id, next);
    this.cards.set(card.id, card);
    if (next === prev) return;
    this.cancel(card.id);
    if (!known || !next || !this.opts.config.reasons.includes(next)) return;
    this.schedule(card.id, next, this.opts.config.delayMs, this.now());
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  private schedule(id: string, reason: AttentionReason, delayMs: number, since: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.fire(id, reason, since);
    }, delayMs);
    timer.unref?.();
    this.timers.set(id, timer);
  }

  private async fire(id: string, reason: AttentionReason, since: number): Promise<void> {
    if (!this.on || this.attention.get(id) !== reason) return;
    const { idleMs, delayMs, skillState, muted } = this.opts.config;
    if (idleMs > 0) {
      const idle = await (this.opts.idle ?? macIdleMs)();
      if (idle != null && idle < idleMs) {
        if (this.on && this.attention.get(id) === reason && !this.timers.has(id)) this.schedule(id, reason, Math.max(idleMs - idle, delayMs), since);
        return;
      }
    }
    const current = this.cards.get(id);
    if (!current || this.attention.get(id) !== reason) return;
    if (muted && skillMuted(muted, current.agtermSessionId)) return;
    if (skillState && skillNotified(skillState, id, this.now() - since + SKILL_WINDOW_MS)) return;
    await this.send(current);
  }

  onRemoved(id: string): void {
    this.cancel(id);
    this.attention.delete(id);
    this.cards.delete(id);
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private cancel(id: string): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }

  async send(card: Card): Promise<void> {
    const ntfy = this.opts.config.ntfy;
    if (ntfy) await this.publish(pushMessage(card, this.opts.baseUrl, ntfy.topic, this.opts.machine ?? null));
  }

  async awakeExpiring(minutes: number): Promise<void> {
    const ntfy = this.opts.config.ntfy;
    if (!ntfy || !this.on) return;
    const title = t('Не засыпать');
    await this.publish({
      topic: ntfy.topic,
      title: this.opts.machine ? `${title} · ${this.opts.machine}` : title,
      message: t('Через {minutes} {unit} таймер закончится, и Мак сможет уснуть. Нажми, чтобы открыть «Проекты» и продлить таймер.', {
        minutes,
        unit: plural(minutes, 'минуту', 'минуты', 'минут'),
      }),
      click: `${this.opts.baseUrl.replace(/\/+$/, '')}/projects`,
      priority: 3,
      tags: ['alarm_clock'],
    });
  }

  async test(): Promise<boolean> {
    const ntfy = this.opts.config.ntfy;
    if (!ntfy) return false;
    const base = this.opts.baseUrl.replace(/\/+$/, '');
    return this.publish({ topic: ntfy.topic, title: this.opts.machine ? t('Тест: agents-control · {machine}', { machine: this.opts.machine }) : t('Тест: agents-control'), message: `${t('Пуши работают. Тап откроет входящие')}\n${base}`, click: `${base}/inbox`, priority: 3, tags: ['test_tube'] });
  }

  private async publish(body: Record<string, unknown>): Promise<boolean> {
    const ntfy = this.opts.config.ntfy;
    if (!ntfy) return false;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (ntfy.token) headers.authorization = `Bearer ${ntfy.token}`;
    try {
      const res = await this.fetch(ntfy.server.replace(/\/+$/, ''), { method: 'POST', headers, body: JSON.stringify(body) });
      if (!res.ok) this.opts.log?.(`[push] ntfy returned ${res.status}`);
      return res.ok;
    } catch (err) {
      this.opts.log?.(`[push] ntfy failed: ${(err as Error).message}`);
      return false;
    }
  }
}
