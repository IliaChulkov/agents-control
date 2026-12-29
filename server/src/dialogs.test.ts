import { describe, expect, it } from 'vitest';
import type { Card, CardDetail, RemoteControlResult } from '../../shared/types.js';
import { detectAgent, parseTrees } from './agterm.js';
import { dialogKeys, parseDialog, parseRemote, parseSuggestion } from './dialogs.js';
import { setup } from '../test/helpers.js';

const TRUST = `Last login: Wed Nov 25 12:23:10 on ttys008
~/git/new ❯ claude

─────────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:

 /Users/me/git/new

 Quick safety check: Is this a project you created or one you trust? (Like your own
 code, a well-known open source project, or work from your team).

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;

const PERMISSION = `⏺ computer-use - request_access (MCP)(apps: ["Simulator"])

─────────────────────────────────────────────────────────────────────────────────────
 Tool use

   computer-use - request_access(apps: ["Simulator"]) (MCP)

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for computer-use - request_access commands in
      /Users/me/git/app
   3. No, and tell Claude what to do differently (esc)

 Esc to cancel · Tab to amend
`;

function tree(sessions: Record<string, unknown>[]) {
  return { ok: true, result: { tree: { workspaces: [{ name: 'ws', sessions }] } } };
}

describe('parseDialog', () => {
  it('reads the folder trust dialog', () => {
    const d = parseDialog(TRUST);
    expect(d?.options).toEqual(['No, exit', 'Yes, I trust this folder']);
    expect(d?.selected).toBe(0);
    expect(d?.text.startsWith('Accessing workspace:\n\n/Users/me/git/new')).toBe(true);
    expect(d?.text).toContain('Security guide');
  });

  it('reads a numbered permission prompt with a wrapped option', () => {
    const d = parseDialog(PERMISSION);
    expect(d?.options).toEqual([
      'Yes',
      "Yes, and don't ask again for computer-use - request_access commands in /Users/me/git/app",
      'No, and tell Claude what to do differently (esc)',
    ]);
    expect(d?.selected).toBe(0);
    expect(d?.text).toContain('Do you want to proceed?');
    expect(d?.text.startsWith('Tool use')).toBe(true);
  });

  it('ignores the normal prompt and a running agent', () => {
    expect(parseDialog('─────────\n❯ fix the bug\n─────────\n  ? for shortcuts\n')).toBeNull();
    expect(parseDialog('✻ Thinking… (esc to interrupt)\n')).toBeNull();
    expect(parseDialog('')).toBeNull();
  });

  it('types the option number in a numbered menu and moves with arrows otherwise', () => {
    const d = { text: 't', options: ['a', 'b', 'c'], selected: 0, numbered: false };
    expect(dialogKeys(d, 0)).toEqual(['\r']);
    expect(dialogKeys(d, 2)).toEqual(['\x1b[B', '\x1b[B', '\r']);
    expect(dialogKeys({ ...d, selected: 2 }, 1)).toEqual(['\x1b[A', '\r']);
    expect(dialogKeys({ ...d, numbered: true, selected: 2 }, 0)).toEqual(['1']);
  });

  it('does not take numbered lines above the menu as options', () => {
    const spoof = PERMISSION.replace(' Do you want to proceed?', ' 1. Yes\n 2. No\n Do you want to proceed?');
    expect(parseDialog(spoof)?.options).toEqual(parseDialog(PERMISSION)?.options);
    expect(parseDialog(spoof)?.text).toContain('2. No');
    expect(parseDialog(PERMISSION.replace('   3. No,', ' ❯ 3. No,'))).toBeNull();
    expect(parseDialog(PERMISSION.replace('   3. No,', '   5. No,'))).toBeNull();
  });
});

const BASH = `⏺ Bash(date > /tmp/x/perm.txt)

────────────────────────────────────────────────────────────
 Bash command
 Write current date to perm.txt file
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 │ date > /tmp/x/perm.txt
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to /private/tmp/claude-501/-Users-johnappleseed-s
      ample-agents-control/0f3c2a1e-6b7d-4e9a-9c2b-5d8e7f6a1b2c/scratchpad from
      this project
   3. No

 Esc to cancel · Tab to amend · ctrl+e to explain
