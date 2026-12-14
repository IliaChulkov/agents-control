import { describe, expect, it } from 'vitest';
import { KB_PENDING_MS, kbCloseNeedsConfirm, kbState, kbTurnDone } from '../../shared/kb.js';
import type { AgtermSnapshot } from './agterm.js';
import type { CardDetail } from '../../shared/types.js';
import { setup } from '../test/helpers.js';

const H = { 'X-Agterm-Session': 'TAB-K', 'X-Agterm-Pane': 'left' };

/** The feature is on only with `kb.prompt` in config.json. */
const KB_PROMPT = 'Обнови КБ, если в этом есть необходимость.';
const KB = { homeBoard: { start: true, title: null, columns: [], kbColumns: ['Core'], kbPrompt: KB_PROMPT } };

const hook = (t: ReturnType<typeof setup>, event: string, extra: Record<string, unknown> = {}) =>
  t.req('POST', `/api/hooks/${event}`, { session_id: 'k1', cwd: '/work/repo', hook_event_name: event, ...extra }, H);

const card = async (t: ReturnType<typeof setup>) => (await t.json<CardDetail>('GET', '/api/cards/k1')).body;

describe('kb marker', () => {
  it('moves from pending to done to stale with the turns of the session', async () => {
    const t = setup(KB);
    t.agterm.tabs.set('TAB-K', 'cc k1');
    await hook(t, 'SessionStart', { transcript_path: '/nonexistent/k1.jsonl' });
    await hook(t, 'UserPromptSubmit', { prompt: 'сделай фичу' });
    await hook(t, 'Stop', { last_assistant_message: 'готово' });
    let c = await card(t);
    expect(c).toMatchObject({ kbRequestedAt: null, kbUpdatedAt: null });
    expect(kbState(c, Date.now())).toBe('none');

    await t.json('POST', '/api/cards/k1/kb', {});
    c = await card(t);
    expect(c.kbRequestedAt).not.toBeNull();
    expect(kbState(c, Date.now())).toBe('pending');

    await new Promise((r) => setTimeout(r, 2));
    await hook(t, 'UserPromptSubmit', { prompt: 'Обнови КБ, если в этом есть необходимость.' });
    expect(kbState(await card(t), Date.now())).toBe('pending');
    await hook(t, 'Stop', { last_assistant_message: 'КБ обновлен' });
    c = await card(t);
    expect(c.kbUpdatedAt).toBeGreaterThanOrEqual(c.kbRequestedAt as number);
    expect(kbState(c, Date.now())).toBe('done');

    const updated = c.kbUpdatedAt;
    await new Promise((r) => setTimeout(r, 2));
    await hook(t, 'UserPromptSubmit', { prompt: 'еще правка' });
    c = await card(t);
    expect(kbState(c, Date.now())).toBe('stale');
    await hook(t, 'Stop', { last_assistant_message: 'сделал' });
    c = await card(t);
    expect(c.kbUpdatedAt).toBe(updated);
    expect(kbState(c, Date.now())).toBe('stale');
  });

  it('does not count a turn that started before the request', async () => {
    const t = setup(KB);
    t.agterm.tabs.set('TAB-K', 'cc k1');
    await hook(t, 'SessionStart', { transcript_path: '/nonexistent/k1.jsonl' });
    await hook(t, 'UserPromptSubmit', { prompt: 'долгая задача' });
    await new Promise((r) => setTimeout(r, 2));
    await t.json('POST', '/api/cards/k1/kb', {});
    await hook(t, 'Stop', { last_assistant_message: 'долгая задача готова' });
    let c = await card(t);
    expect(c.kbUpdatedAt).toBeNull();
    expect(kbState(c, Date.now())).toBe('pending');
    await hook(t, 'UserPromptSubmit', { prompt: 'Обнови КБ, если в этом есть необходимость.' });
    await hook(t, 'Stop', { last_assistant_message: 'КБ обновлен' });
    c = await card(t);
    expect(kbState(c, Date.now())).toBe('done');
  });

  it('does not store the request when the text was not delivered', async () => {
    const t = setup(KB);
    t.agterm.tabs.set('TAB-K', 'cc k1');
    await hook(t, 'SessionStart', { transcript_path: '/nonexistent/k1.jsonl' });
    t.agterm.failWith = 'pane is gone';
    const res = await t.json<{ delivered: boolean }>('POST', '/api/cards/k1/kb', {});
    expect(res.body.delivered).toBe(false);
    expect((await card(t)).kbRequestedAt).toBeNull();
  });
});

