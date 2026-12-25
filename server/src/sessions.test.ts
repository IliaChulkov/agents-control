import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Session, StreamEvent } from '../../shared/types.js';
import { parseTrees } from './agterm.js';
import { EMPTY_GRACE_MS } from './sessions.js';
import { setup } from '../test/helpers.js';

const AG = { 'X-Agterm-Session': 'TAB-1', 'X-Agterm-Pane': 'left', 'X-Agterm-Pane-Id': 'p1' };

function hookBody(event: string, extra: Record<string, unknown> = {}) {
  return { session_id: 's1', transcript_path: '/nonexistent/s1.jsonl', cwd: '/work/repo', hook_event_name: event, ...extra };
}

describe('hooks -> session status', () => {
  it('keeps the project when Claude runs a command in its scratchpad and still follows real folder changes', async () => {
    const t = setup();
    const send = (event: string, cwd: string) => t.req('POST', '/api/hooks/' + event, hookBody(event, { cwd }), AG);
    const get = async () => (await t.json<Session>('GET', '/api/sessions/s1')).body;
    await send('SessionStart', '/work/repo');
    const { projectId } = await get();
    await send('Stop', '/private/tmp/claude-501/s/12345/scratchpad/browser');
    await send('Notification', '/tmp/claude-501/-work-repo/session/scratchpad');
    expect(await get()).toMatchObject({ cwd: '/work/repo', projectId, projectName: 'repo', status: 'idle' });
    expect(t.db.prepare('SELECT name FROM projects').all()).toEqual([{ name: 'repo' }]);
    await send('UserPromptSubmit', '/work/scratchpad');
    expect(await get()).toMatchObject({ cwd: '/work/scratchpad', projectName: 'scratchpad', status: 'active' });
  });

  it('follows SessionStart -> UserPromptSubmit -> AskUserQuestion -> PostToolUse -> Stop -> SessionEnd', async () => {
    const t = setup();
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    const get = async () => (await t.json<Session>('GET', '/api/sessions/s1')).body;

    expect((await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart', { source: 'startup' }), AG)).status).toBe(204);
    let s = await get();
    expect(s).toMatchObject({ status: 'idle', kind: 'claude', agent: 'claude', agtermSessionId: 'TAB-1', agtermPane: 'left', unread: 0, projectName: 'repo', cwd: '/work/repo' });

    await t.req('POST', '/api/hooks/UserPromptSubmit', hookBody('UserPromptSubmit', { prompt: '\n  Почини логин\nподробности' }), AG);
    s = await get();
    expect(s).toMatchObject({ status: 'active', title: 'Почини логин', unread: 0 });

    await t.req('POST', '/api/hooks/UserPromptSubmit', hookBody('UserPromptSubmit', { prompt: 'второй промпт' }), AG);
    expect((await get()).title).toBe('Почини логин');

    await t.req(
      'POST',
      '/api/hooks/PreToolUse',
      hookBody('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Какой вариант?' }, { question: 'А база?' }] } }),
      AG,
    );
    s = await get();
    expect(s).toMatchObject({ status: 'waiting', waitingReason: 'question', unread: 1, lastMessage: 'Какой вариант?\nА база?' });

    await t.req('POST', '/api/hooks/PostToolUse', hookBody('PostToolUse', { tool_name: 'AskUserQuestion' }), AG);
    s = await get();
    expect(s).toMatchObject({ status: 'active', waitingReason: null, unread: 1 });

    const before = events.length;
    await t.req('POST', '/api/hooks/PostToolUse', hookBody('PostToolUse', { tool_name: 'Bash' }), AG);
    expect(events.length).toBe(before);

    await t.req('POST', '/api/hooks/PreToolUse', hookBody('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }), AG);
    expect((await get()).status).toBe('active');

    await t.req('POST', '/api/hooks/Stop', hookBody('Stop', { last_assistant_message: 'Готово, логин починен' }), AG);
    s = await get();
    expect(s).toMatchObject({ status: 'idle', unread: 2, lastMessage: 'Готово, логин починен', waitingReason: null });

    await t.req('POST', '/api/hooks/SessionEnd', hookBody('SessionEnd', { reason: 'exit' }), AG);
    s = await get();
    expect(s.status).toBe('ended');
    expect(s.endedAt).toBeTypeOf('number');

    const rows = t.db.prepare('SELECT type FROM events WHERE session_id = ? ORDER BY id').all('s1') as { type: string }[];
    expect(rows.map((r) => r.type)).toEqual(['SessionStart', 'UserPromptSubmit', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd']);
    expect(events.filter((e) => e.type === 'session.updated').length).toBe(7);
  });

  it('handles permission prompt, plan, idle_prompt and unknown events', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'));
    await t.req('POST', '/api/hooks/Notification', hookBody('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }));
    let s = (await t.json<Session>('GET', '/api/sessions/s1')).body;
    expect(s).toMatchObject({ status: 'waiting', waitingReason: 'permission', unread: 1, lastMessage: 'Claude needs your permission to use Bash' });

    await t.req('POST', '/api/hooks/Notification', hookBody('Notification', { notification_type: 'idle_prompt', message: 'waiting' }));
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.status).toBe('waiting');

    await t.req('POST', '/api/hooks/PostToolUse', hookBody('PostToolUse', { tool_name: 'Bash' }));
    await t.req('POST', '/api/hooks/Notification', hookBody('Notification', { notification_type: 'idle_prompt' }));
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.status).toBe('idle');

    await t.req('POST', '/api/hooks/PreToolUse', hookBody('PreToolUse', { tool_name: 'ExitPlanMode', tool_input: { plan: '# План\n1. сделать' } }));
    s = (await t.json<Session>('GET', '/api/sessions/s1')).body;
    expect(s).toMatchObject({ status: 'waiting', waitingReason: 'plan', lastMessage: '# План\n1. сделать', unread: 2 });

    expect((await t.req('POST', '/api/hooks/Bogus', hookBody('Bogus'))).status).toBe(204);
    expect((await t.req('POST', '/api/hooks/Stop', 'not json')).status).toBe(204);
    expect((await t.req('POST', '/api/hooks/SessionEnd', { ...hookBody('SessionEnd'), session_id: 'unknown' })).status).toBe(204);
    expect((await t.json('GET', '/api/sessions/unknown')).status).toBe(404);
  });

  it('creates the session on a hook without SessionStart and revives ended sessions', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/UserPromptSubmit', hookBody('UserPromptSubmit', { prompt: 'hi' }));
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body).toMatchObject({ status: 'active', title: 'hi' });
    await t.req('POST', '/api/hooks/SessionEnd', hookBody('SessionEnd'));
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart', { source: 'resume' }));
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body).toMatchObject({ status: 'idle', endedAt: null });
  });

  it('unread grows on Stop and resets via seen and UserPromptSubmit', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'));
    await t.req('POST', '/api/hooks/Stop', hookBody('Stop', { last_assistant_message: 'a' }));
    await t.req('POST', '/api/hooks/Stop', hookBody('Stop', { last_assistant_message: 'b' }));
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.unread).toBe(2);
    const seen = await t.json<Session>('POST', '/api/sessions/s1/seen');
    expect(seen.status).toBe(200);
    expect(seen.body.unread).toBe(0);
    await t.req('POST', '/api/hooks/Stop', hookBody('Stop', { last_assistant_message: 'c' }));
    await t.req('POST', '/api/hooks/UserPromptSubmit', hookBody('UserPromptSubmit', { prompt: 'ok' }));
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.unread).toBe(0);
    expect((await t.json('POST', '/api/sessions/nope/seen')).status).toBe(404);
  });

  it('a new SessionStart in the same tab and pane ends the previous session', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'), AG);
    t.services.sessions.update('s1', { title: 'задача' });
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: 'other-pane' }, { ...AG, 'X-Agterm-Pane': 'right' });
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: 's2' }, AG);
    const old = (await t.json<Session>('GET', '/api/sessions/s1')).body;
    expect(old.status).toBe('ended');
    expect((await t.json<Session>('GET', '/api/sessions/s2')).body.status).toBe('idle');
    expect((await t.json<Session>('GET', '/api/sessions/other-pane')).body.status).toBe('idle');

    const list = (await t.json<Session[]>('GET', '/api/sessions')).body;
    expect(list.map((s) => s.id)).toEqual(['s2', 'other-pane', 's1']);

    t.db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(Date.now() - 3 * 3600 * 1000, 's1');
    expect((await t.json<Session[]>('GET', '/api/sessions')).body.map((s) => s.id)).not.toContain('s1');
    expect((await t.json<Session[]>('GET', '/api/sessions?ended=1')).body.map((s) => s.id)).toContain('s1');

    expect((await t.req('DELETE', '/api/sessions/s2')).status).toBe(409);
    expect((await t.req('DELETE', '/api/sessions/s1')).status).toBe(204);
    expect((await t.json('GET', '/api/sessions/s1')).status).toBe(404);
  });

  it('resolve-session: claude id, then agterm tab+pane, then cwd', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'), AG);
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: 'plain', cwd: '/work/other' });

    const r1 = await t.json('POST', '/api/resolve-session', { claudeSessionId: 's1' });
    expect(r1.body.sessionId).toBe('s1');
    const r2 = await t.json('POST', '/api/resolve-session', { agtermSessionId: 'TAB-1', agtermPane: 'left', cwd: '/elsewhere' });
    expect(r2.body.sessionId).toBe('s1');
    expect(r2.body.projectId).not.toBeNull();
    const r3 = await t.json('POST', '/api/resolve-session', { agtermSessionId: 'TAB-1', agtermPane: 'right', cwd: '/work/other' });
    expect(r3.body.sessionId).toBe('plain');
    const r4 = await t.json('POST', '/api/resolve-session', { claudeSessionId: 'missing', cwd: '/nowhere' });
    expect(r4.body.sessionId).toBeNull();
    expect(r4.body.projectId).toBeTypeOf('number');
    const r5 = await t.json('POST', '/api/resolve-session', {});
    expect(r5.body).toEqual({ sessionId: null, projectId: null });
  });

  it('messages: 409 without agterm tab, delivered via agterm otherwise', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'), AG);
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.canMessage).toBe(false);
    expect((await t.json('POST', '/api/sessions/s1/message', { text: 'hi' })).status).toBe(409);

    t.agterm.tabs.set('TAB-1', 'my tab');
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.canMessage).toBe(true);
    expect((await t.json('POST', '/api/sessions/s1/message', { text: '' })).status).toBe(400);
    const sent = await t.json('POST', '/api/sessions/s1/message', { text: 'продолжай' });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ sessionId: 's1', text: 'продолжай', delivered: true, error: null });
    expect(t.agterm.sent).toEqual([{ target: 'TAB-1', pane: 'left', text: 'продолжай' }]);

    t.agterm.failWith = 'socket gone';
    const failed = await t.json('POST', '/api/sessions/s1/message', { text: 'x' });
    expect(failed.body).toMatchObject({ delivered: false, error: 'socket gone' });

    t.agterm.running = false;
    expect((await t.json('POST', '/api/sessions/s1/message', { text: 'x' })).status).toBe(409);
  });
});

