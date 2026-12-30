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
    expect(body.text).toContain('только это отдельное поручение');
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

  it('does not transfer a user request or session summary when there is no agent answer', async () => {
    const t = await pair();
    t.services.sessions.update('source', { last_prompt: 'Main task', summary: 'Session history' });
    expect((await t.json('POST', '/api/cards/source/handoff-draft')).body).toEqual({ task: '', generated: false });
  });

  it('uses the latest completed reply during a new turn, ignoring progress and shell input', async () => {
    const t = await pair();
    t.services.sessions.update('source', { status: 'active', last_prompt: 'Another request' });
    const row = t.services.sessions.row('source')!;
    const result = await t.services.summarizer.handoffDraft(row, new AbortController().signal, { chat: [
      { i: 0, kind: 'user', text: 'Main request', ts: null },
      { i: 1, kind: 'assistant', text: 'Check the timeouts', ts: null },
      { i: 2, kind: 'user', text: 'Another request', ts: null },
      { i: 3, kind: 'assistant', text: 'Working', ts: null },
      { i: 4, kind: 'user', via: 'bash', text: 'private command', ts: null },
    ] });
    expect(result).toEqual({ task: 'Check the timeouts', generated: false });
  });

  it('retains a confirmed Claude answer across same-millisecond and repeated stops', async () => {
    const t = await pair();
    const ctx = { agtermSessionId: 'tab-source', agtermPane: 'left', agtermPaneId: null };
    const stop = { session_id: 'source', cwd: '/work/source', last_assistant_message: 'Test the retry' };
    const now = Date.now();
    t.services.sessions.update('source', { seen_at: now });
    for (const at of [now, now + 20]) {
      await t.services.sessions.handleHook('Stop', stop, ctx, at);
      expect((await t.json('POST', '/api/cards/source/handoff-draft')).body.task).toBe('Test the retry');
    }
  });

  it('discards Claude permission prompts after the user grants permission', async () => {
    const t = await pair();
    const hook = (event: string, fields: object) => t.req('POST', '/api/hooks/' + event, {
      session_id: 'source', cwd: '/work/source', hook_event_name: event, ...fields,
    }, { 'X-Agterm-Session': 'tab-source' });
    await hook('UserPromptSubmit', { prompt: 'Continue' });
    await hook('Notification', { notification_type: 'permission_prompt', message: 'Grant tool access?' });
    await hook('PostToolUse', { tool_name: 'Read' });
    expect(t.services.sessions.row('source')).toMatchObject({ status: 'active', last_message: 'Grant tool access?' });
    expect((await t.json('POST', '/api/cards/source/handoff-draft')).body.task).toBe('');
  });

  it('uses the end of the full reply even when the Stop hook stored a clipped copy later', async () => {
    let input = '';
    const t = await pair({ summarizer: { runner: { async run(prompt) {
      input = prompt;
      return JSON.stringify({ result: 'Add a timeout test' });
    } } } });
    const prefix = 'x'.repeat(20_000);
    t.services.sessions.update('source', { last_message: prefix + '…', last_message_at: 2000, last_stop_at: 2000 });
    const row = t.services.sessions.row('source')!;
    await t.services.summarizer.handoffDraft(row, new AbortController().signal, { chat: [
      { i: 0, kind: 'assistant', text: prefix + 'Add a timeout test', ts: new Date(1000).toISOString() },
    ] });
    expect(input).toContain('Add a timeout test');
  });

  it('uses only the quoted lines, even when another response has arrived', async () => {
    let input = '';
    const t = await pair({ summarizer: { runner: { async run(prompt) {
      input = prompt;
      return JSON.stringify({ result: 'Check the timeout in the API' });
    } } } });
    t.services.sessions.update('source', { last_message: 'Unrelated response', last_prompt: 'Original request', summary: 'Main work' });
    const quote = '    if ready:\n        send()';
    const result = await t.json('POST', '/api/cards/source/handoff-draft', { quote });
    expect(result.body).toEqual({ task: 'Check the timeout in the API', generated: true });
    expect(input).toContain(JSON.stringify({ quote }));
    expect(input).not.toMatch(/Unrelated response|Original request|Main work/);
    expect(t.agterm.sent).toHaveLength(0);
  });

  it('uses the quote as a fallback and never silently replaces invalid quotes with the latest reply', async () => {
    const t = await pair();
    t.services.sessions.update('source', { last_message: 'Different recommendation' });
    const draft = (quote: unknown) => t.json('POST', '/api/cards/source/handoff-draft', { quote });
    expect((await draft('Add a test')).body).toEqual({ task: 'Add a test', generated: false });
    expect((await draft(123)).status).toBe(400);
    expect((await draft('   ')).status).toBe(400);
    expect((await draft('x'.repeat(20_001))).status).toBe(400);
  });

  it('rejects malformed requests before reading a different source but allows an omitted body', async () => {
    const t = await pair();
    const url = '/api/cards/source/handoff-draft';
    t.services.sessions.update('source', { last_message: 'Latest reply', last_message_at: 1000, last_stop_at: 1000 });
    for (const body of ['{', '[]', 'null', 'false', '"quote"', '42']) {
      const res = await t.app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      expect(res.status).toBe(400);
    }
    expect((await t.json('POST', url)).body.task).toBe('Latest reply');
    expect((await t.json('POST', url, {})).body.task).toBe('Latest reply');
  });

  it('leaves the field empty when the last reply has no follow-up action', async () => {
    const t = await pair({ summarizer: { runner: { async run() { return JSON.stringify({ result: 'NO_TASK' }); } } } });
    t.services.sessions.update('source', { last_message: 'All done', last_prompt: 'Main task', last_stop_at: 1, last_message_at: 1 });
    expect((await t.json('POST', '/api/cards/source/handoff-draft')).body).toEqual({ task: '', generated: false });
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
      expect(prompts[0]).toMatch(/^claude .*Current plan/s);
      expect(prompts[0]).not.toContain('Latest request');
      expect(t.agterm.sent).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