describe('kb marker edge cases', () => {
  it('closes the kb turn even when its hooks arrive while the text is still being typed', async () => {
    const t = setup(KB);
    t.agterm.tabs.set('TAB-K', 'cc k1');
    await hook(t, 'SessionStart', { transcript_path: '/nonexistent/k1.jsonl' });
    const send = t.agterm.send.bind(t.agterm);
    t.agterm.send = async (target, pane, text) => {
      await send(target, pane, text);
      await hook(t, 'UserPromptSubmit', { prompt: text });
      await hook(t, 'Stop', { last_assistant_message: 'КБ обновлен' });
    };
    await t.json('POST', '/api/cards/k1/kb', {});
    const c = await card(t);
    expect(c.kbUpdatedAt).not.toBeNull();
    expect(kbState(c, Date.now())).toBe('done');
  });

  it('drops the request when the kb turn was interrupted and the user sent a new prompt', async () => {
    const t = setup(KB);
    t.agterm.tabs.set('TAB-K', 'cc k1');
    await hook(t, 'SessionStart', { transcript_path: '/nonexistent/k1.jsonl' });
    await t.json('POST', '/api/cards/k1/kb', {});
    await hook(t, 'UserPromptSubmit', { prompt: 'Обнови КБ, если в этом есть необходимость.' });
    await new Promise((r) => setTimeout(r, 2));
    await hook(t, 'UserPromptSubmit', { prompt: 'другое' });
    await hook(t, 'Stop', { last_assistant_message: 'сделал другое' });
    const c = await card(t);
    expect(c).toMatchObject({ kbRequestedAt: null, kbUpdatedAt: null });
    expect(kbState(c, Date.now())).toBe('none');
  });

  it('closes the kb turn of an agent without hooks when its agterm pane completes', async () => {
    const t = setup(KB);
    t.agterm.tabs.set('TAB-C', 'codex');
    const snap = (status: string): AgtermSnapshot =>
      ({ tabs: new Map([['TAB-C', { name: 'codex' }]]), panes: [{ sessionId: 'TAB-C', pane: 'left', status, agent: 'codex', cwd: '/work/repo', tabName: 'codex' }] }) as unknown as AgtermSnapshot;
    const sessions = t.services.sessions;
    await sessions.syncAgterm(snap('idle'), 1000);
    const id = 'agterm:TAB-C:left';
    expect((await t.json('POST', `/api/cards/${encodeURIComponent(id)}/kb`, {})).status).toBe(200);
    const requested = (t.db.prepare('SELECT kb_requested_at FROM sessions WHERE id = ?').get(id) as { kb_requested_at: number }).kb_requested_at;
    await sessions.syncAgterm(snap('active'), requested + 10);
    await sessions.syncAgterm(snap('completed'), requested + 20);
    const row = t.db.prepare('SELECT kb_updated_at FROM sessions WHERE id = ?').get(id) as { kb_updated_at: number | null };
    expect(row.kb_updated_at).toBe(requested + 20);
  });
});

describe('kb feature switch', () => {
  it('is off without kb.prompt: the route answers 409, the card has no marker, no column asks before the tab closes', async () => {
    const t = setup({ homeBoard: { start: true, title: null, columns: [], kbColumns: ['Core'] } });
    t.agterm.tabs.set('TAB-K', 'cc k1');
    await hook(t, 'SessionStart', { transcript_path: '/nonexistent/k1.jsonl' });
    t.db.prepare('UPDATE sessions SET kb_requested_at = 5, kb_updated_at = 7 WHERE id = ?').run('k1');
    const res = await t.json<{ error: string }>('POST', '/api/cards/k1/kb', { prompt: 'обнови' });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('kb.prompt');
    expect(t.agterm.sent).toEqual([]);
    expect(await card(t)).toMatchObject({ kbRequestedAt: null, kbUpdatedAt: null });
    expect((await t.json('GET', '/api/home')).body).toMatchObject({ kbPrompt: null, kbColumns: [] });
  });

  it('is on with kb.prompt: the prompt comes from the setting, the form may replace it', async () => {
    const t = setup(KB);
    t.agterm.tabs.set('TAB-K', 'cc k1');
    await hook(t, 'SessionStart', { transcript_path: '/nonexistent/k1.jsonl' });
    expect((await t.json('GET', '/api/home')).body).toMatchObject({ kbPrompt: KB_PROMPT, kbColumns: ['Core'] });
    expect((await t.json('POST', '/api/cards/k1/kb', {})).status).toBe(200);
    expect(t.agterm.sent.at(-1)?.text).toBe(KB_PROMPT);
    await t.json('POST', '/api/cards/k1/kb', { prompt: 'Обнови раздел про логин' });
    expect(t.agterm.sent.at(-1)?.text).toBe('Обнови раздел про логин');
    expect((await card(t)).kbRequestedAt).not.toBeNull();
  });
});

