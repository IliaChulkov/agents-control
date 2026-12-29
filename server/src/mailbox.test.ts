import { describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { parseTrees } from './agterm.js';
import { Mailbox } from './mailbox.js';

async function agents() {
  const t = setup({ codexHome: '/missing/codex' });
  t.agterm.tabs.set('tab', 'app');
  const hook = (id: string, event: string) => t.req('POST', '/api/hooks/' + event,
    { session_id: id, cwd: '/work/app', hook_event_name: event, prompt: 'Fix token=private https://private/path', transcript_path: '/missing/' + id },
    { 'X-Agterm-Session': 'tab', 'X-Agterm-Pane': id });
  for (const id of ['left', 'right']) await hook(id, 'SessionStart');
  await hook('left', 'UserPromptSubmit');
  return { ...t, hook };
}

const snapshot = () => parseTrees([{ result: { tree: { workspaces: [{ sessions: [{
  id: 'tab', hasSplit: true, foreground: ['claude'], splitForeground: ['claude'],
  surfaces: [{ kind: 'left', paneID: 'one' }, { kind: 'right', paneID: 'two' }],
}] }] } } }]);

describe('agent mailbox', () => {
  it('lists active peers on older terminals, filters self, redacts secrets and retires a note on the next turn', async () => {
    const t = await agents();
    const query = async (agtermPane: string, extra = {}) =>
      (await t.json('POST', '/api/mailbox', { agtermSessionId: 'tab', agtermPane, ...extra })).body.peers;
    expect(await query('left')).toEqual([]);
    expect(await query('left', { all: true })).toMatchObject([{ id: 'right', status: 'idle' }]);
    expect(await query('right')).toMatchObject([{ id: 'left', task: 'app', project: '/work/app' }]);
    t.services.sessions.update('left', { agent_title: 'Fix token=private https://private/path' });
    await query('left', { task: 'Patch login.ts' });
    expect(await query('right')).toMatchObject([{ task: 'Patch login.ts' }]);
    expect((await t.req('POST', '/api/mailbox', { task: 'unbound' })).status).toBe(409);
    expect((await t.req('POST', '/api/mailbox', { task: 'x'.repeat(161), agtermSessionId: 'tab', agtermPane: 'left' })).status).toBe(400);
    await t.hook('left', 'Stop');
    expect(await query('right')).toEqual([]);
    await t.hook('left', 'UserPromptSubmit');
    expect(await query('right')).toMatchObject([{ task: 'Fix […] […]' }]);
  });

  it('uses the resumed Codex thread when the environment still points at an older pane', async () => {
    const t = await agents();
    const thread = '11111111-2222-4333-8444-555555555555';
    t.services.sessions.update('left', { agent: 'codex', kind: 'agterm', transcript_path: '/tmp/rollout-' + thread + '.jsonl' });
    const caller = { agtermSessionId: 'old', paneId: 'previous', codexThreadId: thread };
    expect(await t.services.mailbox.query(caller)).toEqual([]);
    await t.services.mailbox.query({ ...caller, agtermSessionId: 'tab', agtermPane: 'right', task: 'Update agent coordination' });
    const stale = { agtermSessionId: 'tab', agtermPane: 'left', codexThreadId: '22222222-2222-4333-8444-555555555555', task: 'Wrong chat' };
    expect((await t.req('POST', '/api/mailbox', stale)).status).toBe(409);
    expect(await t.services.mailbox.query({})).toMatchObject([{ id: 'left', task: 'Update agent coordination' }]);
  });

  it('never sends raw prompts, auto-generated tab names or session names and resolves child titles and branches', async () => {
    const t = await agents();
    const { sessions, cards, mailbox, tasks } = t.services;
    const raw = 'DB_PASSWORD=hidden {"token":"private"}';
    sessions.update('left', { title: raw, session_title: raw, agterm_tab_name: raw });
    expect(await mailbox.query({})).toMatchObject([{ task: 'app' }]);
    await mailbox.query({ agtermSessionId: 'tab', task: raw });
    expect(JSON.stringify(await mailbox.query({}))).not.toMatch(/hidden|private/);
    tasks.upsertMany('right', sessions.row('right')!.project_id!, [{ extId: 'S1', title: 'Fix login', note: null }]);
    sessions.update('left', { parent_session_id: 'right', task_ext_id: 'S1', cwd: '/work/fix', last_prompt_at: 1 });
    cards.branches.get = async (cwd) => cwd === '/work/fix' ? 'feat/login' : null;
    expect(await mailbox.query({})).toMatchObject([{ task: 'S1 Fix login', branch: 'feat/login' }]);
  });

  it('checks the actual side after a swap by pane ID', async () => {
    const t = await agents();
    t.services.sessions.update('left', { agterm_pane_id: 'two' });
    t.services.sessions.update('right', { agterm_pane_id: 'one' });
    t.agterm.foregrounds.set('tab:left', null);
    await t.services.mailbox.sync(snapshot());
    expect(await t.services.mailbox.query({ all: true })).toMatchObject([{ id: 'left' }]);
    expect(await t.services.mailbox.query({ agtermSessionId: 'tab', paneId: 'two' })).toEqual([]);
  });

  it('drops the note on idle even when an agent has no prompt timestamps', async () => {
    const t = await agents();
    const { sessions, mailbox } = t.services;
    sessions.update('left', { agent: 'kilo', kind: 'agterm', last_prompt_at: null });
    await mailbox.query({ agtermSessionId: 'tab', task: 'Fix auth' });
    expect(await mailbox.query({})).toMatchObject([{ task: 'Fix auth' }]);
    sessions.update('left', { status: 'idle' });
    await mailbox.sync(snapshot());
    sessions.update('left', { status: 'active' });
    expect(await mailbox.query({})).toMatchObject([{ task: 'app' }]);
  });

  it('tracks notices behind a full read batch and resends to a restarted pane without clearing other mail', async () => {
    const t = await agents();
    const foreign = JSON.stringify({ instance: 'other', type: 'agents-control.work.v1', task: 'other' });
    const inbox = Array.from({ length: 33 }, (_, i) => ({ id: String(i), from: 'tab:one', body: foreign }));
    const acked: string[] = [];
    let sent = 0;
    const box = new Mailbox(t.services.db, t.services.sessions, t.services.cards, t.services.launcher.codexHome, async (args, body) => {
      const as = args[args.indexOf('--as') + 1];
      if (args[0] === 'read') return as === 'tab:two' ? { messages: inbox.slice(0, 32), remaining: Math.max(0, inbox.length - 32) } : {};
      if (args[0] === 'ack') {
        for (const id of args.slice(1, -2)) {
          acked.push(id);
          inbox.splice(inbox.findIndex((m) => m.id === id), 1);
        }
        return {};
      }
      const messageID = 'own-' + ++sent;
      inbox.push({ id: messageID, from: as, body: body! });
      return { messageID };
    });
    await box.sync(snapshot());
    expect(inbox).toHaveLength(34);
    t.services.sessions.update('left', { agent_title: 'New task' });
    await box.sync(snapshot());
    expect(acked).toEqual(['own-1']);
    expect(inbox).toHaveLength(34);
    expect(JSON.parse(inbox[33].body).task).toBe('New task');
    inbox.length = 0;
    await box.sync({ ...snapshot(), scanStartedAt: Date.now() + 100 });
    expect(inbox).toHaveLength(1);
    expect(sent).toBe(3);
  });

  it('addresses live pane IDs, replaces only its work notices and clears completed work', async () => {
    const t = await agents();
    const inbox = [{ id: 'other', from: 'tab:one', body: 'private' }];
    const sends: string[][] = [];
    const box = new Mailbox(t.services.db, t.services.sessions, t.services.cards, t.services.launcher.codexHome, async (args, body) => {
      const as = args[args.indexOf('--as') + 1];
      if (args[0] === 'read') return { messages: as === 'tab:two' ? inbox : [] };
      if (args[0] === 'ack') {
        expect(as).toBe('tab:two');
        expect(args.slice(1, -2)).toEqual(['ours']);
        inbox.splice(1);
      } else {
        sends.push(args);
        inbox.push({ id: 'ours', from: as, body: body! });
      }
      return {};
    });
    await box.sync(snapshot());
    await box.sync(snapshot());
    expect(sends).toEqual([['send', '--stdin', '--as', 'tab:one', '--to', 'tab:two']]);
    expect(JSON.parse(inbox[1].body)).toMatchObject({ project: '/work/app', status: 'active', agent: 'claude' });
    t.services.sessions.update('left', { step: 'правит login.ts' });
    await box.sync(snapshot());
    expect(inbox).toHaveLength(2);
    expect(JSON.parse(inbox[1].body).file).toBe('login.ts');
    await t.hook('left', 'Stop');
    await box.sync(snapshot());
    expect(inbox.map((m) => m.id)).toEqual(['other']);
    expect(t.agterm.sent).toHaveLength(0);
  });

  it('ignores partial snapshots and remote sessions and retries unavailable mailboxes', async () => {
    const t = await agents();
    let calls = 0;
    const box = new Mailbox(t.services.db, t.services.sessions, t.services.cards, t.services.launcher.codexHome, async () => {
      calls++;
      throw new Error('unavailable');
    });
    const partial = snapshot();
    partial.partial = true;
    partial.panes[0].remote = true;
    await box.sync(partial);
    expect(await box.query({ all: true })).toMatchObject([{ id: 'right' }]);
    expect(calls).toBe(0);
    const remote = snapshot();
    remote.panes[0].remote = true;
    await box.sync(remote);
    expect(await box.query({})).toEqual([]);
    expect(calls).toBe(1);
    await box.sync(remote);
    expect(calls).toBe(2);
  });
});
