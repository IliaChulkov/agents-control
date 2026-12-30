import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Card } from '../../shared/types.js';
import { tick } from '../test/helpers.js';
import { pushConfig, remoteConfig } from './config.js';
import { ALL_REASONS, Push, pushMessage, type PushConfig } from './push.js';

const NTFY = { server: 'http://ntfy.test', topic: 'agc-topic', token: null };

function card(over: Partial<Card> = {}): Card {
  return { id: 'c1', title: 'ABC-12 фильтры', activity: 'running', attention: null, hidden: false, ask: null, summary: 'чинит фильтры', projectName: 'shop-web', lastEventAt: 0, ...over } as Card;
}

const idle: { ms: number | null } = { ms: null };

function make(config: Partial<PushConfig> = {}) {
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const push = new Push({
    config: { ntfy: NTFY, reasons: ALL_REASONS, delayMs: 5, idleMs: 0, skillState: null, muted: null, flag: null, ...config },
    idle: async () => idle.ms,
    baseUrl: 'https://agents.example.com/',
    fetch: async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
  });
  return { push, sent };
}

describe('push', () => {
  it('checks the ntfy switch at reminder time and links to Projects', async () => {
    const flag = join(mkdtempSync(join(tmpdir(), 'agc-push-')), 'on');
    const { push, sent } = make({ flag });
    await push.awakeExpiring(10);
    push.setOn(true);
    await push.awakeExpiring(10);
    await push.awakeExpiring(1);
    push.setOn(false);
    await push.awakeExpiring(10);
    expect(sent).toHaveLength(2);
    expect(sent[1].body.message).toContain('1 минуту');
    expect(sent[0].body).toMatchObject({
      topic: NTFY.topic,
      message: expect.stringContaining('10 минут'),
      click: 'https://agents.example.com/projects',
    });
  });

  it('sends one ntfy message when a known card starts waiting', async () => {
    const { push, sent } = make();
    push.onCard(card());
    push.onCard(card({ activity: 'attention', attention: 'question', ask: 'делаем A или B?' }));
    push.onCard(card({ activity: 'attention', attention: 'question', ask: 'делаем A или B?' }));
    await tick(20);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('http://ntfy.test');
    expect(sent[0].body).toEqual({
      topic: 'agc-topic',
      title: 'Вопрос: ABC-12 фильтры',
      message: 'делаем A или B?\nshop-web',
      click: 'https://agents.example.com/cards/c1',
      priority: 4,
      tags: ['question'],
    });
  });

  it('skips cards seen for the first time, answered before the delay, hidden or filtered out', async () => {
    const { push, sent } = make({ reasons: ['question'] });
    push.onCard(card({ id: 'a', activity: 'attention', attention: 'question' }));
    push.onCard(card({ id: 'b' }));
    push.onCard(card({ id: 'b', activity: 'attention', attention: 'question' }));
    push.onCard(card({ id: 'b' }));
    push.onCard(card({ id: 'c' }));
    push.onCard(card({ id: 'c', activity: 'attention', attention: 'answered' }));
    push.onCard(card({ id: 'd' }));
    push.onCard(card({ id: 'd', activity: 'attention', attention: 'question', hidden: true }));
    push.onCard(card({ id: 'e' }));
    push.onCard(card({ id: 'e', activity: 'attention', attention: 'question' }));
    push.onRemoved('e');
    await tick(20);
    expect(sent).toHaveLength(0);
  });

  it('is off without ntfy and adds the token header', async () => {
    const off = make({ ntfy: null });
    off.push.onCard(card());
    off.push.onCard(card({ activity: 'attention', attention: 'vote' }));
    await tick(20);
    expect(off.sent).toHaveLength(0);
    const on = make({ ntfy: { ...NTFY, token: 'tk' } });
    await on.push.send(card({ activity: 'attention', attention: 'answered' }));
    expect(on.sent[0].headers.authorization).toBe('Bearer tk');
    expect(on.sent[0].body.priority).toBe(3);
  });

  it('stays quiet while the user is at the computer', async () => {
    const waiting = card({ activity: 'attention', attention: 'question' });
    const run = async (ms: number | null, idleMs: number) => {
      idle.ms = ms;
      const { push, sent } = make({ idleMs });
      push.onCard(card());
      push.onCard(waiting);
      await tick(20);
      return sent.length;
    };
    expect(await run(5_000, 120_000)).toBe(0);
    expect(await run(300_000, 120_000)).toBe(1);
    expect(await run(null, 120_000)).toBe(1);
    expect(await run(5_000, 0)).toBe(1);
    idle.ms = null;
  });

  it('checks again later when the user was at the computer', async () => {
    idle.ms = 10;
    const { push, sent } = make({ idleMs: 40 });
    push.onCard(card());
    push.onCard(card({ activity: 'attention', attention: 'question' }));
    await tick(15);
    expect(sent).toHaveLength(0);
    idle.ms = 100;
    await tick(60);
    expect(sent).toHaveLength(1);
    idle.ms = 10;
    push.onCard(card({ activity: 'attention', attention: 'plan' }));
    await tick(15);
    push.onCard(card());
    idle.ms = 100;
    await tick(60);
    expect(sent).toHaveLength(1);
    idle.ms = null;
  });

  it('skips a session muted in the ntfy skill', async () => {
    const muted = join(mkdtempSync(join(tmpdir(), 'agc-ntfy-muted-')), 'muted.json');
    writeFileSync(muted, JSON.stringify(['TAB-1']));
    const run = async (agtermSessionId: string | null) => {
      const { push, sent } = make({ muted });
      push.onCard(card({ agtermSessionId }));
      push.onCard(card({ agtermSessionId, activity: 'attention', attention: 'question' }));
      await tick(20);
      return sent.length;
    };
    expect(await run('TAB-1')).toBe(0);
    expect(await run('TAB-2')).toBe(1);
    expect(await run(null)).toBe(1);
  });

  it('skips a card the ntfy skill has just notified about', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-ntfy-state-'));
    const state = join(dir, 'state.json');
    const run = async (history: unknown) => {
      writeFileSync(state, JSON.stringify({ history }));
      const { push, sent } = make({ skillState: state });
      push.onCard(card());
      push.onCard(card({ activity: 'attention', attention: 'question' }));
      await tick(20);
      return sent.length;
    };
    const now = Date.now() / 1000;
    expect(await run([{ ts: now - 10, session: 'c1', kind: 'ask' }])).toBe(0);
    expect(await run([{ ts: now - 10, session: 'other', kind: 'ask' }])).toBe(1);
    expect(await run([{ ts: now - 3600, session: 'c1', kind: 'ask' }])).toBe(1);
    expect(await run('broken')).toBe(1);
  });

  it('follows the ntfy skill on and off switch', async () => {
    const flag = join(mkdtempSync(join(tmpdir(), 'agc-ntfy-flag-')), 'enabled');
    const { push, sent } = make({ flag });
    expect(push.switchable).toBe(true);
    expect(push.on).toBe(false);
    push.onCard(card());
    push.onCard(card({ activity: 'attention', attention: 'question' }));
    await tick(20);
    expect(sent).toHaveLength(0);
    expect(push.setOn(true)).toBe(true);
    expect(existsSync(flag)).toBe(true);
    push.onCard(card({ activity: 'attention', attention: 'plan' }));
    await tick(20);
    expect(sent).toHaveLength(1);
    push.onCard(card({ activity: 'attention', attention: 'question' }));
    expect(push.setOn(false)).toBe(false);
    await tick(20);
    expect(sent).toHaveLength(1);
    expect(existsSync(flag)).toBe(false);
    expect(make().push.switchable).toBe(false);
  });

  it('sends a test message that opens the inbox', async () => {
    const { push, sent } = make();
    expect(await push.test()).toBe(true);
    expect(sent[0].body).toMatchObject({ topic: 'agc-topic', click: 'https://agents.example.com/inbox' });
    expect(await make({ ntfy: null }).push.test()).toBe(false);
  });

  it('pushes for a card first seen after a restart when its event is new', async () => {
    const { push, sent } = make();
    push.onCard(card({ id: 'old', activity: 'attention', attention: 'question', lastEventAt: 1 }));
    push.onCard(card({ id: 'new', activity: 'attention', attention: 'answered', lastEventAt: Date.now() + 1000 }));
    await tick(20);
    expect(sent.map((m) => m.body.click)).toEqual(['https://agents.example.com/cards/new']);
  });

  it('names the machine in the title', () => {
    expect(pushMessage(card({ attention: 'vote' }), 'http://x', 't', 'mac-mini').title).toBe('Голосование · mac-mini: ABC-12 фильтры');
  });

  it('builds the message from the summary when there is no ask line', () => {
    expect(pushMessage(card({ attention: 'plan', projectName: null }), 'http://127.0.0.1:7788', 't').message).toBe('чинит фильтры');
  });
});