describe('kbState', () => {
  const base = { kbRequestedAt: null, kbUpdatedAt: null, promptAt: null, activity: 'idle' };
  it('derives the marker from the timestamps', () => {
    expect(kbState(base, 40)).toBe('none');
    expect(kbState({ ...base, kbRequestedAt: 10, promptAt: 10 }, 40)).toBe('pending');
    expect(kbState({ ...base, kbRequestedAt: 10, promptAt: 10, activity: 'ended' }, 40)).toBe('none');
    expect(kbState({ ...base, kbRequestedAt: 10, kbUpdatedAt: 20, promptAt: 11 }, 40)).toBe('done');
    expect(kbState({ ...base, kbRequestedAt: 10, kbUpdatedAt: 20, promptAt: 21 }, 40)).toBe('stale');
    expect(kbState({ ...base, kbRequestedAt: 30, kbUpdatedAt: 20, promptAt: 30 }, 40)).toBe('pending');
    expect(kbState({ ...base, kbRequestedAt: 30, kbUpdatedAt: 20, promptAt: 30, activity: 'ended' }, 40)).toBe('stale');
    expect(kbState({ ...base, kbRequestedAt: 30, promptAt: 30 }, 30 + KB_PENDING_MS)).toBe('none');
    expect(kbState({ ...base, kbRequestedAt: 30, kbUpdatedAt: 20, promptAt: 30 }, 30 + KB_PENDING_MS)).toBe('stale');
  });

  it('marks a stop as the kb turn only once per request', () => {
    expect(kbTurnDone({ kb_requested_at: null, kb_updated_at: null }, 5)).toBe(false);
    expect(kbTurnDone({ kb_requested_at: 10, kb_updated_at: null }, 5)).toBe(false);
    expect(kbTurnDone({ kb_requested_at: 10, kb_updated_at: null }, null)).toBe(false);
    expect(kbTurnDone({ kb_requested_at: 10, kb_updated_at: null }, 10)).toBe(true);
    expect(kbTurnDone({ kb_requested_at: 10, kb_updated_at: 12 }, 15)).toBe(false);
    expect(kbTurnDone({ kb_requested_at: 20, kb_updated_at: 12 }, 21)).toBe(true);
  });
});

describe('kbCloseNeedsConfirm', () => {
  const col = (id: number, name: string, match: string[] = [], fallback = false) => ({ id, name, match, fallback });
  const card = (id: string, kbRequestedAt: number | null = null, cwd = '/w/other') => ({ id, kbRequestedAt, projectPath: null, cwd });
  const home = {
    columns: [col(1, 'YouTrack'), col(2, 'Core'), col(3, 'Research')],
    cards: { a: 2, b: 3, c: 1 } as Record<string, number>,
    kbColumns: ['Core', 'Research'],
  };

  it('asks only for sessions of the home.kbColumns columns without a KB request', () => {
    expect(kbCloseNeedsConfirm(card('a'), home)).toBe(true);
    expect(kbCloseNeedsConfirm(card('b'), home)).toBe(true);
    expect(kbCloseNeedsConfirm(card('a', 10), home)).toBe(false);
    expect(kbCloseNeedsConfirm(card('c'), home)).toBe(false);
    expect(kbCloseNeedsConfirm(card('d'), home)).toBe(false);
    expect(kbCloseNeedsConfirm(card('a'), null)).toBe(false);
    expect(kbCloseNeedsConfirm(card('a'), { ...home, kbColumns: undefined })).toBe(false);
    expect(kbCloseNeedsConfirm(card('a'), { ...home, columns: [col(2, ' research ')] })).toBe(true);
  });

  it('takes the column a card falls into by its folder when nobody put it into one by hand', () => {
    const byFolder = { columns: [col(1, 'YouTrack', ['/w/yt']), col(2, 'Core', ['/w/core', '/w/all/*']), col(3, 'Прочее', [], true)], cards: { a: 1 } as Record<string, number>, kbColumns: ['core'] };
    expect(kbCloseNeedsConfirm(card('x', null, '/w/core'), byFolder)).toBe(true);
    expect(kbCloseNeedsConfirm(card('x', null, '/w/all/repo'), byFolder)).toBe(true);
    expect(kbCloseNeedsConfirm({ id: 'x', kbRequestedAt: null, projectPath: '/w/core', cwd: '/w/core/.claude/worktrees/t' }, byFolder)).toBe(true);
    expect(kbCloseNeedsConfirm(card('x', 5, '/w/core'), byFolder)).toBe(false);
    expect(kbCloseNeedsConfirm(card('x', null, '/w/yt'), byFolder)).toBe(false);
    expect(kbCloseNeedsConfirm(card('x', null, '/w/unknown'), byFolder)).toBe(false);
    // The explicit column wins over the folder.
    expect(kbCloseNeedsConfirm(card('a', null, '/w/core'), byFolder)).toBe(false);
    // The first column in board order wins when several share a folder.
    const shared = { columns: [col(1, 'YouTrack', ['/w/core']), col(2, 'Core', ['/w/core'])], cards: {}, kbColumns: ['Core'] };
    expect(kbCloseNeedsConfirm(card('x', null, '/w/core'), shared)).toBe(false);
  });
});
