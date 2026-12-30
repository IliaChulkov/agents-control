import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { parseTrees } from './agterm.js';
import { ChatLog } from './chat.js';
import { MessageQueue } from './messageQueue.js';

async function fixture(uploadsDir?: string) {
  const t = setup({ uploadsDir });
  t.agterm.tabs.set('T', 'chat');
  t.agterm.screens.set('T', '❯ ');
  const hook = (event: string, fields: Record<string, unknown> = {}) => t.req('POST', '/api/hooks/' + event, {
    session_id: 's', cwd: '/work', hook_event_name: event, ...fields,
  }, { 'X-Agterm-Session': 'T', 'X-Agterm-Pane': 'left' });
  await hook('SessionStart');
  const send = (text: string, mode = 'auto') => t.json('POST', '/api/cards/s/message', { text, mode });
  const change = (id: number, action: string, fields: Record<string, unknown> = {}) => t.json('POST', '/api/cards/s/queue/' + id, { action, ...fields });
  const start = () => hook('UserPromptSubmit', { prompt: 'go' });
  const stop = () => hook('Stop', { last_assistant_message: 'done' });
  const queue = t.services.cards.queue;
  return { ...t, hook, send, change, start, stop, queue, items: () => queue.list('s'), sent: () => t.agterm.sent.map((m) => m.text) };
}

