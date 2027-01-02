import { mkdir, mkdtemp, symlink, writeFile, appendFile, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/helpers.js';
import { AgtermWatcher, parseTrees } from './agterm.js';
import { CodexThreads, matchCodexProcesses, matchSharedCodexLaunches } from './codex.js';
import { ChatLog, loadChatLog } from './chat.js';
import { shellCommand } from './launch.js';
import { listCodexSkills } from './slashcommands.js';
import { applyCommand, skillPrefix, slashToken } from '../../shared/slash.js';

const snapshot = () => parseTrees([{ result: { tree: { workspaces: [{ sessions: [
  { id: 'TAB-A', name: 'codex work', cwd: '/work', foreground: ['codex'] },
  { id: 'TAB-B', name: 'codex work', cwd: '/work', foreground: ['codex'] },
] }] } } }]);
const codexTree = `if (process.argv[2] === 'tree') {
  console.log(JSON.stringify({ result: { tree: { workspaces: [{ sessions: [{ id: 'TAB-A', foreground: ['codex'] }] }] } } }));
  process.exit(0);
}`;
const event = (payload: object, sec = 1) => JSON.stringify({ type: 'event_msg', timestamp: new Date(sec * 1000).toISOString(), payload }) + '\n';
const item = (item: object) => event({ type: 'item_completed', item });

describe('Codex terminal side chats', () => {
  const parent = '01234567-89ab-cdef-0123-456789abcdef';
  const other = '11234567-89ab-cdef-0123-456789abcdef';
  const prompt = 'какие еще задачи остались?';

  async function fixture(dir: string) {
    const root = join(dir, 'sessions');
    await mkdir(root);
    const main = join(root, `rollout-${parent}.jsonl`);
    await writeFile(main, event({ type: 'user_message', message: 'start' }, 1));
    const db = new Database(join(dir, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, thread_source TEXT, attached_thread_parent_id TEXT)');
    const add = async (n: number, owner: string, type = 'tui_side_chat', fork = owner) => {
      const id = n + parent.slice(1);
      const file = join(root, `rollout-${id}.jsonl`);
      db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(id, file, type, owner);
      await writeFile(file, JSON.stringify({ type: 'session_meta', payload: { id, thread_source: type, forked_from_id: fork } }) + '\n' +
        event({ type: 'user_message', message: prompt }, 2) + event({ type: 'agent_message', message: 'answer ' + n }, 3));
      return file;
    };
    try {
      await add(2, other);
      await add(3, parent, 'subagent');
      await add(4, parent, 'tui_side_chat', other);
      const side = await add(5, parent);
      return { main, side };
    } finally {
      db.close();
    }
  }

  it('routes screenshots from verified side chats and a starting pane without using a stale thread after /new', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-side-shot-'));
    try {
      const { main } = await fixture(dir);
      const { services, json, agterm } = setup({ home: dir, codexHome: dir });
      await services.sessions.syncAgterm(snapshot());
      const id = 'agterm:TAB-A:left';
      const path = join(dir, 'screen.svg');
      await writeFile(path, '<svg xmlns="http://www.w3.org/2000/svg"/>');
      const add = (thread: string, pane = true) => json('POST', '/api/shots', {
        path, phase: 'before', codexThreadId: thread, callerCwd: '/work',
        ...(pane ? { agtermSessionId: 'TAB-A', agtermPane: 'left' } : {}),
      });
      expect((await add(parent)).status).toBe(200);
      services.sessions.update(id, { transcript_path: main });
      expect((await add('5' + parent.slice(1), false)).status).toBe(200);
      expect((await add('4' + parent.slice(1))).status).toBe(404);
      expect((await add(other)).status).toBe(404);
      expect(services.shots.forCard(id)).toHaveLength(2);
      Object.assign(agterm, { refresh: async () => {
        services.sessions.update(id, { status: 'ended' });
        services.sessions.update('agterm:TAB-B:left', { transcript_path: join(dir, `rollout-${other}.jsonl`), agterm_session_id: 'TAB-A' });
      } });
      expect((await add(other)).status).toBe(200);
      expect(services.shots.forCard('agterm:TAB-B:left')).toHaveLength(1);
      expect(services.shots.forCard(id)).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('chooses the latest finished Codex reply across independent turns, excluding interrupted progress', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-side-draft-'));
    try {
      const { main, side } = await fixture(dir);
      const { services, json } = setup({ codexHome: dir });
      await services.sessions.syncAgterm(snapshot());
      const id = 'agterm:TAB-A:left';
      const draft = async () => (await json('POST', '/api/cards/' + encodeURIComponent(id) + '/handoff-draft')).body.task;
      services.sessions.update(id, { transcript_path: main, status: 'active' });
      await appendFile(main, event({ type: 'task_started' }, 2) +
        event({ type: 'agent_message', phase: 'commentary', message: 'Working' }, 4));
      expect(await draft()).toBe('answer 5');
      await appendFile(main, event({ type: 'turn_aborted' }, 5));
      services.sessions.update(id, { status: 'idle' });
      expect(await draft()).toBe('answer 5');
      await appendFile(main, event({ type: 'task_started' }, 6) +
        event({ type: 'agent_message', message: 'Unphased' }, 7));
      expect(await draft()).toBe('answer 5');
      await appendFile(main, event({ type: 'task_complete' }, 8));
      expect(await draft()).toBe('Unphased');
      await appendFile(side, event({ type: 'turn_started' }, 9) +
        event({ type: 'item_completed', item: { type: 'AgentMessage', phase: 'commentary', content: [{ type: 'Text', text: 'Checking' }] } }, 10));
      expect(await draft()).toBe('Unphased');
      await appendFile(side, event({ type: 'turn_complete', last_agent_message: 'Check the mobile UI' }, 11));
      expect(await draft()).toBe('Check the mobile UI');
      await appendFile(main, event({ type: 'agent_message', message: 'New answer', phase: 'final_answer' }, 12));
      expect(await draft()).toBe('New answer');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!zlib.zstdCompressSync)('reads archived side chats and still checks their parent metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-side-archive-'));
    try {
      const { main, side } = await fixture(dir);
      for (const file of [side, side.replace('51234567-', '41234567-')]) {
        await writeFile(file + '.zst', zlib.zstdCompressSync(await readFile(file)));
        await rm(file);
      }
      const { services, json } = setup({ codexHome: dir });
      await services.sessions.syncAgterm(snapshot());
      services.sessions.update('agterm:TAB-A:left', { transcript_path: main });
      const page = (await json('GET', '/api/sessions/agterm:TAB-A:left/chat?limit=2')).body;
      expect(page.total).toBe(4);
      expect(page.items).toMatchObject([{ text: prompt }, { text: 'answer 5' }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!zlib.zstdCompressSync)('keeps the main chat when the side archive breaks after its metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-broken-side-'));
    try {
      const { main, side } = await fixture(dir);
      const data = await readFile(side);
      await writeFile(side + '.zst', Buffer.concat([zlib.zstdCompressSync(data), Buffer.from('broken')]));
      await rm(side);
      const { services, json } = setup({ codexHome: dir });
      await services.sessions.syncAgterm(snapshot());
      services.sessions.update('agterm:TAB-A:left', { transcript_path: main });
      const page = await json('GET', '/api/sessions/agterm:TAB-A:left/chat');
      expect(page.status).toBe(200);
      expect(page.body.items).toMatchObject([{ text: 'start' }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('merges only the attached side chat, keeping pagination and main transcript indices intact', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-side-'));
    try {
      const { main } = await fixture(dir);
      const { services, json } = setup({ codexHome: dir });
      await services.sessions.syncAgterm(snapshot());
      const id = 'agterm:TAB-A:left';
      services.sessions.update(id, { transcript_path: main });
      const url = '/api/sessions/' + encodeURIComponent(id) + '/chat';
      const page = (await json('GET', url + '?limit=3')).body;
      const draft = await json('POST', '/api/cards/' + encodeURIComponent(id) + '/handoff-draft');
      expect(draft.body).toEqual({ generated: false, task: 'answer 5' });
      expect(page.total).toBe(4);
      expect(page.items).toMatchObject([
        { i: 1, kind: 'note', text: 'Дополнительный чат Codex' },
        { i: 2, kind: 'user', text: prompt },
        { i: 3, kind: 'assistant', text: 'answer 5' },
      ]);
      await appendFile(main, event({ type: 'user_message', message: 'back' }, 4));
      expect((await json('GET', url + '?from=3')).body.items).toMatchObject([
        { i: 3, text: 'answer 5' }, { i: 4, text: 'Основной чат Codex' }, { i: 5, text: 'back' },
      ]);
      expect((await json('GET', url + '?before=1')).body.items).toMatchObject([{ i: 0, text: 'start' }]);
      expect((await loadChatLog(main)).items).toMatchObject([{ i: 0, text: 'start' }, { i: 1, text: 'back' }]);
      expect(services.sessions.row(id)?.transcript_path).toBe(main);
      await rm(join(dir, 'state_5.sqlite'));
      expect((await json('GET', url)).body.total).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])('confirms a side chat receipt with one Enter (late index: %s)', async (late) => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-side-send-'));
    try {
      const { main, side } = await fixture(dir);
      const index = join(dir, 'state_5.sqlite');
      if (late) await rename(index, index + '.pending');
      const bin = join(dir, 'agtermctl');
      const calls = join(dir, 'calls');
      await writeFile(bin, `#!${process.execPath}
${codexTree}
const { appendFileSync, readFileSync, renameSync, existsSync } = require('node:fs');
if (process.argv[3] === 'text') console.log(existsSync(${JSON.stringify(calls)}) ? '› ' + ${JSON.stringify(prompt)} : '› Ask Codex');
else if (process.argv.includes('--stdin')) appendFileSync(${JSON.stringify(calls)}, readFileSync(0));
else {
  appendFileSync(${JSON.stringify(calls)}, 'enter');
  if (${late}) renameSync(${JSON.stringify(index + '.pending')}, ${JSON.stringify(index)});
  appendFileSync(${JSON.stringify(side)}, JSON.stringify({
    timestamp: new Date().toISOString(), type: 'event_msg',
    payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: ${JSON.stringify(prompt)} }] } }
  }) + '\\n');
}
`, { mode: 0o700 });
      const watcher = new AgtermWatcher({ bin, codex: new CodexThreads(dir), onSnapshot() {} });
      await watcher.send('TAB-A', 'left', prompt, { codexTranscript: () => main });
      expect(await readFile(calls, 'utf8')).toBe(prompt + 'enter');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Codex quick replies', () => {
  const id = 'agterm:TAB-A:left';
  const url = '/api/cards/' + encodeURIComponent(id);
  const reply = 'проверь сортировку после перезагрузки';
  const output = (text: string | null) => JSON.stringify({ result: JSON.stringify({ reply: text }) });

  async function ready(run?: (prompt: string, cli: string, signal?: AbortSignal) => Promise<string>, concurrency = 2) {
    const t = setup(run ? { summarizer: { runner: { run }, concurrency } } : {});
    await t.services.sessions.syncAgterm(snapshot());
    t.agterm.tabs.set('TAB-A', 'codex');
    t.services.sessions.update(id, {
      status: 'idle', last_prompt: 'почини сортировку', last_prompt_at: 1000,
      last_message: 'Карточки отсортированы', last_message_at: 2000, last_stop_at: 2000,
    });
    const suggest = async (stoppedAt = 2000) => (await t.json('POST', url + '/suggestion', { stoppedAt })).body.suggestion;
    return { ...t, suggest };
  }

  it('shares one generation for the current answer and sends only on explicit request', async () => {
    const run = vi.fn(async () => output(reply));
    const t = await ready(run);
    expect(await Promise.all([t.suggest(), t.suggest()])).toEqual([reply, reply]);
    expect(await t.suggest()).toBe(reply);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.stringContaining('почини сортировку'), 'codex', expect.any(AbortSignal));
    expect(run).toHaveBeenCalledWith(expect.stringContaining('Карточки отсортированы'), 'codex', expect.any(AbortSignal));
    expect(t.agterm.sent).toEqual([]);
    const send = () => t.json('POST', url + '/message', { text: reply, suggestionFor: 2000 });
    expect((await send()).body.delivered).toBe(true);
    expect(await t.suggest()).toBeNull();
    expect((await send()).status).toBe(409);
    expect(t.agterm.sent).toEqual([{ target: 'TAB-A', pane: 'left', text: reply }]);
  });

  it('cancels the shared process only when the last reader leaves and bounds concurrent replies', async () => {
    const run = vi.fn((_prompt: string, _cli: string, signal?: AbortSignal) => new Promise<string>((_, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const t = await ready(run, 1);
    const { sessions, summarizer } = t.services;
    const a = new AbortController();
    const b = new AbortController();
    const first = summarizer.suggestReply(sessions.row(id)!, 2000, a.signal);
    const second = summarizer.suggestReply(sessions.row(id)!, 2000, b.signal);
    const signal = run.mock.calls[0][2]!;
    a.abort();
    expect(signal.aborted).toBe(false);
    sessions.update(id, { last_message_at: 3000, last_stop_at: 3000 });
    expect(await t.suggest(3000)).toBeNull();
    expect(run).toHaveBeenCalledOnce();
    b.abort();
    expect(signal.aborted).toBe(true);
    expect(await Promise.all([first, second])).toEqual([null, null]);
    run.mockResolvedValueOnce(output(reply));
    expect(await t.suggest(3000)).toBe(reply);
  });

  it('blocks a second simultaneous suggestion and allows retry after failed delivery', async () => {
    const t = await ready();
    let fail: () => void = () => undefined;
    const delivery = vi.spyOn(t.agterm, 'send').mockImplementationOnce(() => new Promise<void>((_, reject) => {
      fail = () => reject(new Error('offline'));
    }));
    const send = () => t.json('POST', url + '/message', { text: reply, suggestionFor: 2000 });
    const first = send();
    await vi.waitFor(() => expect(delivery).toHaveBeenCalledOnce());
    expect((await send()).status).toBe(409);
    fail();
    expect((await first).body.delivered).toBe(false);
    expect((await send()).body.delivered).toBe(true);
    expect(t.agterm.sent).toHaveLength(1);
  });

  it('discards late results and rejects a click from a previous turn', async () => {
    let release: (value: string) => void = () => undefined;
    const gate = new Promise<string>((resolve) => (release = resolve));
    const run = vi.fn(async () => output(reply)).mockReturnValueOnce(gate);
    const t = await ready(run);
    const pending = t.suggest();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    t.services.sessions.update(id, { last_message_at: 3000, last_stop_at: 3000, last_message: 'Проверил' });
    release(output('старый ответ'));
    expect(await pending).toBeNull();
    expect((await t.json('POST', url + '/message', { text: reply, suggestionFor: 2000 })).status).toBe(409);
    expect(t.agterm.sent).toEqual([]);
    expect(await t.suggest(3000)).toBe(reply);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('skips disabled, busy, blocked, disconnected, closed, interrupted and non-Codex sessions', async () => {
    expect(await (await ready()).suggest()).toBeNull();
    const run = vi.fn(async () => output(reply));
    const t = await ready(run);
    for (const status of ['active', 'waiting', 'ended'] as const) {
      t.services.sessions.update(id, { status });
      expect(await t.suggest()).toBeNull();
    }
    t.services.sessions.update(id, { status: 'idle', last_message_at: 1500 });
    expect(await t.suggest()).toBeNull();
    t.services.sessions.update(id, { last_message_at: 2000, agent: 'claude' });
    expect(await t.suggest()).toBeNull();
    t.services.sessions.update(id, { agent: 'codex' });
    t.agterm.tabs.clear();
    expect(await t.suggest()).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it.each([null, ' ', '/exit', '$review', 'две\nстроки', 'x'.repeat(81)])('does not offer invalid model output %j', async (text) => {
    const t = await ready(async () => output(text));
    expect(await t.suggest()).toBeNull();
  });

  it('allows another attempt after a failed generation', async () => {
    const t = await ready(vi.fn(async () => output(reply)).mockRejectedValueOnce(new Error('timeout')));
    expect(await t.suggest()).toBeNull();
    expect(await t.suggest()).toBe(reply);
  });
});

describe('Codex context', () => {
  const id = 'agterm:TAB-A:left';
  const url = '/api/cards/' + encodeURIComponent(id);
  const usage = (n: number, sec: number) => event({
    type: 'token_count',
    info: { last_token_usage: { total_tokens: n, cached_input_tokens: 2000 }, total_token_usage: { total_tokens: 9000000 }, model_context_window: 258400 },
  }, sec);
  const boundary = (sec: number) => JSON.stringify({ type: 'compacted', timestamp: new Date(sec * 1000).toISOString(), payload: { message: 'private summary' } }) + '\n';

  function contextCard() {
    const t = setup();
    const snap = snapshot();
    t.agterm.tabs.set('TAB-A', 'codex');
    const log = new ChatLog();
    const sync = async (lines: string, now = Date.now()) => {
      for (const line of lines.trim().split('\n')) log.add(line, 0);
      snap.panes[0].thread = { path: '/test-codex-context.jsonl', name: null, turn: { ...log.turn } };
      await t.services.sessions.syncAgterm(snap, now);
      return t.services.cards.card(id);
    };
    return { ...t, sync, log, compact: () => t.json('POST', url + '/compact') };
  }

  it('reads the latest usage once, skips empty events and tracks automatic compaction during a turn', async () => {
    const { sync, log } = contextCard();
    const model = JSON.stringify({ type: 'turn_context', payload: { model: 'test-model' } }) + '\n';
    const card = await sync(event({ type: 'task_started' }) + model + usage(108780, 2) + event({ type: 'token_count', info: null }, 3));
    expect(card).toMatchObject({ contextTokens: 108780, contextWindow: 258400, contextModel: 'test-model', busy: true, contextCompactedAt: null });
    expect(await sync(boundary(4))).toMatchObject({ contextTokens: null, contextCompacted: true, contextCompactedAt: 4000, busy: true });
    const next = await sync(usage(29940, 5) + event({ type: 'item_completed', item: { type: 'ContextCompaction' } }, 6));
    expect(next).toMatchObject({ contextTokens: 29940, contextCompacted: false, contextCompactedAt: 4000, busy: true });
    expect(log.items).toHaveLength(1);
    expect(log.items[0]).toMatchObject({ kind: 'note', text: 'Контекст сжат' });
  });

  it('keeps consecutive compactions separate and blocks the button while Codex works', async () => {
    const { sync, compact, log, json } = contextCard();
    await sync(event({ type: 'task_started' }) + usage(12000, 2));
    expect((await compact()).status).toBe(409);
    await sync(boundary(3) + usage(8000, 4) + event({ type: 'item_completed', item: { type: 'ContextCompaction' } }, 5) + event({ type: 'task_complete' }, 6));
    const sent = await json('POST', url + '/message', { text: '/compact' });
    expect(sent.body.delivered).toBe(true);
    const sec = Math.ceil(sent.body.createdAt / 1000) + 1;
    const card = await sync(boundary(sec) + usage(7000, sec + 1) + event({ type: 'item_completed', item: { type: 'ContextCompaction' } }, sec + 2));
    expect(card).toMatchObject({ contextTokens: 7000, compacting: false, contextCompactedAt: sec * 1000 });
    expect(log.items.map((i) => i.kind)).toEqual(['note', 'note']);
  });

  it('checks the refreshed status before reserving compaction and sending the command', async () => {
    const { sync, agterm, compact, services } = contextCard();
    await sync(usage(1000, 1));
    const refresh = vi.fn(async () => { await sync(event({ type: 'task_started' }, 2)); });
    Object.assign(agterm, { refresh });
    expect((await compact()).status).toBe(409);
    expect(agterm.sent).toEqual([]);
    expect(services.cards.card(id)).toMatchObject({ compacting: false, canCompact: false });
    refresh.mockImplementation(async () => { await sync(event({ type: 'task_complete' }, 3)); });
    const attempts = await Promise.all([compact(), compact()]);
    expect(attempts.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(agterm.sent).toHaveLength(1);
    expect(services.cards.card(id)).toMatchObject({ compacting: true, canCompact: false });
  });

  it('disables compaction for a blocked pane and allows idle sessions with an unread answer', async () => {
    const { services, agterm } = setup();
    const snap = snapshot();
    const pane = snap.panes[0];
    agterm.tabs.set('TAB-A', 'codex');
    pane.status = 'blocked';
    await services.sessions.syncAgterm(snap);
    expect(services.cards.card(id)).toMatchObject({ busy: false, canMessage: true, canCompact: false });
    pane.status = 'completed';
    await services.sessions.syncAgterm(snap);
    expect(services.cards.card(id)).toMatchObject({ attention: 'answered', canCompact: true });
  });

  it('resets the context when a registered child switches to an older or empty thread', async () => {
    const { services } = setup();
    const snap = snapshot();
    const pane = snap.panes[0];
    const change = async (path: string, records: string) => {
      const log = new ChatLog();
      for (const line of records.trim().split('\n')) log.add(line, 0);
      pane.thread = { path, name: null, turn: { ...log.turn } };
      await services.sessions.syncAgterm(snap);
      return services.cards.card(id, true);
    };
    await change('/a.jsonl', boundary(9) + usage(6000, 10));
    services.sessions.registerAgtermChild({ agtermSessionId: 'TAB-A', pane: 'left', parentSessionId: 'agterm:TAB-B:left', role: 'reviewer', taskExtId: null });
    services.sessions.update(id, { compacting_at: Date.now() });
    expect(await change('/b.jsonl', usage(400, 1))).toMatchObject({ contextTokens: 400, contextCompactedAt: null, compacting: false });
    expect(await change('/c.jsonl', '')).toMatchObject({ contextTokens: null, contextWindow: null, contextCompacted: false });
  });

  it('keeps the new usage when multiple completion events describe the same compact boundary', async () => {
    const { sync, log } = contextCard();
    const card = await sync(boundary(1) + usage(3000, 2) + event({ type: 'context_compacted' }, 3) +
      event({ type: 'item_completed', item: { type: 'ContextCompaction' } }, 4));
    expect(card).toMatchObject({ contextTokens: 3000, contextCompactedAt: 1000 });
    expect(log.items).toHaveLength(1);
    await sync(boundary(5) + usage(2000, 6) + event({ type: 'item_completed', item: { type: 'ContextCompaction' } }, 7) +
      event({ type: 'context_compacted' }, 8));
    expect(log.turn).toMatchObject({ contextTokens: 2000, compactedAt: 5000 });
    expect(log.items).toHaveLength(2);
  });

  it('waits for a new compaction and keeps the last answer even if a short chat grows', async () => {
    const { sync, compact, agterm, services } = contextCard();
    await sync(event({ type: 'task_complete', last_agent_message: 'ok' }, 1) + usage(18958, 2));
    const sent = await compact();
    expect(sent.body.delivered).toBe(true);
    expect(services.cards.card(id).compacting).toBe(true);
    expect((await compact()).status).toBe(409);
    expect(agterm.sent).toEqual([{ target: 'TAB-A', pane: 'left', text: '/compact' }]);
    const sec = Math.ceil(sent.body.createdAt / 1000) + 1;
    const next = await sync(event({ type: 'task_started' }, sec) + boundary(sec + 1) + usage(22749, sec + 2) + event({ type: 'task_complete' }, sec + 3));
    expect(next).toMatchObject({ compacting: false, contextCompactedAt: (sec + 1) * 1000, contextTokens: 22749, busy: false });
    expect(services.sessions.row(id)?.last_stop_at).toBe(1000);
  });

  it('does not confirm an aborted turn, a failed delivery or a timeout', async () => {
    const { sync, compact, agterm, services } = contextCard();
    await sync(boundary(1) + usage(8000, 2));
    agterm.failWith = 'unreachable';
    expect((await compact()).body.delivered).toBe(false);
    expect(services.cards.card(id).compacting).toBe(false);
    agterm.failWith = null;
    const sent = await compact();
    const sec = Math.ceil(sent.body.createdAt / 1000) + 1;
    expect(await sync(event({ type: 'turn_aborted' }, sec))).toMatchObject({ compacting: false, contextCompactedAt: 1000 });
    const retry = contextCard();
    await retry.sync(usage(8000, 1));
    const pending = await retry.compact();
    expect(await retry.sync('', pending.body.createdAt + 121000)).toMatchObject({ compacting: false, contextCompactedAt: null });
    expect(retry.services.sessions.row(id)?.compacting_at).toBeNull();
  });

  it('refreshes from disk on detail and retains usage when the tab closes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-context-'));
    try {
      const { services } = setup();
      const path = join(dir, 'rollout-test.jsonl');
      const snap = snapshot();
      await writeFile(path, event({ type: 'task_started', model_context_window: 64000 }) +
        event({ type: 'token_count', info: { last_token_usage: { total_tokens: 1000 } } }, 2));
      snap.panes[0].thread = { path, name: null, turn: { ...(await loadChatLog(path)).turn } };
      await services.sessions.syncAgterm(snap);
      expect(services.cards.card(id)).toMatchObject({ contextWindow: 64000, contextTokens: 1000 });
      await appendFile(path, usage(5678, 3));
      expect(await services.cards.detail(id)).toMatchObject({ contextTokens: 5678, contextWindow: 258400 });
      await services.sessions.syncAgterm(snap);
      expect(services.cards.card(id).contextTokens).toBe(5678);
      await appendFile(path, boundary(4) + usage(1234, 5));
      await services.sessions.syncAgterm(parseTrees([]));
      expect(services.cards.card(id)).toMatchObject({ contextTokens: 1234, contextCompactedAt: 4000, activity: 'ended' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Codex cards', () => {
  it.each(zlib.zstdCompressSync ? ['plain', 'compressed', 'explicit'] : ['plain'])('resumes a closed Codex thread once in its own directory and reattaches the same card (%s)', async (storage) => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-resume-'));
    try {
      const t = setup();
      const { sessions, cards } = t.services;
      const uuid = '01234567-89ab-cdef-0123-456789abcdef';
      const path = join(dir, `rollout-2026-12-01T10-00-00-${uuid}.jsonl`);
      await writeFile(path, event({ type: 'user_message', message: 'Тест' }));
      const snap = snapshot();
      snap.panes = [snap.panes[0]];
      const pane = snap.panes[0];
      pane.cwd = dir;
      pane.thread = { path, name: 'Тест', turn: (await loadChatLog(path)).turn };
      const id = 'agterm:TAB-A:left';
      const url = '/api/cards/' + encodeURIComponent(id);
      const resume = () => t.json('POST', url + '/resume');
      await sessions.syncAgterm(snap);
      expect((await cards.detail(id)).resumable).toBe(false);
      expect((await resume()).status).toBe(409);
      await sessions.syncAgterm(parseTrees([]));
      cards.hide(id, { hidden: true });
      if (storage !== 'plain') {
        const archived = zlib.zstdCompressSync(event({ type: 'user_message', message: 'Архив' }));
        await writeFile(path + '.zst', archived);
        await rm(path);
        if (storage === 'explicit') sessions.update(id, { transcript_path: path + '.zst' });
        const page = await t.json('GET', '/api/sessions/' + encodeURIComponent(id) + '/chat');
        expect(page.body.items).toMatchObject([{ text: 'Архив' }]);
        expect(await readFile(path + '.zst')).toEqual(archived);
        await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      sessions.update(id, { context_model: 'ignored' });
      expect((await t.json('GET', url)).body).toMatchObject({ resumable: true, activity: 'ended' });
      expect(await resume()).toMatchObject({ status: 200, body: { agtermSessionId: 'NEW-1', reused: false } });
      expect((await resume()).status).toBe(409);
      expect(t.agterm.created).toEqual([{ name: pane.tabName, cwd: dir, command: shellCommand(`codex resume '${uuid}'`), after: null }]);
      expect(t.db.prepare('SELECT id FROM agent_tabs').all()).toEqual([{ id: 'NEW-1' }]);
      expect(t.agterm.sent).toEqual([]);
      pane.sessionId = 'NEW-1';
      const thread = pane.thread;
      delete pane.thread;
      await sessions.syncAgterm(snap);
      expect(await cards.list(true)).toHaveLength(1);
      if (storage !== 'plain') {
        await writeFile(path, event({ type: 'user_message', message: 'Архив' }) +
          event({ type: 'agent_message', message: 'Продолжение' }, 2));
        const page = await t.json('GET', '/api/sessions/' + encodeURIComponent(id) + '/chat?from=1');
        expect(page.body.items).toMatchObject([{ i: 1, text: 'Продолжение' }]);
      }
      pane.thread = thread;
      await sessions.syncAgterm(snap);
      expect(await cards.list(true)).toHaveLength(1);
      expect(await cards.detail(id)).toMatchObject({ id, canMessage: true, hidden: false, resumable: false, agtermSessionId: 'NEW-1' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['Update available · 0.1 → 0.2\n1. Update now\n2. Skip\nenter continue · esc skip', true],
    ['Update available · 0.1 → 0.2\n› Ask Codex to do anything', false],
    ['Review changes\nenter continue · esc skip', false],
  ] as const)('only skips the startup update on resume for screen %s', async (screen, skip) => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-update-'));
    try {
      const { services: { sessions }, agterm } = setup();
      const path = join(dir, 'rollout-01234567-89ab-cdef-0123-456789abcdef.jsonl');
      await writeFile(path, event({ type: 'user_message', message: 'Тест' }));
      await sessions.syncAgterm(snapshot());
      const id = 'agterm:TAB-A:left';
      sessions.update(id, { status: 'ended', transcript_path: path, agterm_session_id: null });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const { agtermSessionId: target } = await sessions.resume(sessions.row(id)!);
      await vi.advanceTimersByTimeAsync(3000);
      agterm.foregrounds.set(target + ':left', 'codex');
      await vi.advanceTimersByTimeAsync(1500);
      agterm.screens.set(target, screen);
      await vi.advanceTimersByTimeAsync(30000);
      expect(vi.getTimerCount()).toBe(0);
      expect(agterm.keyed).toEqual(skip ? [{ target, pane: 'left', steps: ['\x1b'] }] : []);
    } finally {
      vi.useRealTimers();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['', '/bin/node', 'bun', 'deno'])('matches only the requested resume UUID with host "%s" when the shared Codex app server holds the rollout', (host) => {
    const panes = snapshot().panes;
    const id = '01234567-89ab-cdef-0123-456789abcdef';
    const path = `/codex/sessions/2026/rollout-a-${id}.jsonl`;
    const files = `p5\nn${path}\nn${path.replace('01234567', '87654321')}`;
    panes[0].argv = [host, '/bin/codex', 'resume', id].filter(Boolean);
    const { matches } = matchCodexProcesses(panes, files, '5 5 0 /bin/codex app-server --listen unix://', '5 /bin/codex app-server --listen unix://', '/codex');
    expect([...matches]).toEqual([[panes[0], new Set([path])]]);
    expect(matchCodexProcesses(panes, files, '', '5 /bin/codex exec', '/codex').matches.size).toBe(0);
  });

  it('distinguishes bare Codex subcommands and flags from explicit prompts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-argv-'));
    try {
      const [pane] = snapshot().panes;
      const metadata = { cwd: pane.cwd, originator: 'codex-tui', timestamp: new Date(1200).toISOString() };
      for (const word of ['exec', 'review', 'app-server', 'resume', '--help']) {
        const path = join(dir, `rollout-${word}-01234567-89ab-cdef-0123-456789abcdef.jsonl`);
        await writeFile(path, JSON.stringify({ type: 'session_meta', payload: metadata }) + '\n' + event({ type: 'user_message', message: word }));
        const matches = new Map();
        for (const args of [[word], ['--', word]]) {
          pane.argv = ['/bin/codex', ...args];
          await matchSharedCodexLaunches(new Map([['6', pane]]), new Set([path]), matches, new Map([['6', 1000]]));
          expect(matches.has(pane)).toBe(args.length === 2);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['--', ''])('links a new Codex tab to its shared rollout only for a unique launch (separator "%s")', async (separator) => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-shared-'));
    try {
      const [pane, other] = snapshot().panes;
      pane.argv = ['/bin/codex', separator, 'Проверь код'].filter(Boolean);
      other.argv = [...pane.argv];
      const path = join(dir, 'sessions', 'rollout-a-01234567-89ab-cdef-0123-456789abcdef.jsonl');
      await mkdir(join(dir, 'sessions'));
      const rollout = async (file: string, cwd: string, prompt: string, createdAt = 1200) => {
        await writeFile(file, JSON.stringify({
          type: 'session_meta',
          payload: { cwd, originator: 'codex-tui', source: 'vscode', timestamp: new Date(createdAt).toISOString() },
        }) + '\n' + item({ type: 'UserMessage', content: [{ type: 'text', text: prompt }] }));
      };
      await rollout(path, pane.cwd, 'Проверь код');
      await rollout(path.replace('rollout-a', 'rollout-b'), '/other', 'Проверь код');
      await rollout(path.replace('rollout-a', 'rollout-c'), pane.cwd, 'Другой запрос');
      await rollout(path.replace('rollout-a', 'rollout-d'), pane.cwd, 'Проверь код', 900);
      const files = 'p5\n' + ['a', 'b', 'c', 'd'].map((suffix) => 'n' + path.replace('rollout-a', 'rollout-' + suffix)).join('\n');
      const appServer = '5 /bin/codex app-server --listen unix://';
      const ps = `6 6 6 ${pane.argv.join(' ')} AGTERM_SESSION_ID=TAB-A AGTERM_PANE=left`;
      const commands = appServer + '\n6 ' + pane.argv.join(' ');
      const { matches, foreground, shared } = matchCodexProcesses([pane, other], files, ps, commands, dir);
      const started = new Map([['6', 1000], ['7', 1000]]);
      expect(matches.size).toBe(0);
      await matchSharedCodexLaunches(foreground, shared, matches, started);
      expect([...matches]).toEqual([[pane, new Set([path])]]);

      matches.clear();
      foreground.set('7', other);
      await matchSharedCodexLaunches(foreground, shared, matches, started);
      expect(matches.size).toBe(0);

      const later = path.replace('01234567', '87654321');
      await rollout(later, other.cwd, 'Проверь код', 11_200);
      shared.add(later);
      started.set('7', 11_000);
      await matchSharedCodexLaunches(foreground, shared, matches, started);
      expect([...matches]).toEqual([[pane, new Set([path])], [other, new Set([later])]]);

      matches.clear();
      started.set('7', 1000);
      await matchSharedCodexLaunches(foreground, shared, matches, started);
      expect(matches.size).toBe(0);

      started.set('7', 11_000);
      const ambiguous = path.replace('01234567', '87650000');
      await rollout(ambiguous, other.cwd, 'Проверь код', 12_000);
      shared.add(ambiguous);
      await matchSharedCodexLaunches(foreground, shared, matches, started);
      expect(matches.size).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!zlib.zstdCompressSync)('caches only a successfully decoded archive and detects replacement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-archive-cache-'));
    try {
      const path = join(dir, 'rollout-01234567-89ab-cdef-0123-456789abcdef.jsonl');
      const archive = path + '.zst';
      await writeFile(archive, zlib.zstdCompressSync(event({ type: 'user_message', message: 'Первый' })));
      const [a, b] = await Promise.all([loadChatLog(path), loadChatLog(archive)]);
      expect(a).toBe(b);
      expect(a.items).toMatchObject([{ text: 'Первый' }]);
      await writeFile(archive, 'invalid');
      await expect(loadChatLog(path)).rejects.toThrow();
      const message = 'я'.repeat(300000);
      await writeFile(archive, zlib.zstdCompressSync(event({ type: 'user_message', message }).trimEnd()));
      expect((await loadChatLog(path)).items).toMatchObject([{ text: message }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!zlib.zstdCompressSync)('rejects truncated archives and reads complete consecutive frames', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-short-rollout-'));
    try {
      const file = join(dir, 'rollout-01234567-89ab-cdef-0123-456789abcdef.jsonl.zst');
      const part = zlib.zstdCompressSync(event({ type: 'user_message', message: 'x'.repeat(400000) }));
      await writeFile(file, part.subarray(0, -1));
      await expect(loadChatLog(file)).rejects.toThrow();
      await writeFile(file, Buffer.concat([part, part]));
      expect((await loadChatLog(file)).items).toHaveLength(2);
      await rm(file);
      await symlink(file, file);
      await expect(loadChatLog(file)).rejects.toMatchObject({ code: 'ELOOP' });
      await rm(file);
      expect((await loadChatLog(file)).items).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!zlib.zstdCompressSync)('limits decompressed line length before parsing JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-long-rollout-'));
    try {
      const file = join(dir, 'rollout-01234567-89ab-cdef-0123-456789abcdef.jsonl.zst');
      await writeFile(file, zlib.zstdCompressSync(Buffer.alloc(40 * 1024 * 1024 + 1, 65)));
      await expect(loadChatLog(file)).rejects.toThrow('Превышен лимит');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!zlib.zstdCompressSync)('uses Codex events for resume and starts the guard after validation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-event-rollout-'));
    try {
      const path = join(dir, 'rollout-01234567-89ab-cdef-0123-456789abcdef.jsonl');
      await writeFile(path + '.zst', zlib.zstdCompressSync(event({ type: 'task_complete', last_agent_message: 'ok' })));
      const { services: { sessions }, agterm } = setup();
      await sessions.syncAgterm(snapshot());
      const id = 'agterm:TAB-A:left';
      sessions.update(id, { transcript_path: path, status: 'ended', agterm_session_id: null });
      expect((await loadChatLog(path)).items).toHaveLength(0);
      const initial = Date.now();
      const check = sessions.resumable.bind(sessions);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(initial);
      vi.spyOn(sessions, 'resumable').mockImplementationOnce(async (row) => {
        clock.mockReturnValue(initial + 40000);
        return check(row);
      });
      const target = await sessions.resume(sessions.row(id)!);
      agterm.foregrounds.set(target.agtermSessionId + ':left', null);
      await expect(sessions.resume(sessions.row(id)!)).rejects.toThrow('already being resumed');
      expect(agterm.created).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses missing, empty and unrecognized Codex transcripts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-missing-'));
    try {
      const t = setup();
      const { sessions } = t.services;
      await sessions.syncAgterm(snapshot());
      const id = 'agterm:TAB-A:left';
      const path = join(dir, 'rollout-01234567-89ab-cdef-0123-456789abcdef.jsonl');
      const invalid = join(dir, 'rollout-wrong.jsonl');
      await writeFile(invalid, '{}\n');
      const check = async (transcript_path: string) => {
        sessions.update(id, { status: 'ended', transcript_path, agterm_session_id: null });
        expect((await t.services.cards.detail(id)).resumable).toBe(false);
        expect((await t.req('POST', '/api/cards/' + id + '/resume')).status).toBe(409);
      };
      await writeFile(invalid + '.zst', 'unrecognized');
      await check(invalid);
      await check(path);
      await writeFile(path + '.zst', '');
      await check(path);
      await writeFile(path + '.zst', 'not zstandard');
      await check(path);
      await writeFile(path, '');
      await check(path);
      expect(t.agterm.created).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the transcript and preview through a missing poll, tab closure and a different thread in the same pane', async () => {
    const t = setup();
    const { sessions, cards } = t.services;
    const snap = snapshot();
    const pane = snap.panes[0];
    const id = 'agterm:TAB-A:left';
    const now = Date.now();
    const turn = { ...new ChatLog().turn, firstPrompt: 'Поменяй модель', prompt: 'Поменяй модель', promptAt: now };
    const thread = { path: '/first.jsonl', name: 'Модель по умолчанию', turn };
    pane.thread = thread;
    await sessions.syncAgterm(snap, now);
    expect(cards.card(id)).toMatchObject({ title: thread.name, summary: turn.prompt, summarySource: null });
    delete pane.thread;
    await sessions.syncAgterm(snap, now + 1);
    expect(sessions.row(id)).toMatchObject({ transcript_path: thread.path, session_title: thread.name });
    pane.thread = { path: '/second.jsonl', name: 'Другая задача', turn: { ...turn, prompt: 'Исправь тест' } };
    await sessions.syncAgterm(snap, now + 2);
    expect(cards.card(id)).toMatchObject({ activity: 'ended', title: thread.name, endedAt: now + 2, canMessage: false });
    const other = (await cards.list(false)).find((c) => c.title === 'Другая задача')!;
    expect(other.summary).toBe('Исправь тест');
    await sessions.syncAgterm(parseTrees([]), now + 3);
    await sessions.syncAgterm(parseTrees([]), now + 4);
    expect(cards.card(other.id)).toMatchObject({ activity: 'ended', endedAt: now + 3 });
    expect((await cards.list(false)).map((c) => c.id)).toEqual([other.id, id]);
    expect(await cards.list(false, now + 26 * 3600_000)).toEqual([]);
    expect(await cards.list(true, now + 26 * 3600_000)).toHaveLength(2);
    cards.hide(id, { hidden: true });
    snap.panes = [snap.panes[1]];
    snap.panes[0].thread = thread;
    await sessions.syncAgterm(snap, now + 5);
    expect(cards.card(id)).toMatchObject({ hidden: false, activity: 'idle', endedAt: null, agtermSessionId: 'TAB-B' });
    expect(await cards.list(true)).toHaveLength(2);
  });

  it('summarizes public Codex messages, keeps unread replies and preserves the closed card and chat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-'));
    try {
      const path = join(dir, 'rollout.jsonl');
      const prompt = 'Выбери модель по умолчанию';
      const answer = 'Выбрана модель A';
      await writeFile(path, event({ type: 'task_started' }) +
        item({ type: 'UserMessage', content: [{ type: 'text', text: prompt }] }) +
        item({ type: 'Reasoning', raw_content: 'secret' }) +
        item({ type: 'CommandExecution', aggregated_output: 'secret' }) +
        item({ type: 'AgentMessage', content: [{ type: 'Text', text: 'Проверяю список' }] }) +
        event({ type: 'task_complete', last_agent_message: answer }, 2));
      const result = { title: 'Модель A по умолчанию', summary: 'Модель обновлена', done: true, emoji: '⚙️' };
      const run = vi.fn(async (_prompt: string, _model: string) => JSON.stringify(result));
      const t = setup({ summarizer: { runner: { run }, minIntervalMs: 0 } });
      const { sessions, cards, summarizer } = t.services;
      const snap = snapshot();
      const pane = snap.panes[0];
      const id = 'agterm:TAB-A:left';
      pane.thread = { path, name: 'Поменяй', turn: { ...(await loadChatLog(path)).turn } };
      await sessions.syncAgterm(snap);
      expect(cards.card(id).summary).toBe(answer);
      await summarizer.idle();
      expect(run.mock.calls[0][1]).toBe('codex');
      expect(run.mock.calls[0][0]).toContain(prompt);
      expect(run.mock.calls[0][0]).toContain('[агент] Проверяю список');
      expect(run.mock.calls[0][0]).toContain(answer);
      expect(run.mock.calls[0][0]).not.toContain('secret');
      expect(cards.card(id)).toMatchObject({ title: result.title, summary: result.summary, stage: 'done', attention: 'answered' });
      await sessions.syncAgterm(snap);
      cards.rename(id, { title: 'Моя модель' });
      await sessions.syncAgterm(parseTrees([]));
      await summarizer.idle();
      expect(run).toHaveBeenCalledTimes(1);
      expect(await cards.detail(id)).toMatchObject({ chat: true, activity: 'ended', title: 'Моя модель', summary: result.summary });
      expect((await t.json('GET', '/api/sessions/' + id + '/chat')).body.items[0].text).toBe(prompt);
      run.mockResolvedValueOnce(JSON.stringify({ result: 'Настройка модели Codex' }));
      const renamed = await t.json('POST', '/api/cards/' + id + '/magic-title');
      expect(renamed.body.title).toBe('Настройка модели Codex');
      expect(run).toHaveBeenLastCalledWith(expect.stringContaining('Придумай новое'), 'codex');
      expect(t.agterm.sent).toEqual([]);
      pane.thread.turn = { ...pane.thread.turn, active: true, promptAt: 3000, prompt: 'Доработай' };
      await sessions.syncAgterm(snap);
      expect(cards.card(id)).toMatchObject({ title: 'Настройка модели Codex', stage: 'working', activity: 'running' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('binds a foreground process to its pane, excluding other prompts, background jobs and retaining distinct rollout candidates', () => {
    const panes = snapshot().panes;
    const a = '/codex/sessions/2026/rollout-a-01234567-89ab-cdef-0123-456789abcdef.jsonl';
    const b = a.replace('rollout-a', 'rollout-b');
    const argv = 'codex -- AGTERM_SESSION_ID=TAB-B AGTERM_PANE=left';
    const files = `p5\nn${a}\np6\nn${b}`;
    const ps = `5 5 5 ${argv} AGTERM_SESSION_ID=TAB-A AGTERM_PANE=left\n6 6 9 codex AGTERM_SESSION_ID=TAB-B AGTERM_PANE=left`;
    const commands = `5 ${argv}\n6 codex`;
    const match = (f: string) => [...matchCodexProcesses(panes, f, ps, commands, '/codex').matches];
    expect(match(files)).toEqual([[panes[0], new Set([a])]]);
    expect(match(files + '\np5\nn' + b)).toEqual([[panes[0], new Set([a, b])]]);
  });

  it('updates the same card on start, stop and acknowledgement and serves only public chat items', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-'));
    try {
      const path = join(dir, 'rollout.jsonl');
      const snap = snapshot();
      const pane = snap.panes[0];
      const t = setup();
      t.agterm.tabs.set(pane.sessionId, pane.tabName);
      const id = 'agterm:TAB-A:left';
      const card = async () => (await t.json('GET', '/api/cards/' + id)).body;
      const sync = async () => {
        pane.thread = { path, name: 'Проверка', turn: { ...(await loadChatLog(path)).turn } };
        await t.services.sessions.syncAgterm(snap);
      };
      await writeFile(path, event({ type: 'task_started' }) +
        item({ type: 'UserMessage', content: [{ type: 'text', text: '$ag-review' }] }) +
        item({ type: 'AgentMessage', phase: 'commentary', content: [{ type: 'Text', text: 'Проверяю' }] }) +
        item({ type: 'Reasoning', raw_content: 'hidden' }) +
        item({ type: 'CommandExecution', aggregated_output: 'raw output' }));
      await sync();
      expect(await card()).toMatchObject({ chat: true, title: 'Проверка', summary: 'Проверяю', busy: true, stage: 'review' });
      const answer = 'Отправить текст в релизы?';
      pane.status = 'blocked';
      pane.statusAt = 3999;
      await appendFile(path, item({ type: 'AgentMessage', content: [{ type: 'Text', text: answer }] }) + event({ type: 'task_complete', last_agent_message: answer }, 4));
      await sync();
      expect(await card()).toMatchObject({ busy: false, summary: answer, attention: 'answered', lastMessage: { text: answer } });
      const chat = (await t.json('GET', '/api/sessions/' + id + '/chat')).body;
      expect(chat.items.map((i: { kind: string }) => i.kind)).toEqual(['user', 'assistant', 'tools', 'assistant']);
      expect(JSON.stringify(chat)).not.toMatch(/hidden|raw output/);
      const send = vi.spyOn(t.agterm, 'send');
      const sent = await t.json('POST', '/api/cards/' + id + '/action', { action: 'review', agents: 'claude' });
      expect(sent.body.text).toBe('$ag-review --claude --auto');
      expect(send).toHaveBeenCalledWith(pane.sessionId, 'left', sent.body.text, {
        bracketedPaste: true,
        codexTranscript: expect.any(Function),
      });
      await t.json('POST', '/api/cards/' + id + '/seen');
      await sync();
      expect(await card()).toMatchObject({ activity: 'idle' });
      pane.statusAt = 4500;
      await sync();
      expect(await card()).toMatchObject({ activity: 'attention', attention: 'blocked' });
      pane.status = 'active';
      await appendFile(path, event({ type: 'task_started' }, 5));
      await sync();
      expect(await card()).toMatchObject({ busy: true, stage: 'working' });
      pane.status = 'blocked';
      await sync();
      expect(await card()).toMatchObject({ activity: 'attention', attention: 'blocked' });
      await appendFile(path, event({ type: 'task_complete', last_agent_message: '## Готово\n\nПроверил **6.3**' }, 6));
      await t.services.sessions.syncAgterm(parseTrees([]));
      expect(await card()).toMatchObject({ activity: 'ended', summary: 'Готово. Проверил 6.3', lastMessage: { at: 6000 } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('completes Codex skills with a dollar sign from either trigger', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agc-skills-'));
    try {
      const dir = join(home, '.agents/skills/ag-review');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'SKILL.md'), '---\nname: ag-review\ndescription: Review\n---');
      expect((await listCodexSkills(home, [])).map((s) => s.name)).toEqual(['ag-review']);
      for (const text of ['$ag fix', '/ag fix']) {
        expect(applyCommand(text, slashToken(text, 3)!, 'ag-review', skillPrefix('codex')).text).toBe('$ag-review fix');
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('shows user shell commands in chat without exposing their output', () => {
    const log = new ChatLog();
    const entries = [
      { type: 'CommandExecution', source: 'user_shell', command: ['/bin/zsh', '-lc', 'pwd'], aggregated_output: 'raw output' },
      { type: 'CommandExecution', source: 'agent', command: ['/bin/zsh', '-lc', 'pwd'] },
    ];
    for (const entry of entries) log.add(item(entry), 0);
    expect(log.items).toMatchObject([
      { kind: 'user', via: 'bash', text: 'pwd' },
      { kind: 'tools', tools: [{ count: 1 }] },
    ]);
    expect(JSON.stringify(log.items)).not.toContain('raw output');
    expect(log.turn.prompt).toBe('');
  });

  it.each([false, true])('stops before typing when Codex exits (after paste: %s)', async (afterPaste) => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-gone-'));
    try {
      const bin = join(dir, 'agtermctl');
      const calls = join(dir, 'calls');
      const log = join(dir, 'rollout-01234567-89ab-cdef-0123-456789abcdef.jsonl');
      await writeFile(log, event({ type: 'user_message', message: 'start' }));
      await writeFile(bin, `#!${process.execPath}
const { appendFileSync, existsSync } = require('node:fs');
const calls = ${JSON.stringify(calls)};
if (process.argv[2] === 'tree') {
  const foreground = [${afterPaste} && !existsSync(calls) ? 'codex' : 'zsh'];
  console.log(JSON.stringify({ result: { tree: { workspaces: [{ sessions: [{ id: 'TAB-A', foreground }] }] } } }));
} else if (process.argv[3] !== 'text') {
  appendFileSync(calls, process.argv.includes('--stdin') ? 'paste' : 'enter');
}
`, { mode: 0o700 });
      const watcher = new AgtermWatcher({ bin, onSnapshot() {} });
      await expect(watcher.send('TAB-A', 'left', 'test', { codexTranscript: () => log })).rejects.toThrow('агент не запущен');
      expect(await readFile(calls, 'utf8').catch(() => '')).toBe(afterPaste ? 'paste' : '');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])('submits $release-note outside the Codex completion menu without duplication (draft: %s)', async (draft) => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-skill-'));
    try {
      const bin = join(dir, 'agtermctl');
      const log = join(dir, 'rollout.jsonl');
      const calls = join(dir, 'calls');
      const prompt = '$release-note';
      const screen = draft ? 'no matches\n  enter insert · esc close\n\n› $release-note   ' : '› Ask Codex to do anything';
      await writeFile(log, '');
      await writeFile(bin, `#!${process.execPath}
${codexTree}
const { appendFileSync, readFileSync } = require('node:fs');
const calls = ${JSON.stringify(calls)};
if (process.argv[3] === 'text') {
  console.log(${JSON.stringify(screen)});
} else if (process.argv.includes('--stdin')) {
  appendFileSync(calls, readFileSync(0));
} else {
  appendFileSync(calls, process.argv.at(-1));
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({
    timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'user_message', message: ${JSON.stringify(prompt)} },
  }) + '\\n');
}
`, { mode: 0o700 });
      const watcher = new AgtermWatcher({ bin, onSnapshot() {} });
      const t = setup();
      await t.services.sessions.syncAgterm(snapshot());
      t.agterm.tabs.set('TAB-A', 'codex');
      t.services.sessions.update('agterm:TAB-A:left', { transcript_path: log });
      vi.spyOn(t.agterm, 'send').mockImplementation(watcher.send.bind(watcher));
      const sent = await t.json('POST', '/api/cards/agterm:TAB-A:left/release-note');
      expect(sent.body).toMatchObject({ delivered: true, text: prompt });
      expect(await readFile(calls, 'utf8')).toBe(`\x1b[200~${draft ? '' : prompt} \x1b[201~\r`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      prompt: 'сделай скриншоты до и после',
      item: { type: 'UserMessage', content: [{ type: 'text', text: 'сделай скриншоты до и после' }] },
    },
    {
      prompt: '! pwd',
      item: { type: 'CommandExecution', source: 'user_shell', command: ['/bin/zsh', '-lc', 'pwd'], exit_code: 0 },
    },
    {
      prompt: '!false',
      item: { type: 'CommandExecution', source: 'user_shell', command: ['/bin/zsh', '-lc', 'false'], exit_code: 1 },
    },
  ])('presses Enter again for the visible Codex draft $prompt and waits for a new receipt', async ({ prompt, item }) => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-send-'));
    try {
      const bin = join(dir, 'agtermctl');
      const log = join(dir, 'rollout.jsonl');
      const calls = join(dir, 'calls');
      const receipt = { type: 'item_completed', item };
      await writeFile(log, event(receipt));
      await writeFile(bin, `#!${process.execPath}
${codexTree}
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const calls = ${JSON.stringify(calls)};
if (process.argv[3] === 'text') {
  console.log(existsSync(calls) ? '› ' + ${JSON.stringify(prompt)} : '› Ask Codex to do anything');
} else if (process.argv.includes('--stdin')) {
  readFileSync(0);
  appendFileSync(calls, 'paste\\n');
} else {
  appendFileSync(calls, 'enter\\n');
  if (readFileSync(calls, 'utf8') === 'paste\\nenter\\nenter\\n') {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({
      timestamp: new Date().toISOString(), type: 'event_msg', payload: ${JSON.stringify(receipt)},
    }) + '\\n');
  }
}
`, { mode: 0o700 });
      const watcher = new AgtermWatcher({ bin, onSnapshot() {} });
      await watcher.send('TAB-A', 'left', prompt, { bracketedPaste: true, codexTranscript: () => log });
      expect(await readFile(calls, 'utf8')).toBe('paste\nenter\nenter\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