describe('empty sessions', () => {
  it('drops a session that ended without a prompt, keeps one with a prompt, an answer or a transcript', async () => {
    const t = setup();
    const removed: string[] = [];
    t.services.bus.on((e) => (e.type === 'session.removed' || e.type === 'card.removed') && removed.push(`${e.type}:${e.id}`));
    const start = (id: string, extra: Record<string, unknown> = {}) => t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: id, ...extra });
    const end = (id: string, extra: Record<string, unknown> = {}) => t.req('POST', '/api/hooks/SessionEnd', { ...hookBody('SessionEnd'), session_id: id, ...extra });

    await start('empty');
    expect((await t.json('GET', '/api/sessions/empty')).status).toBe(200);
    await end('empty');
    expect((await t.json('GET', '/api/sessions/empty')).status).toBe(404);
    expect(removed).toEqual(['session.removed:empty', 'card.removed:empty']);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM events WHERE session_id = ?').get('empty')).toEqual({ n: 0 });

    await start('prompted');
    await t.req('POST', '/api/hooks/UserPromptSubmit', { ...hookBody('UserPromptSubmit', { prompt: 'привет' }), session_id: 'prompted' });
    await end('prompted');
    expect((await t.json<Session>('GET', '/api/sessions/prompted')).body.status).toBe('ended');

    await start('answered');
    await t.req('POST', '/api/hooks/Stop', { ...hookBody('Stop', { last_assistant_message: 'готово' }), session_id: 'answered' });
    await end('answered');
    expect((await t.json<Session>('GET', '/api/sessions/answered')).body.status).toBe('ended');

    const dir = mkdtempSync(join(tmpdir(), 'agc-empty-'));
    const transcript = join(dir, 'kept.jsonl');
    writeFileSync(transcript, '{"type":"user"}\n');
    await start('kept', { transcript_path: transcript });
    await end('kept', { transcript_path: transcript });
    expect((await t.json<Session>('GET', '/api/sessions/kept')).body.status).toBe('ended');

    // Only a local command ran (`/mcp`) and the user quit: Claude Code still writes a transcript, the card goes.
    const local = join(dir, 'local.jsonl');
    writeFileSync(
      local,
      [
        { type: 'permission-mode', permissionMode: 'auto' },
        { type: 'system', subtype: 'local_command', content: '<command-name>/mcp</command-name>' },
        { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: local commands' } },
        { type: 'user', message: { role: 'user', content: '<command-name>/model</command-name>\n<command-args></command-args>' } },
        { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '<local-command-stdout>Set model</local-command-stdout>' }] } },
        { type: 'cost-state' },
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n',
    );
    await start('local', { transcript_path: local });
    await end('local', { transcript_path: local });
    expect((await t.json('GET', '/api/sessions/local')).status).toBe(404);

    await start('pinned');
    t.services.sessions.update('pinned', { pinned_at: Date.now() });
    await end('pinned');
    expect((await t.json('GET', '/api/sessions/pinned')).status).toBe(200);
  });

  it('drops an empty session replaced in its tab or whose tab closed', async () => {
    const t = setup();
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'), AG);
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart', { source: 'resume' }), session_id: 's2' }, AG);
    expect((await t.json('GET', '/api/sessions/s1')).status).toBe(404);
    expect((await t.json<Session>('GET', '/api/sessions/s2')).body.status).toBe('idle');

    t.agterm.tabs = new Map();
    await t.services.sessions.syncAgterm(parseTrees([tree([])]));
    expect((await t.json('GET', '/api/sessions/s2')).status).toBe(404);
  });

  it('sweeps closed empty sessions and stale empty ones outside agterm, not a live agterm tab', async () => {
    const t = setup();
    const now = Date.now();
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: 'ide' });
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: 'fresh' });
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: 'tab' }, AG);
    await t.req('POST', '/api/hooks/SessionStart', { ...hookBody('SessionStart'), session_id: 'old-ended' }, { ...AG, 'X-Agterm-Pane': 'right' });
    t.services.sessions.update('old-ended', { status: 'ended', ended_at: now });
    for (const id of ['ide', 'tab']) t.services.sessions.update(id, { last_event_at: now - EMPTY_GRACE_MS - 1000 });

    expect(t.services.sessions.pruneEmpty(now).sort()).toEqual(['ide', 'old-ended']);
    expect((await t.json('GET', '/api/sessions/fresh')).status).toBe(200);
    expect((await t.json('GET', '/api/sessions/tab')).status).toBe(200);
  });
});