`;

describe('parseDialog with a dashed command box', () => {
  it('keeps the command, dedents the text and joins a hard-wrapped option', () => {
    const d = parseDialog(BASH);
    expect(d?.text.split('\n')[0]).toBe('Bash command');
    expect(d?.text).toContain('│ date > /tmp/x/perm.txt');
    expect(d?.options[1]).toBe('Yes, and always allow access to /private/tmp/claude-501/-Users-johnappleseed-sample-agents-control/0f3c2a1e-6b7d-4e9a-9c2b-5d8e7f6a1b2c/scratchpad from this project');
  });
});

describe('detectAgent', () => {
  it('finds the agent inside a shell -c command', () => {
    expect(detectAgent(['zsh', '-lc', "SOME_FLAG=1 /Users/me/.local/bin/claude; exec zsh -l"])).toBe('claude');
    expect(detectAgent(['/bin/zsh', '-lic', `export AGC_ROLE='worker'; "$HOME/.agents-control/bin/agc" child-register >/dev/null 2>&1; codex -m 'x'; exec /bin/zsh -l`])).toBe('codex');
    expect(detectAgent(['zsh', '-l'])).toBeNull();
    expect(detectAgent(['zsh', '-lc', 'npm run dev'])).toBeNull();
  });
});

describe('terminal dialogs on cards', () => {
  it('blocks plain messages on the folder trust screen even before the first dialog poll', async () => {
    const t = setup();
    t.agterm.tabs.set('NEW', 'cc new');
    await t.services.sessions.syncAgterm(parseTrees([tree([{ id: 'NEW', cwd: '/work/new', foreground: ['claude'] }])]));
    const id = encodeURIComponent('agterm:NEW:left');
    t.agterm.screens.set('NEW', 'Trust this folder?\n\n /work/new\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel');
    for (const path of ['sessions', 'cards']) {
      const sent = await t.json('POST', `/api/${path}/${id}/message`, { text: '2' });
      expect(sent.body).toMatchObject({ delivered: false, error: expect.any(String) });
    }
    expect(t.agterm.sent).toHaveLength(0);
    expect(t.agterm.keyed).toHaveLength(0);
    t.agterm.screens.set('NEW', 'Welcome to Claude Code\n❯ ');
    expect((await t.json('POST', `/api/cards/${id}/message`, { text: '2' })).body).toMatchObject({ delivered: true });
  });

  it('raises a claude tab that waits on the trust dialog and answers it with keys', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-T', 'cc new');
    await t.services.sessions.syncAgterm(parseTrees([tree([{ id: 'TAB-T', name: 'cc new', cwd: '/work/new', foreground: ['claude'] }])]));
    const id = 'agterm:TAB-T:left';
    t.agterm.screens.set('TAB-T', TRUST);
    await t.services.dialogs.poll();
    const card = (await t.json<CardDetail>('GET', `/api/cards/${encodeURIComponent(id)}`)).body;
    expect(card).toMatchObject({ activity: 'attention', attention: 'permission', dialog: { options: ['No, exit', 'Yes, I trust this folder'], selected: 0 } });
    expect((await t.json<Card[]>('GET', '/api/cards')).body.find((c) => c.id === id)?.attention).toBe('permission');

    const text = card.dialog?.text as string;
    expect((await t.json('POST', `/api/cards/${encodeURIComponent(id)}/dialog`, { option: 1, text: 'other' })).status).toBe(409);
    expect((await t.json('POST', `/api/cards/${encodeURIComponent(id)}/dialog`, { option: 5, text })).status).toBe(400);
    expect((await t.json('POST', `/api/cards/${encodeURIComponent(id)}/dialog`, { option: '1', text })).status).toBe(400);
    const res = await t.json('POST', `/api/cards/${encodeURIComponent(id)}/dialog`, { option: 1, text });
    expect(res).toMatchObject({ status: 200, body: { delivered: true } });
    expect(t.agterm.keyed.at(-1)).toEqual({ target: 'TAB-T', pane: 'left', steps: ['\x1b[B', '\r'] });
    expect((await t.json<CardDetail>('GET', `/api/cards/${encodeURIComponent(id)}`)).body).toMatchObject({ activity: 'idle', dialog: null });

    t.agterm.screens.set('TAB-T', 'Welcome to Claude Code\n❯ \n? for shortcuts\n');
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', `/api/cards/${encodeURIComponent(id)}`)).body.dialog).toBeNull();
  });

  it('shows the real permission prompt of a hooked claude session and stops waiting once it is answered in the tab', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-P', 'cc app');
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: '/work/app', transcript_path: '/nonexistent/p1.jsonl', hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' });
    t.agterm.screens.set('TAB-P', PERMISSION);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/p1')).body).toMatchObject({ activity: 'attention', attention: 'permission', dialog: { selected: 0 } });

    await t.req('POST', '/api/hooks/Notification', { session_id: 'p1', notification_type: 'permission_prompt', message: 'Claude needs your permission', hook_event_name: 'Notification' }, { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' });
    await t.services.dialogs.poll();
    const card = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(card).toMatchObject({ attention: 'permission', dialog: { selected: 0 } });
    expect(card.dialog?.options).toHaveLength(3);

    t.agterm.screens.set('TAB-P', '⏺ Done\n❯ \n');
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/p1')).body).toMatchObject({ activity: 'running', attention: null, dialog: null });
    await t.req('POST', '/api/hooks/Notification', { session_id: 'p1', notification_type: 'idle_prompt', message: 'Claude is waiting for your input', hook_event_name: 'Notification' }, { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' });
    expect((await t.json<CardDetail>('GET', '/api/cards/p1')).body.activity).toBe('idle');
  });
});

const IDLE = `⏺ Корзина готова к проверке.

