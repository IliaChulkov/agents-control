import { describe, expect, it } from 'vitest';
import type { Card, SentMessage } from '../../shared/types.js';
import { AgtermWatcher, isAgentName, parseTrees } from './agterm.js';
import { setup } from '../test/helpers.js';

const TAB = 'TAB-1';

async function started(id = 's1') {
  const t = setup();
  t.agterm.tabs.set(TAB, 'cc repo');
  await t.req('POST', '/api/hooks/SessionStart', { session_id: id, cwd: '/work/repo', transcript_path: `/nonexistent/${id}.jsonl`, hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': TAB, 'X-Agterm-Pane': 'left' });
  const card = async () => (await t.json<Card[]>('GET', '/api/cards')).body.find((c) => c.id === id) as Card;
  return { t, card };
}

describe('typing into a tab only while its agent runs', () => {
  it('sends a message to the agent and refuses when a shell has the pane', async () => {
    const { t, card } = await started();
    t.agterm.foregrounds.set(`${TAB}:left`, 'claude');
    expect((await card()).canMessage).toBe(true);
    expect((await t.json<SentMessage>('POST', '/api/cards/s1/message', { text: 'привет' })).body.delivered).toBe(true);
    expect(t.agterm.sent).toHaveLength(1);

    for (const shell of ['zsh', 'vim', 'ssh']) {
      t.agterm.foregrounds.set(`${TAB}:left`, shell);
      expect((await card()).canMessage).toBe(false);
      expect((await t.json('POST', '/api/cards/s1/message', { text: 'rm -rf ~' })).status).toBe(409);
      expect((await t.json('POST', '/api/sessions/s1/message', { text: 'rm -rf ~' })).status).toBe(409);
      expect((await t.json('POST', '/api/cards/s1/compact')).status).toBe(409);
    }
    expect(t.agterm.sent).toHaveLength(1);
    expect(t.agterm.keyed).toEqual([]);
  });

  it('checks the pane again right before typing: an agent that has just quit gets nothing', async () => {
    const { t } = await started();
    const row = t.services.sessions.row('s1')!;
    // The card looked reachable a moment ago, the agent quit, and the list of tabs is read again on delivery.
    (t.agterm as unknown as { refresh: () => Promise<void> }).refresh = async () => void t.agterm.foregrounds.set(`${TAB}:left`, 'zsh');
    const sent = await t.services.sessions.deliver(row, 'ls ~/.ssh');
    expect(sent.delivered).toBe(false);
    expect(sent.error).toBe('В этой вкладке агент не запущен, сообщение не отправлено. Возобнови сессию или открой вкладку.');
    const keys = await t.services.sessions.deliver(row, 'Ответ: 1', Date.now(), [], ['1', '\r']);
    expect(keys.delivered).toBe(false);
    await expect(t.services.sessions.press(row, ['\x1b'])).rejects.toThrow('агент не запущен');
    expect(t.agterm.sent).toEqual([]);
    expect(t.agterm.keyed).toEqual([]);
  });

  it('still types the resume line into the shell of a tab whose agent quit', async () => {
    const { t, card } = await started();
    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 's1', prompt: 'работай', hook_event_name: 'UserPromptSubmit' }, { 'X-Agterm-Session': TAB });
    t.agterm.foregrounds.set(`${TAB}:left`, null);
    expect((await card()).canMessage).toBe(false);
    const resumed = await t.json<{ reused: boolean; agtermSessionId: string }>('POST', '/api/cards/s1/resume');
    expect(resumed.status).toBe(200);
    expect(resumed.body).toMatchObject({ reused: true, agtermSessionId: TAB });
    expect(t.agterm.sent.at(-1)).toMatchObject({ target: TAB, text: "claude --resume 's1'" });
  });

  it('knows an agent from a shell prompt and other programs', () => {
    expect(['claude', 'codex', 'kilo'].map(isAgentName)).toEqual([true, true, true]);
    expect([null, 'zsh', 'bash', 'vim', 'ssh', 'tmux', 'node'].map(isAgentName)).toEqual([false, false, false, false, false, false, false]);
    const tree = (sessions: unknown[]) => ({ ok: true, result: { tree: { workspaces: [{ name: 'ws', sessions }] } } });
    const snap = parseTrees([
      tree([
        { id: 'A', name: 'a', cwd: '/w', foreground: ['/bin/zsh', '-lic', "claude --model 'x'; exec /bin/zsh -l"] },
        { id: 'B', name: 'b', cwd: '/w', foreground: ['/bin/zsh', '-l'] },
        { id: 'C', name: 'c', cwd: '/w', foregroundShell: 'zsh' },
        { id: 'D', name: 'd', cwd: '/w', foreground: ['node', '/opt/bin/codex'] },
      ]),
    ]);
    const watcher = new AgtermWatcher({ bin: null, onSnapshot: () => undefined });
    (watcher as unknown as { snapshot: unknown }).snapshot = snap;
    expect(['A', 'B', 'C', 'D', 'gone'].map((id) => watcher.agentInForeground(id, 'left'))).toEqual([true, false, false, true, false]);
  });
});