function tree(sessions: Record<string, unknown>[]) {
  return { ok: true, result: { tree: { workspaces: [{ name: 'ws', sessions }] } } };
}

describe('agterm sync', () => {
  it('detects agents in foreground including node-hosted and split panes', () => {
    const snap = parseTrees([
      tree([
        { id: 'A', name: 'a', cwd: '/w', foreground: ['/Users/x/.local/bin/claude', '--resume', 'x'], status: 'active', statusPane: 'left' },
        { id: 'B', name: 'b', cwd: '/w', foregroundShell: 'zsh' },
        { id: 'C', name: 'c', cwd: '/w', foreground: ['node', '/opt/lib/codex', 'run'], hasSplit: true, splitForeground: ['gemini'], splitCwd: '/w2', status: 'blocked', statusPane: 'right' },
        { id: 'D', name: 'd', cwd: '/w', foreground: ['zsh', '-l', 'run.sh'] },
      ]),
    ]);
    expect([...snap.tabs.keys()]).toEqual(['A', 'B', 'C', 'D']);
    expect(snap.panes.map((p) => [p.sessionId, p.pane, p.agent, p.status, p.cwd])).toEqual([
      ['A', 'left', 'claude', 'active', '/w'],
      ['C', 'left', 'codex', 'idle', '/w'],
      ['C', 'right', 'gemini', 'blocked', '/w2'],
    ]);
  });

  it('creates agterm sessions, binds tab names to claude sessions, ends and removes on tab close', async () => {
    const t = setup();
    const removed: string[] = [];
    t.services.bus.on((e) => e.type === 'session.removed' && removed.push(e.id));
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'), AG);
    t.services.sessions.update('s1', { title: 'задача' });

    const snap1 = parseTrees([
      tree([
        { id: 'TAB-1', name: 'claude tab', cwd: '/work/repo', foreground: ['claude'] },
        { id: 'TAB-2', name: 'codex tab', cwd: '/work/repo', foreground: ['codex'], status: 'active' },
      ]),
    ]);
    t.agterm.tabs = new Map([...snap1.tabs.values()].map((x) => [x.id, x.name]));
    await t.services.sessions.syncAgterm(snap1);
    let list = (await t.json<Session[]>('GET', '/api/sessions')).body;
    expect(list.find((s) => s.id === 's1')).toMatchObject({ agtermTabName: 'claude tab', canMessage: true, status: 'idle' });
    expect(list.find((s) => s.id === 'agterm:TAB-1:left')).toBeUndefined();
    expect(list.find((s) => s.id === 'agterm:TAB-2:left')).toMatchObject({ kind: 'agterm', agent: 'codex', status: 'active', agtermTabName: 'codex tab', projectName: 'repo' });

    const snap2 = parseTrees([tree([{ id: 'TAB-1', name: 'renamed', cwd: '/work/repo', foreground: ['claude'] }, { id: 'TAB-2', name: 'codex tab', cwd: '/work/repo', foreground: ['codex'], status: 'completed' }])]);
    await t.services.sessions.syncAgterm(snap2);
    list = (await t.json<Session[]>('GET', '/api/sessions')).body;
    expect(list.find((s) => s.id === 'agterm:TAB-2:left')).toMatchObject({ status: 'idle', unread: 1 });
    expect(list.find((s) => s.id === 's1')?.agtermTabName).toBe('renamed');

    const snap3 = parseTrees([tree([{ id: 'TAB-2', name: 'codex tab', cwd: '/work/repo', foreground: ['codex'], status: 'blocked' }])]);
    t.agterm.tabs = new Map([['TAB-2', 'codex tab']]);
    await t.services.sessions.syncAgterm(snap3);
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body).toMatchObject({ status: 'ended', canMessage: false });
    expect((await t.json<Session>('GET', '/api/sessions/agterm:TAB-2:left')).body).toMatchObject({ status: 'waiting', unread: 1 });

    await t.services.sessions.syncAgterm(parseTrees([tree([])]));
    expect((await t.json('GET', '/api/sessions/agterm:TAB-2:left')).status).toBe(404);
    expect(removed).toContain('agterm:TAB-2:left');
  });

  it('a claude SessionStart replaces the agterm-kind session of the same pane', async () => {
    const t = setup();
    await t.services.sessions.syncAgterm(parseTrees([tree([{ id: 'TAB-1', name: 't', cwd: '/work/repo', foreground: ['claude'] }])]));
    expect((await t.json('GET', '/api/sessions/agterm:TAB-1:left')).status).toBe(200);
    await t.req('POST', '/api/hooks/SessionStart', hookBody('SessionStart'), AG);
    expect((await t.json('GET', '/api/sessions/agterm:TAB-1:left')).status).toBe(404);
  });
});