✻ Sautéed for 5s · done 17:56

─────────────────────────────────────────────────────────────────────────────────────
❯ проверь корзину в ветке feature/cart
─────────────────────────────────────────────────────────────────────────────────────
  Model: Opus 5.5 | Ctx: 12.3k | ⎇ design/cart | (+0,-0)
  ⏵⏵ auto mode on (shift+tab to cycle)
`;

describe('prompt suggestion', () => {
  it('reads the input box line and its first column', () => {
    expect(parseSuggestion(IDLE)).toEqual({ text: 'проверь корзину в ветке feature/cart', column: 2 });
    expect(parseSuggestion(IDLE.replace(/❯ .*/, '❯ '))).toBeNull();
    expect(parseSuggestion(IDLE.replace(/❯ .*/, '❯ Try "fix lint errors"'))).toBeNull();
    expect(parseSuggestion(TRUST)).toBeNull();
    expect(parseSuggestion(IDLE.replace(/^(─+)\n❯/m, '──────────────────────────────────────────────────────────── photo-to-add ─\n❯'))?.text).toBe('проверь корзину в ветке feature/cart');
  });

  it('shows the suggestion of an idle card only while the caret stays at the prompt', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-S', 'cc app');
    const headers = { 'X-Agterm-Session': 'TAB-S', 'X-Agterm-Pane': 'left' };
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: '/work/app', transcript_path: '/nonexistent/s1.jsonl', hook_event_name: 'SessionStart' }, headers);
    await t.req('POST', '/api/hooks/Stop', { session_id: 's1', hook_event_name: 'Stop' }, headers);
    t.agterm.screens.set('TAB-S', IDLE);
    t.agterm.cursors.set('TAB-S', 2);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body).toMatchObject({ busy: false, suggestion: 'проверь корзину в ветке feature/cart' });

    t.agterm.screens.set('TAB-S', IDLE.replace(/❯ .*/, '❯ '));
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.suggestion).toBeNull();
    t.agterm.screens.set('TAB-S', IDLE);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.suggestion).toBe('проверь корзину в ветке feature/cart');

    t.agterm.cursors.set('TAB-S', 57);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.suggestion).toBe('проверь корзину в ветке feature/cart');
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.suggestion).toBeNull();

    t.agterm.cursors.set('TAB-S', 2);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.suggestion).toBeNull();

    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 's1', prompt: 'go', hook_event_name: 'UserPromptSubmit' }, headers);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body).toMatchObject({ busy: true, suggestion: null });

    await t.req('POST', '/api/hooks/Stop', { session_id: 's1', hook_event_name: 'Stop' }, headers);
    t.agterm.screens.set('TAB-S', IDLE.replace(/❯ .*/, '❯ '));
    await t.services.dialogs.poll();
    t.agterm.screens.set('TAB-S', IDLE);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.suggestion).toBe('проверь корзину в ветке feature/cart');
    t.agterm.screens.set('TAB-S', IDLE.replace('feature/cart', 'feature/cart и тесты'));
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/s1')).body.suggestion).toBe('проверь корзину в ветке feature/cart и тесты');
  });
});

const PROMPT_BOX = `─────────────────────────────────────────────────────────────────────────────────────
❯ \u00a0
─────────────────────────────────────────────────────────────────────────────────────
  Model: Opus 5.5 | Ctx: 0 | ⎇ main | (+0,-0)
  ⏵⏵ auto mode on (shift+tab to cycle)
