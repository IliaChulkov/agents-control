import { describe, expect, it } from 'vitest';
import type { Card, ChildAsk, SentMessage } from '../../shared/types.js';
import { setup } from '../test/helpers.js';

type T = ReturnType<typeof setup>;
const PARENT_TAB = { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' };
const CHILD = { 'X-Agterm-Session': 'TAB-C', 'X-Agterm-Pane': 'left', 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'task', 'X-Agc-Task': 'S1' };

function hook(t: T, event: string, id: string, headers: Record<string, string> = PARENT_TAB) {
  return t.req('POST', `/api/hooks/${event}`, { session_id: id, cwd: '/work/repo', transcript_path: `/nonexistent/${id}.jsonl`, hook_event_name: event }, headers);
}

const card = async (t: T, id = 'p1') => (await t.json<Card>('GET', `/api/cards/${id}`)).body;

async function family(t: T) {
  t.agterm.tabs.set('TAB-P', 'parent');
  t.agterm.tabs.set('TAB-C', 'child');
  await hook(t, 'SessionStart', 'p1');
  await hook(t, 'Stop', 'p1');
  await t.json('POST', '/api/cards/p1/seen');
  await hook(t, 'SessionStart', 'c1', CHILD);
  await hook(t, 'UserPromptSubmit', 'c1', CHILD);
}

const sentTo = (t: T, tab: string) => t.agterm.sent.filter((s) => s.target === tab).map((s) => s.text);

describe('child asks the parent first', () => {
  it('the question goes to the parent tab and the parent answers into the child tab', async () => {
    const t = setup();
    await family(t);
    const asked = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'какой  API брать?', options: ['v1', 'v2'], claudeSessionId: 'c1' });
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ state: 'asked', taskExtId: 'S1', options: ['v1', 'v2'], childId: 'c1' });
    const toParent = sentTo(t, 'TAB-P').join('\n');
    expect(toParent).toContain('спрашивает: какой API брать? Варианты: 1) v1 2) v2.');
    expect(toParent).toContain('child reply S1');
    expect(toParent).toContain('child escalate S1');
    await hook(t, 'Stop', 'c1', CHILD);
    expect((await card(t)).activity).not.toBe('attention');

    const replied = await t.json<ChildAsk>('POST', '/api/child-questions/reply', { task: 'S1', answer: 'v2', claudeSessionId: 'p1' });
    expect(replied.body.state).toBe('answered');
    expect(sentTo(t, 'TAB-C').at(-1)).toBe('ответ родителя на твой вопрос "какой API брать?": v2');
    expect((await t.json('POST', '/api/child-questions/reply', { task: 'S1', answer: 'v2', claudeSessionId: 'p1' })).status).toBe(404);
  });

  it('the prompt names the subtask and its tab, and the board stores who sent it', async () => {
    const t = setup();
    await family(t);
    await t.json('POST', '/api/child-questions', { text: 'какой API брать?', claudeSessionId: 'c1' });
    expect(sentTo(t, 'TAB-P').at(-1)).toMatch(/^\[agents-control\] подзадача S1, вкладка "child" спрашивает: какой API брать\?/);
    const parentSent = (await t.json<{ sent: SentMessage[] }>('GET', '/api/cards/p1')).body.sent;
    expect(parentSent[0].origin).toEqual({ kind: 'child', sessionId: 'c1', task: 'S1', title: null, tab: 'child' });

    await t.json('POST', '/api/child-questions/reply', { task: 'S1', answer: 'v2', claudeSessionId: 'p1' });
    const childSent = (await t.json<{ sent: SentMessage[] }>('GET', '/api/cards/c1')).body.sent;
    expect(childSent[0].origin).toMatchObject({ kind: 'parent', sessionId: 'p1', tab: 'parent' });
  });

  it('an escalated question puts the card into attention and the user answers from the board', async () => {
    const t = setup();
    await family(t);
    await t.json('POST', '/api/child-questions', { text: 'удалять старые данные?', options: ['да', 'нет'], claudeSessionId: 'c1' });
    await hook(t, 'Stop', 'c1', CHILD);
    const esc = await t.json<ChildAsk>('POST', '/api/child-questions/escalate', { task: 'S1', note: 'риск для данных', claudeSessionId: 'p1' });
    expect(esc.body).toMatchObject({ state: 'escalated', note: 'риск для данных' });
    const c = await card(t);
    expect(c).toMatchObject({ activity: 'attention', attention: 'question', ask: 'удалять старые данные?' });
    expect(c.childAsk).toMatchObject({ id: esc.body.id, taskExtId: 'S1', options: ['да', 'нет'] });

    expect((await t.json('POST', `/api/child-questions/${esc.body.id}/answer`, {})).status).toBe(400);
    const ans = await t.json<ChildAsk>('POST', `/api/child-questions/${esc.body.id}/answer`, { pick: 1 });
    expect(ans.body.state).toBe('answered');
    expect(sentTo(t, 'TAB-C').at(-1)).toBe('ответ пользователя на твой вопрос "удалять старые данные?": нет');
    expect(await card(t)).toMatchObject({ childAsk: null });
    expect((await card(t)).attention).not.toBe('question');
    expect((await t.json('POST', `/api/child-questions/${esc.body.id}/answer`, { answer: 'да' })).status).toBe(409);
  });

  it('escalates by itself after the timeout, when the parent is unreachable, and cancels when the child ends', async () => {
    const t = setup();
    await family(t);
    const a = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'вопрос 1', claudeSessionId: 'c1' }, CHILD);
    t.services.childAsks.tick(a.body.askedAt + 14 * 60 * 1000);
    expect((await card(t)).childAsk).toBeNull();
    t.services.childAsks.tick(a.body.askedAt + 15 * 60 * 1000);
    expect((await card(t)).childAsk).toMatchObject({ id: a.body.id, note: 'родитель не ответил за 15 минут' });

    const b = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'вопрос 2', claudeSessionId: 'c1' });
    expect((await card(t)).childAsk).toBeNull();
    t.agterm.tabs.delete('TAB-P');
    const c = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'вопрос 3', claudeSessionId: 'c1' });
    expect(c.body).toMatchObject({ state: 'escalated', note: 'родитель недоступен' });
    expect(t.db.prepare('SELECT state FROM child_questions WHERE id = ?').get(b.body.id)).toEqual({ state: 'cancelled' });

    await hook(t, 'SessionEnd', 'c1', CHILD);
    expect((await card(t)).childAsk).toBeNull();
  });

  it('closes the question once the child gets a new prompt: the answer came past the board', async () => {
    const t = setup();
    await family(t);
    const a = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'вопрос 1', claudeSessionId: 'c1' });
    await t.json('POST', '/api/child-questions/escalate', { task: 'S1', claudeSessionId: 'p1' });
    expect((await card(t)).childAsk).toMatchObject({ id: a.body.id });
    await new Promise((r) => setTimeout(r, 5));
    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 'c1', cwd: '/work/repo', transcript_path: '/nonexistent/c1.jsonl', hook_event_name: 'UserPromptSubmit', prompt: 'вариант 1' }, CHILD);
    expect((await card(t)).childAsk).toBeNull();
    t.services.childAsks.tick();
    expect(t.db.prepare('SELECT state FROM child_questions WHERE id = ?').get(a.body.id)).toEqual({ state: 'cancelled' });

    const b = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'вопрос 2', claudeSessionId: 'c1' });
    await new Promise((r) => setTimeout(r, 5));
    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 'c1', cwd: '/work/repo', transcript_path: '/nonexistent/c1.jsonl', hook_event_name: 'UserPromptSubmit', prompt: 'вариант 2' }, CHILD);
    t.services.childAsks.tick(b.body.askedAt + 15 * 60 * 1000);
    expect(t.db.prepare('SELECT state FROM child_questions WHERE id = ?').get(b.body.id)).toEqual({ state: 'cancelled' });
    expect((await card(t)).childAsk).toBeNull();
  });

  it('does not type into a parent that waits in a dialog, and two answers at once deliver only one', async () => {
    const t = setup();
    await family(t);
    await t.req('POST', '/api/hooks/Notification', { session_id: 'p1', cwd: '/work/repo', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'perm' }, PARENT_TAB);
    const before = sentTo(t, 'TAB-P').length;
    const q = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'вопрос', options: ['a'], claudeSessionId: 'c1' });
    expect(q.body).toMatchObject({ state: 'escalated', note: 'родитель сам ждет ответа пользователя' });
    expect(sentTo(t, 'TAB-P')).toHaveLength(before);

    const [a, b] = await Promise.all([
      t.json('POST', `/api/child-questions/${q.body.id}/answer`, { pick: 0 }),
      t.json('POST', `/api/child-questions/${q.body.id}/answer`, { answer: 'b' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(sentTo(t, 'TAB-C').filter((x) => x.startsWith('ответ пользователя'))).toHaveLength(1);
  });

  it('two children of one subtask: the parent has to pick the question by id', async () => {
    const t = setup();
    await family(t);
    t.agterm.tabs.set('TAB-R', 'reviewer');
    const R = { ...CHILD, 'X-Agterm-Session': 'TAB-R', 'X-Agc-Role': 'review' };
    await hook(t, 'SessionStart', 'c2', R);
    const first = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'от исполнителя', claudeSessionId: 'c1' });
    const second = await t.json<ChildAsk>('POST', '/api/child-questions', { text: 'от ревьюера', claudeSessionId: 'c2' });
    expect(sentTo(t, 'TAB-P').at(-1)).toContain(`child reply ${second.body.id}`);
    const amb = await t.json<{ error: string }>('POST', '/api/child-questions/reply', { task: 'S1', answer: 'x', claudeSessionId: 'p1' });
    expect(amb.status).toBe(409);
    expect(amb.body.error).toContain(first.body.id);
    expect((await t.json('POST', '/api/child-questions/reply', { task: first.body.id, answer: 'x', claudeSessionId: 'p1' })).status).toBe(200);
    expect(sentTo(t, 'TAB-C').at(-1)).toContain('от исполнителя');
    expect((await t.json('POST', '/api/child-questions/reply', { task: 'S1', answer: 'y', claudeSessionId: 'p1' })).status).toBe(200);
    expect(sentTo(t, 'TAB-R').at(-1)).toContain('от ревьюера');
  });

  it('only a subtask can ask the parent', async () => {
    const t = setup();
    await family(t);
    expect((await t.json('POST', '/api/child-questions', { text: 'x', claudeSessionId: 'p1' })).status).toBe(409);
    expect((await t.json('POST', '/api/child-questions', { text: '', claudeSessionId: 'c1' })).status).toBe(400);
    expect((await t.json('POST', '/api/child-questions/escalate', { task: 'S9', claudeSessionId: 'p1' })).status).toBe(404);
  });
});
