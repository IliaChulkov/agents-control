import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/helpers.js';
import { AgentTabs, rememberAgentTab } from './agentTabs.js';
import { parseTrees } from './agterm.js';
import { ChatLog } from './chat.js';

const shell = { foregroundShell: 'zsh', realized: true, active: false, surfaces: [{ kind: 'left' }] };
const agent = { foreground: ['codex'] };
const tree = (state: object) => parseTrees([{ result: { tree: { workspaces: [{ sessions: [
  { id: 'NEW-1', cwd: tmpdir(), ...state }, { id: 'manual', ...shell },
] }] } } }], ['window']);

function fixture() {
  const t = setup();
  const close = vi.fn(async (_id: string, _since: number) => true);
  Object.assign(t.agterm, { closeIdleSession: close });
  return { ...t, close };
}

describe('dedicated agent tabs', () => {
  it('remembers a launched tab across restarts and closes only its empty shell after Codex detaches', async () => {
    const { db, services, agterm, close } = fixture();
    await services.launcher.start({ agent: 'codex', cwd: tmpdir() });
    const running = tree(agent);
    running.panes[0].thread = { path: '/missing.jsonl', name: null, turn: new ChatLog().turn };
    await services.sessions.syncAgterm(running, 1);
    await services.sessions.syncAgterm(tree(shell), 2);
    expect(db.prepare('SELECT type FROM events WHERE session_id = ? ORDER BY id DESC LIMIT 1').get('agterm:NEW-1:left')).toEqual({ type: 'agterm.detached' });
    expect(services.sessions.row('agterm:NEW-1:left')).toMatchObject({ status: 'ended', agterm_session_id: null });
    const restarted = new AgentTabs(db, agterm);
    await restarted.sync(tree(shell), 1000);
    await restarted.sync(tree(shell), 2000);
    expect(close).not.toHaveBeenCalled();
    await restarted.sync(tree(shell), 16000);
    await restarted.sync(tree(shell), 31000);
    expect(close.mock.calls).toEqual([['NEW-1', 1000]]);
    expect(db.prepare('SELECT * FROM agent_tabs').all()).toEqual([]);
  });

  it('waits for the agent to appear and restarts the grace period after a failed close', async () => {
    const { db, agterm, close } = fixture();
    rememberAgentTab(db, 'NEW-1');
    const tabs = new AgentTabs(db, agterm);
    close.mockResolvedValueOnce(false);
    await tabs.sync(tree(shell), 0);
    await tabs.sync(tree(shell), 15000);
    await tabs.sync(tree(agent), 16000);
    await tabs.sync(tree(shell), 17000);
    await tabs.sync(tree(agent), 27000);
    await tabs.sync(tree(shell), 28000);
    expect(close).not.toHaveBeenCalled();
    await tabs.sync(tree(shell), 38000);
    await tabs.sync(tree(shell), 39000);
    await tabs.sync(tree(shell), 49000);
    expect(close.mock.calls).toEqual([['NEW-1', 28000], ['NEW-1', 39000]]);
  });

  it.each([
    { active: true }, { lastSelectedAt: 5 }, { hasSplit: true }, { scratch: true }, { overlay: true },
    { surfaces: [{ kind: 'left' }, { kind: 'scratch' }] }, { foreground: ['vim'] }, { foregroundShell: undefined },
    { flagged: true }, { remoteHost: 'host' }, { realized: false }, { status: 'blocked' }, { ask: {} },
  ])('does not close a protected or unverified tab %o', async (state) => {
    const { db, agterm, close } = fixture();
    rememberAgentTab(db, 'NEW-1');
    const tabs = new AgentTabs(db, agterm);
    await tabs.sync(tree(agent), 0);
    await tabs.sync(tree(shell), 1000);
    await tabs.sync(tree({ ...shell, ...state }), 10000);
    await tabs.sync(tree({ ...shell, ...state }), 20000);
    expect(close).not.toHaveBeenCalled();
  });

  it('forgets a closed tab only after repeated missing snapshots', async () => {
    const { db, agterm } = fixture();
    rememberAgentTab(db, 'NEW-1');
    const tabs = new AgentTabs(db, agterm);
    await tabs.sync(tree(agent), 0);
    await tabs.sync(parseTrees([]), 1000);
    await tabs.sync(tree(agent), 11000);
    await tabs.sync(parseTrees([]), 20000);
    await tabs.sync(parseTrees([]), 35000);
    expect(db.prepare('SELECT * FROM agent_tabs').all()).toEqual([{ id: 'NEW-1', seen: 1 }]);
    await tabs.sync(parseTrees([]), 51000);
    expect(db.prepare('SELECT * FROM agent_tabs').all()).toEqual([]);
  });

  it('keeps a live Claude card and waits for SessionEnd', async () => {
    const { services, req, close } = fixture();
    await services.launcher.start({ agent: 'claude', cwd: tmpdir() });
    const hook = (event: string) => req('POST', '/api/hooks/' + event, { session_id: 'c', cwd: tmpdir(), hook_event_name: event }, { 'X-Agterm-Session': 'NEW-1' });
    await hook('SessionStart');
    const sync = (state: object, now: number) => services.sessions.syncAgterm(tree(state), now);
    await sync({ foreground: ['claude'] }, 1);
    await sync(shell, 1000);
    await sync(shell, 11000);
    expect(close).not.toHaveBeenCalled();
    await hook('SessionEnd');
    await sync(shell, 12000);
    await sync(shell, 22000);
    expect(close.mock.calls).toEqual([['NEW-1', 12000]]);
  });
});
