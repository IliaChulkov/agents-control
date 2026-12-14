import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BacklogItem, StreamEvent } from '../../shared/types.js';
import { setup } from '../test/helpers.js';

describe('backlog', () => {
  it('puts a task aside from an agent session, edits, launches and deletes it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-backlog-'));
    const repo = join(home, 'git', 'web');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const t = setup({ home });
    const events: StreamEvent[] = [];
    t.services.bus.on((e) => events.push(e));
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: join(repo, 'src'), hook_event_name: 'SessionStart' });

    const created = await t.json<BacklogItem>('POST', '/api/backlog', { title: '  ABC-7   поправить   фильтр ', prompt: 'фильтр теряет страницу', claudeSessionId: 's1', callerCwd: join(repo, 'src') });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ title: 'ABC-7 поправить фильтр', prompt: 'фильтр теряет страницу', cwd: '~/git/web/src', sourceId: 's1', state: 'open', cardId: null });
    expect(events.some((e) => e.type === 'backlog.updated' && e.items.length === 1)).toBe(true);

    const byHand = await t.json<BacklogItem>('POST', '/api/backlog', { title: 'идея', cwd: '~/git/web' });
    expect(byHand.body).toMatchObject({ cwd: '~/git/web', sourceId: null, prompt: '' });

    expect((await t.json('POST', '/api/backlog', { title: '' , cwd: '~/git/web' })).status).toBe(400);
    expect((await t.json('POST', '/api/backlog', { title: 'x', cwd: '~/nope' })).status).toBe(400);
    expect((await t.json('POST', '/api/backlog', { title: 'x' })).status).toBe(400);

    const edited = await t.json<BacklogItem>('PATCH', `/api/backlog/${byHand.body.id}`, { title: 'идея получше', cwd: '~/git/web/src' });
    expect(edited.body).toMatchObject({ title: 'идея получше', cwd: '~/git/web/src' });

    expect((await t.json('PATCH', `/api/backlog/${created.body.id}`, { cardId: 'nope' })).status).toBe(400);
    const launched = await t.json<BacklogItem>('PATCH', `/api/backlog/${created.body.id}`, { cardId: 's1' });
    expect(launched.body).toMatchObject({ state: 'launched', cardId: 's1' });
    const list = await t.json<BacklogItem[]>('GET', '/api/backlog');
    expect(list.body.map((i) => [i.id, i.state])).toEqual([
      [byHand.body.id, 'open'],
      [created.body.id, 'launched'],
    ]);

    expect((await t.req('DELETE', `/api/backlog/${byHand.body.id}`)).status).toBe(204);
    expect((await t.req('DELETE', `/api/backlog/${byHand.body.id}`)).status).toBe(404);
    expect((await t.json<BacklogItem[]>('GET', '/api/backlog')).body).toHaveLength(1);
  });

  it('drops launched items after a week', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-backlog-'));
    const t = setup({ home });
    const b = t.services.backlog;
    const item = await b.create({ title: 'старое', cwd: home }, 1_000);
    await b.update(item.id, { launched: true }, 2_000);
    expect(b.list(2_000 + 6 * 24 * 3600 * 1000)).toHaveLength(1);
    expect(b.list(2_000 + 8 * 24 * 3600 * 1000)).toHaveLength(0);
    expect(b.prune(2_000 + 6 * 24 * 3600 * 1000)).toBe(0);
    expect(b.prune(2_000 + 8 * 24 * 3600 * 1000)).toBe(1);
  });
});