describe('message queue', () => {
  it('sends one item per final answer, even with concurrent ticks and repeated idle notifications', async () => {
    const t = await fixture();
    await t.start();
    expect((await t.send('one')).body).toMatchObject({ queued: true });
    await t.send('two');
    expect((await t.json('GET', '/api/cards/s')).body.queue.map((m: { text: string }) => m.text)).toEqual(['one', 'two']);
    await t.hook('Notification', { notification_type: 'permission_prompt' });
    await t.queue.tick();
    await t.hook('Notification', { notification_type: 'idle_prompt' });
    await t.queue.tick();
    expect(t.sent()).toEqual([]);
    await t.stop();
    await Promise.all([t.queue.tick(), t.queue.tick()]);
    await t.queue.tick();
    expect(t.sent()).toEqual(['one']);
    expect(t.items().length).toBe(1);
    await t.start();
    await t.stop();
    await t.queue.tick();
    expect(t.sent()).toEqual(['one', 'two']);
    expect(t.items()).toEqual([]);
  });

  it('sends immediately when idle, queues rapid follow-ups and supports steering while busy', async () => {
    const t = await fixture();
    expect((await t.send('start')).body.delivered).toBe(true);
    expect((await t.send('later')).body.queued).toBe(true);
    await t.start();
    await t.send('clarify', 'now');
    expect(t.sent()).toEqual(['start', 'clarify']);
    await t.stop();
    await t.queue.tick();
    expect(t.sent()).toEqual(['start', 'clarify', 'later']);
  });

  it('edits, pauses, removes and reorders items within a single session', async () => {
    const t = await fixture();
    await t.start();
    for (const text of ['first', 'second', 'third']) await t.send(text);
    const [a, b, c] = t.items();
    expect((await t.json('POST', '/api/cards/other/queue/' + a.id, { action: 'remove' })).status).toBe(404);
    await t.change(a.id, 'down');
    await t.change(c.id, 'up');
    expect(t.items().map((m) => m.text)).toEqual(['second', 'third', 'first']);
    await t.change(a.id, 'remove');
    await t.change(b.id, 'pause');
    await t.stop();
    await t.queue.tick();
    expect(t.sent()).toEqual([]);
    expect((await t.change(b.id, 'save', { text: '', original: 'second' })).status).toBe(400);
    expect((await t.change(b.id, 'save', { text: 'changed', original: 'wrong' })).status).toBe(409);
    await t.change(b.id, 'save', { text: 'changed', original: 'second' });
    await t.queue.tick();
    expect(t.sent()).toEqual(['changed']);
    expect(t.items().map((m) => m.text)).toEqual(['third']);
  });

  it('keeps attachments across a worker restart and never resends uncertain deliveries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-'));
    try {
      const t = await fixture(dir);
      await t.start();
      const image = await t.services.uploads.save(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]));
      await t.json('POST', '/api/cards/s/message', { mode: 'auto', images: [image.id] });
      await t.send('next');
      const restart = () => new MessageQueue(t.db, t.services.sessions, t.services.uploads, () => false);
      await t.stop();
      await restart().tick();
      expect(t.sent()[0]).toContain(join(dir, image.id));
      t.db.exec("UPDATE message_queue SET state = 'sending'");
      await t.start();
      await t.stop();
      await restart().tick();
      expect(t.sent()).toHaveLength(1);
      expect(t.items()[0].state).toBe('failed');
      await t.change(t.items()[0].id, 'send');
      expect(t.sent()[1]).toBe('next');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not type over a draft or retry an uncertain send automatically', async () => {
    const t = await fixture();
    await t.start();
    await t.send('a');
    await t.send('b');
    await t.stop();
    t.agterm.screens.set('T', '──────────────────────────\n❯ user draft\n──────────────────────────');
    t.agterm.cursors.set('T', 12);
    await t.queue.tick();
    expect(t.items()[0].state).toBe('failed');
    t.agterm.screens.set('T', '❯ ');
    await t.queue.tick();
    expect(t.sent()).toEqual([]);
    t.agterm.failWith = 'timeout';
    await t.change(t.items()[0].id, 'send');
    expect(t.items()[0].error).toBe('timeout');
    t.agterm.failWith = null;
    await t.queue.tick();
    expect(t.sent()).toEqual([]);
  });

  it('waits through automatic review, agent disconnect and a dialog', async () => {
    const t = await fixture();
    await t.start();
    await t.send('later');
    await t.stop();
    const pipeline = JSON.stringify({ status: 'running', at: Date.now(), steps: [{ kind: 'review', state: 'running' }] });
    t.services.sessions.update('s', { pipeline });
    await t.queue.tick();
    t.services.sessions.update('s', { pipeline: null, status: 'waiting', waiting_reason: 'question' });
    await t.queue.tick();
    t.services.sessions.update('s', { status: 'idle', waiting_reason: null });
    t.agterm.foregrounds.set('T:left', null);
    await t.queue.tick();
    expect(t.sent()).toEqual([]);
    t.agterm.foregrounds.set('T:left', 'claude');
    await t.queue.tick();
    expect(t.sent()).toEqual(['later']);
  });

  it('never sends automatically to a replacement tab or an unrelated session', async () => {
    const t = await fixture();
    await t.start();
    await t.send('later');
    await t.stop();
    t.agterm.tabs.set('other', 'another tab');
    t.services.sessions.update('s', { agterm_session_id: 'other' });
    await t.queue.tick();
    expect(t.items()[0].state).toBe('failed');
    expect(t.sent()).toEqual([]);
    t.db.prepare('DELETE FROM sessions WHERE id = ?').run('s');
    expect(t.items()).toEqual([]);
  });

  it('can send one queued item early without releasing the rest', async () => {
    const t = await fixture();
    await t.start();
    await t.send('later');
    await t.send('urgent');
    await t.change(t.items()[1].id, 'send');
    await t.queue.tick();
    expect(t.sent()).toEqual(['urgent']);
    await t.stop();
    await t.queue.tick();
    expect(t.sent()).toEqual(['urgent', 'later']);
  });

  it('waits for the same Codex thread to finish, ignoring commentary and aborted turns', async () => {
    const t = setup();
    const id = 'agterm:T:left';
    const log = new ChatLog();
    const event = (type: string, extra: object = {}) => log.add(JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type, ...extra } }), 0);
    const sync = async (path = '/tmp/rollout-a.jsonl') => {
      const snapshot = parseTrees([{ result: { tree: { workspaces: [{ sessions: [{ id: 'T', name: 'work', cwd: '/work', foreground: ['codex'] }] }] } } }]);
      snapshot.panes[0].thread = { path, name: null, turn: { ...log.turn } };
      await t.services.sessions.syncAgterm(snapshot);
      await t.services.cards.queue.tick();
    };
    t.agterm.tabs.set('T', 'work');
    t.agterm.screens.set('T', '› ');
    event('task_started');
    await sync();
    await t.json('POST', '/api/cards/' + id + '/message', { text: 'next', mode: 'auto' });
    event('agent_message', { phase: 'commentary', message: 'working' });
    await sync();
    event('turn_aborted', { last_agent_message: 'partial' });
    await sync();
    expect(t.agterm.sent).toHaveLength(0);
    event('task_started');
    event('agent_message', { phase: 'final_answer', message: 'done' });
    event('task_complete');
    await sync();
    expect(t.agterm.sent.map((m) => m.text)).toEqual(['next']);
  });
});

