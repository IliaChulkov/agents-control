import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HandoffTarget } from '../../shared/types.js';
import { setup, type SetupOptions } from '../test/helpers.js';
import { markOrigins } from './origins.js';
import { AgtermWatcher, parseTrees } from './agterm.js';

async function pair(options?: SetupOptions) {
  const t = setup(options);
  for (const id of ['source', 'target']) {
    const tab = 'tab-' + id;
    t.agterm.tabs.set(tab, id);
    t.agterm.screens.set(tab, '❯ ');
    await t.req('POST', '/api/hooks/SessionStart', {
      session_id: id, cwd: '/work/' + id, hook_event_name: 'SessionStart',
    }, { 'X-Agterm-Session': tab, 'X-Agterm-Pane': 'left' });
  }
  const targets = async () => (await t.json<HandoffTarget[]>('GET', '/api/cards/source/handoff-targets')).body;
  const send = (key: string, task = 'Continue the migration', note?: string) =>
    t.json('POST', '/api/cards/source/handoff', { key, task, note });
  return { ...t, targets, send };
}

describe('handoff', () => {
  it('sends the reviewed text and note only to the chosen open session and links back to the source', async () => {
    const t = await pair();
    t.services.sessions.update('source', { title: 'Private text removed from the draft', agterm_tab_name: 'Private tab' });
    t.services.sessions.update('target', { agent: 'codex', status: 'active' });
    const targets = await t.targets();
    expect(targets).toMatchObject([{ id: 'target', agent: 'codex', busy: true, blocked: false }]);
    const { body } = await t.send(targets[0].key, 'New task', 'Run tests');
    expect(body).toMatchObject({ delivered: true, sessionId: 'target' });
    expect(body.text).toContain('New task');
    expect(body.text).toContain('Run tests');
    expect(JSON.stringify(body)).not.toContain('Private');
    expect(t.agterm.sent).toEqual([{ target: 'tab-target', pane: 'left', text: body.text }]);
    expect(t.agterm.created).toHaveLength(0);
    expect(t.agterm.interrupted).toHaveLength(0);
    const chat = markOrigins(t.db, 'target', { total: 1, items: [{ i: 0, kind: 'user', text: body.text, ts: null }] });
    expect(chat.items[0]).toMatchObject({ from: { kind: 'handoff', sessionId: 'source' } });
  });

  it('rejects self, empty tasks, changed sessions, dialogs and closed tabs without sending keystrokes', async () => {
    const t = await pair();
    const [{ key }] = await t.targets();
    const [self] = t.services.cards.handoffTargets('target');
    expect((await t.send(self.key)).status).toBe(409);
    expect((await t.send(key, '  ')).status).toBe(400);
    expect((await t.send(key, 'a'.repeat(5001))).status).toBe(400);
    t.services.sessions.update('target', { status: 'waiting', waiting_reason: 'question' });
    expect((await t.targets())[0].blocked).toBe(true);
    expect((await t.send(key)).status).toBe(409);
    t.services.sessions.update('target', { status: 'idle', transcript_path: '/work/new.jsonl' });
    expect((await t.send(key)).status).toBe(409);
    const [current] = await t.targets();
    t.agterm.tabs.delete('tab-target');
    expect(await t.targets()).toEqual([]);
    expect((await t.send(current.key)).status).toBe(409);
    expect(t.agterm.sent).toHaveLength(0);
    expect(t.agterm.keyed).toHaveLength(0);
  });

  it('rechecks the recipient after the live terminal refresh', async () => {
    const t = await pair();
    const [{ key }] = await t.targets();
    Object.assign(t.agterm, { refresh: async () => t.services.sessions.update('target', { status: 'waiting' }) });
    expect((await t.send(key)).body.delivered).toBe(false);
    expect(t.agterm.sent).toHaveLength(0);
  });

  it('keeps the recipient when cwd changes but rejects a different agent in the same tab', async () => {
    const t = await pair();
    const [{ key }] = await t.targets();
    t.services.sessions.update('target', { cwd: '/work/target/server' });
    expect((await t.targets())[0].key).toBe(key);
    Object.assign(t.agterm, { refresh: async () => t.agterm.foregrounds.set('tab-target:left', 'codex') });
    expect((await t.send(key)).body.delivered).toBe(false);
    expect(t.agterm.sent).toHaveLength(0);
  });

  it('tracks a swapped split by pane ID and invalidates the old selection', async () => {
    const t = await pair();
    t.services.sessions.update('target', { agterm_pane_id: 'original' });
    const snap = parseTrees([{ result: { tree: { workspaces: [{ sessions: [{
      id: 'tab-target', hasSplit: true, foreground: ['claude'], splitForeground: ['claude'],
      surfaces: [{ kind: 'left', paneID: 'original' }, { kind: 'right', paneID: 'other' }],
    }] }] } } }]);
    Object.assign(t.agterm, { current: () => snap });
    const [{ key }] = await t.targets();
    snap.panes[0].paneId = 'other';
    snap.panes[1].paneId = 'original';
    expect((await t.send(key)).status).toBe(409);
    const [moved] = await t.targets();
    expect(moved.pane).toBe('right');
    expect((await t.send(moved.key)).body.delivered).toBe(true);
    expect(t.agterm.sent).toMatchObject([{ pane: 'right' }]);
  });

  it.each([['codex', 'exec'], ['claude', '-p'], ['claude', '--print']])('omits noninteractive %s %s', async (agent, flag) => {
    const t = await pair();
    t.services.sessions.update('target', { agent });
    const snap = parseTrees([{ result: { tree: { workspaces: [{ sessions: [
      { id: 'tab-target', foreground: [agent, flag] },
    ] }] } } }]);
    Object.assign(t.agterm, { current: () => snap });
    expect(await t.targets()).toEqual([]);
  });

  it('checks the live terminal dialog before paste and again before Enter', async () => {
    const t = await pair();
    const [{ key }] = await t.targets();
    const screen = 'Allow action?\n❯ 1. Yes\n  2. No\n\nEnter to confirm · Esc to cancel';
    t.agterm.screens.set('tab-target', screen);
    expect((await t.send(key)).body.delivered).toBe(false);
    t.agterm.screens.set('tab-target', '❯ ');
    let checks = 0;
    Object.assign(t.agterm, { refresh: async () => {
      if (++checks === 2) t.agterm.screens.set('tab-target', screen);
    } });
    expect((await t.send(key)).body.delivered).toBe(false);
    expect(t.agterm.sent).toHaveLength(0);
    t.services.sessions.update('target', { agterm_status: 'blocked' });
    expect((await t.targets())[0].blocked).toBe(true);
  });

  it.each(['codex', 'claude'])('protects unsent %s drafts while allowing ghost suggestions', async (agent) => {
    const t = await pair();
    t.services.sessions.update('target', { agent });
    const [{ key }] = await t.targets();
    const rule = '─'.repeat(40);
    t.agterm.screens.set('tab-target', agent === 'codex' ? '› pending' : [rule, '❯ pending', rule].join('\n'));
    t.agterm.cursors.set('tab-target', 9);
    expect((await t.send(key)).body.delivered).toBe(false);
    expect(t.agterm.sent).toHaveLength(0);
    t.agterm.cursors.set('tab-target', 2);
    expect((await t.send(key)).body.delivered).toBe(true);
  });

  it('validates after waiting behind another send in the actual typing queue', async () => {
    const watcher = new AgtermWatcher({ bin: '/usr/bin/false', onSnapshot() {} });
    let release!: () => void;
    const order: string[] = [];
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const first = watcher.send('tab', 'left', 'first', { beforeInput: async () => { await wait; order.push('first'); throw Error('stopped'); } });
    const second = watcher.send('tab', 'left', 'next', { beforeInput: async () => { order.push('second'); throw Error('changed'); } });
    release();
    await expect(first).rejects.toThrow('stopped');
    await expect(second).rejects.toThrow('changed');
    expect(order).toEqual(['first', 'second']);
  });

  it('falls back to the latest request without an outdated answer when summaries are disabled', async () => {
    const t = await pair();
    t.services.sessions.update('source', { last_prompt: 'Fresh request', last_prompt_at: 2, last_message: 'Old answer', last_message_at: 1 });
    expect((await t.json('POST', '/api/cards/source/handoff-draft')).body).toEqual({ task: 'Fresh request', generated: false });
  });

  it('prefers a newer hook over a lagging transcript and never treats shell commands as requests', async () => {
    const t = await pair();
    t.services.sessions.update('source', { last_prompt: 'Recent request', last_prompt_at: 3000 });
    const row = t.services.sessions.row('source')!;
    const result = await t.services.summarizer.handoffDraft(row, new AbortController().signal, [
      { i: 0, kind: 'user', text: 'Old request', ts: new Date(1000).toISOString() },
      { i: 1, kind: 'assistant', text: 'Old answer', ts: new Date(2000).toISOString() },
      { i: 2, kind: 'user', via: 'bash', text: 'private command', ts: new Date(4000).toISOString() },
    ]);
    expect(result).toEqual({ task: 'Recent request', generated: false });
  });

  it('retains the user request outside the tail and omits shell text from the model input', async () => {
    let input = '';
    const t = await pair({ summarizer: { runner: { async run(prompt) {
      input = prompt;
      return JSON.stringify({ result: 'Draft' });
    } } } });
    const row = t.services.sessions.row('source')!;
    await t.services.summarizer.handoffDraft(row, new AbortController().signal, [
      { i: 0, kind: 'user', text: 'Original constraint', ts: null },
      ...Array.from({ length: 6 }, (_, i) => ({ i: i + 1, kind: 'assistant' as const, text: 'x'.repeat(4000), ts: null })),
      { i: 7, kind: 'user', via: 'bash', text: 'private command', ts: null },
    ]);
    expect(input).toContain('Original constraint');
    expect(input).not.toContain('private command');
  });

  it('prepares an editable draft from recent messages without delivering it', async () => {
    const prompts: string[] = [];
    const draft = 'Draft '.repeat(350) + 'Final constraint';
    const t = await pair({ summarizer: { runner: { async run(prompt, cli) {
      prompts.push(cli + ' ' + prompt);
      return JSON.stringify({ result: draft });
    } } } });
    const dir = mkdtempSync(join(tmpdir(), 'agc-handoff-'));
    try {
      const path = join(dir, 'source.jsonl');
      writeFileSync(path, ['user', 'assistant'].map((role) => JSON.stringify({
        type: role, message: { role, content: role === 'user' ? 'Latest request' : 'Current plan' },
      })).join('\n') + '\n');
      t.services.sessions.update('source', { transcript_path: path });
      expect((await t.json('POST', '/api/cards/source/handoff-draft')).body).toEqual({ task: draft, generated: true });
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toMatch(/^claude .*Latest request.*Current plan/s);
      expect(t.agterm.sent).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