describe('push and remote config', () => {
  it('parses explicit ntfy, reasons and delay', () => {
    expect(pushConfig({})).toEqual({ ntfy: null, skillState: null, muted: null, flag: null, reasons: ALL_REASONS, delayMs: 20_000, idleMs: 120_000 });
    expect(pushConfig({ push: { ntfy: { server: 'https://n.test/', topic: 'x_1' }, reasons: ['vote', 'nope'], delaySec: 0, idleSec: 0 } })).toEqual({
      ntfy: { server: 'https://n.test', topic: 'x_1', token: null },
      skillState: null,
      muted: null,
      flag: null,
      reasons: ['vote'],
      delayMs: 0,
      idleMs: 0,
    });
    expect(pushConfig({ push: { ntfy: { server: 'ftp://n.test', topic: 'x' } } }).ntfy).toBeNull();
  });

  it('reuses the claude-ntfy config with ntfy: true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-ntfy-'));
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ server: 'http://192.0.2.1', topic: 'claude-abc' }));
    const shared = pushConfig({ push: { ntfy: true } }, { CLAUDE_NTFY_DIR: dir });
    expect(shared.ntfy).toEqual({ server: 'http://192.0.2.1', topic: 'claude-abc', token: null });
    expect(shared.skillState).toBe(join(dir, 'state.json'));
    expect(shared.flag).toBe(join(dir, 'enabled'));
    expect(shared.muted).toBe(join(dir, 'muted.json'));
    expect(pushConfig({ push: { ntfy: true } }, { CLAUDE_NTFY_DIR: join(dir, 'missing') }).ntfy).toBeNull();
  });

  it('parses the remote block', () => {
    expect(remoteConfig({})).toEqual({ url: null, name: null, color: null });
    expect(remoteConfig({ remote: { url: 'https://agents.example.com/', name: 'mbp', color: '#2a6f4e' } })).toEqual({ url: 'https://agents.example.com', name: 'mbp', color: '#2a6f4e' });
    expect(remoteConfig({ remote: { url: 'javascript:alert(1)', color: 'red' } })).toEqual({ url: null, name: null, color: null });
  });
});