`;

const RC_ON = `❯ /remote-control

  /remote-control is active · Continue here, on your phone, or at
  https://claude.ai/code/session_01AbC
${PROMPT_BOX}`;

const RC_PANEL = `${'\n'.repeat(20)}▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔
  Remote Control

  This session is available in the Claude mobile app and at
  https://claude.ai/code/session_01AbC.

    Disconnect this session
    Show QR code   Scan with your phone to open this session
  ❯ Continue

  ↑/↓ to navigate · Enter to select · Esc to close
`;

describe('remote control', () => {
  it('tells the panel of an active remote control from the line it prints when it turns on', () => {
    expect(parseRemote(RC_PANEL)).toEqual({ panel: true, active: true, url: 'https://claude.ai/code/session_01AbC' });
    expect(parseRemote(RC_ON)).toEqual({ panel: false, active: true, url: 'https://claude.ai/code/session_01AbC' });
    expect(parseRemote(`${RC_ON.replace(PROMPT_BOX, '')}❯ /remote-control\n${PROMPT_BOX}`)).toMatchObject({ panel: false, active: false });
    expect(parseRemote(IDLE)).toEqual({ panel: false, active: false, url: null });
  });

  it('shows the panel left open in an idle tab and the button closes it instead of opening it again', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-R', 'cc app');
    const headers = { 'X-Agterm-Session': 'TAB-R', 'X-Agterm-Pane': 'left' };
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'rc1', cwd: '/work/app', transcript_path: '/nonexistent/rc1.jsonl', hook_event_name: 'SessionStart' }, headers);
    t.agterm.screens.set('TAB-R', RC_PANEL);
    await t.services.dialogs.poll();
    expect((await t.json<CardDetail>('GET', '/api/cards/rc1')).body).toMatchObject({ activity: 'attention', attention: 'permission', dialog: { options: ['Disconnect this session', 'Show QR code   Scan with your phone to open this session', 'Continue'], selected: 2 } });

    const sent = t.agterm.sent.length;
    const res = await t.json<RemoteControlResult>('POST', '/api/cards/rc1/remote-control');
    expect(res.body).toEqual({ delivered: true, error: null, already: true, url: 'https://claude.ai/code/session_01AbC' });
    expect(t.agterm.sent.length).toBe(sent);
    expect(t.agterm.keyed.at(-1)).toEqual({ target: 'TAB-R', pane: 'left', steps: ['\x1b'] });
    expect((await t.json<CardDetail>('GET', '/api/cards/rc1')).body).toMatchObject({ activity: 'idle', dialog: null });
  });

  it('turns remote control on and returns its link, or closes the panel it opened when it was already on', async () => {
    const t = setup();
    t.agterm.tabs.set('TAB-R', 'cc app');
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'rc2', cwd: '/work/app', transcript_path: '/nonexistent/rc2.jsonl', hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': 'TAB-R', 'X-Agterm-Pane': 'left' });
    t.agterm.screens.set('TAB-R', RC_ON);
    expect((await t.json<RemoteControlResult>('POST', '/api/cards/rc2/remote-control')).body).toEqual({ delivered: true, error: null, already: false, url: 'https://claude.ai/code/session_01AbC' });
    expect(t.agterm.sent.at(-1)).toMatchObject({ target: 'TAB-R', text: '/remote-control' });

    const real = t.agterm.send.bind(t.agterm);
    t.agterm.send = async (target, pane, text) => {
      await real(target, pane, text);
      t.agterm.screens.set('TAB-R', RC_PANEL);
    };
    expect((await t.json<RemoteControlResult>('POST', '/api/cards/rc2/remote-control')).body).toMatchObject({ delivered: true, already: true });
    expect(t.agterm.keyed.at(-1)?.steps).toEqual(['\x1b']);

    t.agterm.send = real;
    t.agterm.screens.delete('TAB-R');
    t.services.dialogs.remoteWaitMs = 50;
    expect((await t.json<RemoteControlResult>('POST', '/api/cards/rc2/remote-control')).body).toEqual({ delivered: true, error: null, already: false, url: null });
    t.agterm.tabs.delete('TAB-R');
    expect((await t.json('POST', '/api/cards/rc2/remote-control')).status).toBe(409);
  });
});
