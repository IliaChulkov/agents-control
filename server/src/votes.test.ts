import { describe, expect, it } from 'vitest';
import type { Session, StreamEvent, Vote, VoteSummary } from '../../shared/types.js';
import { setup, tick } from '../test/helpers.js';
import { slug, validateVoteConfig } from './votes.js';

const config = {
  title: 'Разбор ревью',
  source: '.claude/tasks/review.md',
  items: [
    { id: 'S1', title: 'Первый пункт', tags: ['high', { text: 'S', tone: 'muted' }] },
    { id: 2, title: 'Второй', options: [{ key: 'a', label: 'Вариант A' }, { key: 'b', label: 'Вариант B' }] },
  ],
};

const answer = {
  title: 'Разбор ревью',
  source: '.claude/tasks/review.md',
  exported_at: '2026-11-18T12:00:00.000Z',
  counts: { approve: 1, a: 1 },
  approve: [{ id: 'S1', title: 'Первый пункт' }],
  a: [{ id: '2', title: 'Второй', comment: 'норм' }],
  comment_only: [],
};

describe('vote config validation', () => {
  const bad = (cfg: unknown) => () => validateVoteConfig(cfg);
  it('rejects invalid configs like build.py', () => {
    expect(bad({ items: [{ id: 1, title: 'x' }] })).toThrow('title is required');
    expect(bad({ title: 't', items: [] })).toThrow('items must be a non-empty list');
    expect(bad({ title: 't' })).toThrow('items must be a non-empty list');
    expect(bad({ title: 't', items: [{ title: 'x' }] })).toThrow('items[0]: id and title are required');
    expect(bad({ title: 't', items: [{ id: '', title: 'x' }] })).toThrow('id and title are required');
    expect(bad({ title: 't', items: [{ id: 'a' }] })).toThrow('id and title are required');
    expect(bad({ title: 't', items: [{ id: 1, title: 'x' }, { id: '1', title: 'y' }] })).toThrow("duplicate item id '1'");
    expect(bad({ title: 't', decisions: [{ key: 'counts', label: 'x' }], items: [{ id: 1, title: 'x' }] })).toThrow("decisions: option key 'counts' is reserved");
    expect(bad({ title: 't', decisions: [{ key: 'a', label: 'x' }, { key: 'a', label: 'y' }], items: [{ id: 1, title: 'x' }] })).toThrow("decisions: duplicate option key 'a'");
    expect(bad({ title: 't', items: [{ id: 1, title: 'x', options: [] }] })).toThrow('items[0] (1): options must be a non-empty list');
    expect(bad({ title: 't', items: [{ id: 1, title: 'x', options: [{ key: 'a' }] }] })).toThrow('each option needs key and label');
    expect(bad({ title: 't', items: [{ id: 1, title: 'x', tags: [{ text: 'a', tone: 'pink' }] }] })).toThrow("unknown tone 'pink'");
  });

  it('normalizes config like build.py', () => {
    const cfg = validateVoteConfig({ title: 'Разбор Ревью!', decisions: [], items: [{ id: 7, title: 'x', done: true }] });
    expect(cfg.items[0].id).toBe('7');
    expect(cfg.decisions?.map((d) => d.key)).toEqual(['approve', 'reject', 'discuss', 'later']);
    expect(cfg.storage_key).toBe('разбор-ревью');
    expect(cfg.comment_placeholder).toBe('Комментарий (необязательно)');
    expect(cfg.source).toBe('');
    expect(slug('!!!')).toBe('vote');
  });

  it('keeps markdown bodies on options', () => {
    const cfg = validateVoteConfig({ title: 't', items: [{ id: 1, title: 'x', options: [{ key: 'a', label: 'A', body: '```mermaid\ngraph LR; a-->b\n```' }, { key: 'b', label: 'B', body: '  ' }] }] });
    expect(cfg.items[0].options).toEqual([{ key: 'a', label: 'A', body: '```mermaid\ngraph LR; a-->b\n```' }, { key: 'b', label: 'B' }]);
    expect(bad({ title: 't', items: [{ id: 1, title: 'x', options: [{ key: 'a', label: 'A', body: 5 }] }] })).toThrow('option body must be a string');
  });
});