describe('queue delivery boundaries', () => {
  it('checks activity after refresh just before input', async () => {
    const t = await fixture();
    Object.assign(t.agterm, { refresh: async () => t.services.sessions.update('s', { status: 'active' }) });
    expect((await t.send('later')).body.queue[0].text).toBe('later');
    expect(t.sent()).toEqual([]);
    expect(t.db.prepare('SELECT count(*) FROM messages').pluck().get()).toBe(0);
  });

  it('requires a new Claude prompt before accepting a second stop', async () => {
    const t = await fixture();
    await t.start();
    await t.send('one');
    await t.send('two');
    await t.stop();
    await t.queue.tick();
    await t.stop();
    await t.queue.tick();
    expect(t.sent()).toEqual(['one']);
    await t.start();
    await t.stop();
    await t.queue.tick();
    expect(t.sent()).toEqual(['one', 'two']);
  });

  it('ignores local commands when checking for recent work', async () => {
    const t = await fixture();
    await t.services.sessions.deliver(t.services.sessions.row('s')!, '/rename example');
    await t.send('/help');
    await t.send('now');
    expect(t.sent()).toEqual(['/rename example', '/help', 'now']);
  });

  it('keeps images referenced by the queue during pruning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-prune-'));
    try {
      const t = await fixture(dir);
      await t.start();
      const { id } = await t.services.uploads.save(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]));
      utimesSync(join(dir, id), 0, 0);
      await t.json('POST', '/api/cards/s/message', { mode: 'auto', images: [id] });
      expect(t.services.uploads.prune()).toBe(0);
      await t.change(t.items()[0].id, 'remove');
      expect(t.services.uploads.prune()).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers a missed final Claude reply only from the latest completed turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-recovery-'));
    try {
      const path = join(dir, 's.jsonl');
      const t = await fixture();
      await t.start();
      await t.send('later');
      t.services.sessions.update('s', { transcript_path: path });
      const answer = { type: 'assistant', sessionId: 's', timestamp: new Date(Date.now() + 100).toISOString(), message: { content: 'done', stop_reason: 'end_turn' } };
      const recover = async (...lines: object[]) => {
        writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
        await t.services.sessions.recoverQueueStops();
        await t.queue.tick();
      };
      await recover({ ...answer, timestamp: new Date(1).toISOString() });
      await recover({ ...answer, sessionId: 'other' });
      await recover(answer, { type: 'user', message: { content: 'go' } });
      await recover({ ...answer, message: { content: 'working', stop_reason: 'tool_use' } });
      expect(t.sent()).toEqual([]);
      await recover(answer, { type: 'system', subtype: 'turn_duration' });
      expect(t.sent()).toEqual(['later']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function pane(agent: string) {
    const t = setup();
    const id = 'agterm:T:left';
    const snapshot = parseTrees([{ result: { tree: { workspaces: [{ sessions: [{
      id: 'T', name: 'work', cwd: '/work', foreground: [agent], status: 'active', surfaces: [{ kind: 'left', paneID: 'stable' }],
    }] }] } } }]);
    Object.assign(t.agterm, { current: () => snapshot });
    t.agterm.tabs.set('T', 'work');
    t.agterm.screens.set('T', agent === 'codex' ? '› ' : '❯ ');
    const sync = () => t.services.sessions.syncAgterm(snapshot);
    await sync();
    const send = (text: string) => t.json('POST', '/api/cards/' + id + '/message', { text, mode: 'auto' });
    const queue = t.services.cards.queue;
    return { ...t, id, sync, send, queue, live: snapshot.panes[0] };
  }

  it('queues for a hookless Claude tab until completion', async () => {
    const t = await pane('claude');
    expect((await t.send('later')).body.queued).toBe(true);
    t.live.status = 'idle';
    await t.sync();
    await t.queue.tick();
    expect(t.agterm.sent).toHaveLength(0);
    t.live.status = 'completed';
    await t.sync();
    await t.queue.tick();
    expect(t.agterm.sent[0]?.text).toBe('later');
  });

  it('adopts pending messages when a Claude session replaces a placeholder', async () => {
    const t = await pane('claude');
    await t.send('one');
    await t.send('two');
    const headers = { 'X-Agterm-Session': 'T', 'X-Agterm-Pane': 'left', 'X-Agterm-Pane-Id': 'stable' };
    const hook = (event: string) => t.req('POST', '/api/hooks/' + event, {
      session_id: 'real', cwd: '/work', hook_event_name: event, prompt: 'go', last_assistant_message: 'done',
    }, headers);
    await hook('SessionStart');
    expect(t.queue.list(t.id)).toEqual([]);
    expect(t.queue.list('real').map((i) => i.text)).toEqual(['one', 'two']);
    await hook('UserPromptSubmit');
    await hook('Stop');
    await t.queue.tick();
    expect(t.agterm.sent.map((i) => i.text)).toEqual(['one']);
  });

  it('binds a late Codex thread, waits for a complete snapshot and ignores stale blocking', async () => {
    const t = await pane('codex');
    await t.send('one');
    const at = Date.now() + 100;
    const thread = { path: '/tmp/rollout-a.jsonl', name: null, turn: { ...new ChatLog().turn, stopped: at, answerAt: at, answer: 'done' } };
    t.live.status = 'blocked';
    t.live.statusAt = at + 1;
    t.live.thread = thread;
    await t.sync();
    expect(t.services.cards.card(t.id).waitingForInput).toBe(true);
    expect((await t.send('stale queue click')).status).toBe(409);
    t.live.statusAt = at - 1;
    await t.sync();
    t.live.thread = undefined;
    await t.queue.tick();
    expect(t.queue.list(t.id)[0].state).toBe('waiting');
    t.live.thread = thread;
    await t.queue.tick();
    expect(t.agterm.sent.map((i) => i.text)).toEqual(['one']);
  });

  it('accepts its own compact marker but respects an earlier one', async () => {
    const t = await pane('codex');
    t.live.thread = { path: '/tmp/rollout-a.jsonl', name: null, turn: { ...new ChatLog().turn, active: true, started: 1 } };
    await t.sync();
    await t.send('/compact');
    t.live.status = 'idle';
    Object.assign(t.live.thread.turn, { active: false, answer: 'done', stopped: 2, answerAt: 2 });
    await t.sync();
    t.services.sessions.update(t.id, { compacting_at: Date.now() });
    await t.queue.tick();
    expect(t.agterm.sent).toEqual([]);
    t.services.sessions.update(t.id, { compacting_at: null });
    await t.queue.tick();
    expect(t.agterm.sent.map((i) => i.text)).toEqual(['/compact']);
    expect(t.services.sessions.row(t.id)?.compacting_at).toBeTruthy();
  });
});