describe('votes lifecycle', () => {
  it('create -> wait in background -> answer -> wait returns answer, ping only when nobody waits', async () => {
    const t = setup();
    await t.req(
      'POST',
      '/api/hooks/SessionStart',
      { session_id: 's1', cwd: '/work/repo', hook_event_name: 'SessionStart' },
      { 'X-Agterm-Session': 'TAB-1', 'X-Agterm-Pane': 'right' },
    );
    t.agterm.tabs.set('TAB-1', 'tab');

    expect((await t.json('POST', '/api/votes', { config: { title: 'x', items: [] } })).body).toEqual({ error: 'items must be a non-empty list' });
    expect((await t.json('POST', '/api/votes', { config: { title: 'x', items: [] } })).status).toBe(400);

    const created = await t.json<{ id: string; url: string }>('POST', '/api/votes', { config, agtermSessionId: 'TAB-1', agtermPane: 'right', cwd: '/work/repo' });
    expect(created.status).toBe(200);
    const { id, url } = created.body;
    expect(url).toBe(`http://127.0.0.1:7799/votes/${id}`);

    const vote = (await t.json<Vote>('GET', `/api/votes/${id}`)).body;
    expect(vote).toMatchObject({ id, title: 'Разбор ревью', status: 'open', sessionId: 's1', projectName: 'repo', items: 2, answer: null, answeredAt: null });
    expect(vote.config.items[1].id).toBe('2');
    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.openVotes).toBe(1);

    const open = (await t.json<VoteSummary[]>('GET', `/api/votes?status=open&projectId=${vote.projectId}`)).body;
    expect(open.map((v) => v.id)).toEqual([id]);

    let waited: Response | null = null;
    const waiting = t.req('GET', `/api/votes/${id}/wait?timeout=5`).then((r) => (waited = r));
    await tick(20);
    expect(waited).toBeNull();

    const answered = await t.json<Vote>('POST', `/api/votes/${id}/answer`, { answer });
    expect(answered.status).toBe(200);
    expect(answered.body.status).toBe('answered');

    const res = (await waiting) as Response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as Vote;
    expect(body.answer).toEqual(answer);
    expect(body.status).toBe('answered');

    expect(t.agterm.sent).toEqual([]);

    expect((await t.json<Vote>('POST', `/api/votes/${id}/answer`, { answer })).status).toBe(200);
    expect(t.agterm.sent).toEqual([{ target: 'TAB-1', pane: 'right', text: `ответ на голосование "Разбор ревью" готов: ~/.agents-control/bin/agc vote get ${id}` }]);

    const again = await t.req('GET', `/api/votes/${id}/wait?timeout=1`);
    expect(again.status).toBe(200);

    expect((await t.json<Session>('GET', '/api/sessions/s1')).body.openVotes).toBe(0);
    expect((await t.json<VoteSummary[]>('GET', '/api/votes?status=open')).body).toEqual([]);

    const closed = await t.json<Vote>('POST', `/api/votes/${id}/close`);
    expect(closed.body.status).toBe('closed');
  });

  it('wait times out with 204, unknown vote is 404, no ping without agterm', async () => {
    const t = setup();
    const { body } = await t.json<{ id: string }>('POST', '/api/votes', { config, cwd: '/work/repo' });
    const started = Date.now();
    const res = await t.req('GET', `/api/votes/${body.id}/wait?timeout=0.2`);
    expect(res.status).toBe(204);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect((await t.json('GET', '/api/votes/nope')).status).toBe(404);
    expect((await t.json('GET', '/api/votes/nope/wait?timeout=1')).status).toBe(404);
    expect((await t.json('POST', `/api/votes/${body.id}/answer`, { answer: 'x' })).status).toBe(400);
    expect((await t.json('POST', `/api/votes/${body.id}/answer`, { answer })).status).toBe(200);
    expect(t.agterm.sent).toEqual([]);
    expect(t.services.bus.listenerCount()).toBe(0);
  });
});

describe('vote update and delete', () => {
  it('replaces items of an open vote in place and refuses after the answer', async () => {
    const t = setup();
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    const { body } = await t.json<{ id: string }>('POST', '/api/votes', { config });
    const next = { ...config, title: 'Разбор ревью v2', items: [...config.items, { id: 'S3', title: 'Третий' }] };
    const updated = await t.json<Vote>('PUT', `/api/votes/${body.id}`, { config: next });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ id: body.id, title: 'Разбор ревью v2', items: 3, status: 'open' });
    expect(updated.body.config.items.map((i) => i.id)).toEqual(['S1', '2', 'S3']);
    expect(events.at(-1)).toMatchObject({ type: 'vote.updated', vote: { id: body.id, items: 3 } });

    expect((await t.json('PUT', `/api/votes/${body.id}`, { config: { title: 'x', items: [] } })).status).toBe(400);
    expect((await t.json('PUT', '/api/votes/nope', { config: next })).status).toBe(404);
    await t.json('POST', `/api/votes/${body.id}/answer`, { answer });
    const late = await t.json<{ error: string }>('PUT', `/api/votes/${body.id}`, { config: next });
    expect(late.status).toBe(409);
    expect(late.body.error).toContain('answered');
  });

  it('deletes a vote and ends a waiter', async () => {
    const t = setup();
    const { body } = await t.json<{ id: string }>('POST', '/api/votes', { config });
    const waiting = t.json('GET', `/api/votes/${body.id}/wait?timeout=30`);
    await tick(20);
    expect((await t.req('DELETE', `/api/votes/${body.id}`)).status).toBe(204);
    expect((await waiting).status).toBe(204);
    expect((await t.json('GET', `/api/votes/${body.id}`)).status).toBe(404);
    expect((await t.json<VoteSummary[]>('GET', '/api/votes')).body).toEqual([]);
    expect((await t.req('DELETE', `/api/votes/${body.id}`)).status).toBe(404);
  });
});
