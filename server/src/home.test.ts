import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HomeBoard, StreamEvent } from '../../shared/types.js';
import { setup, tick } from '../test/helpers.js';
import { openDb } from './db.js';
import { Bus } from './bus.js';
import { homeTitle, Home, PENDING_TTL_MS, type HomeConfig } from './home.js';
import { homeConfig, ticketsConfig } from './config.js';
import { splitTicket, ticketUrl } from '../../shared/tickets.js';
import { parseTrees } from './agterm.js';

const SEED = [
  { name: 'Alpha', cwd: '~/git/alpha' },
  { name: 'Beta', cwd: '~/git/beta' },
  { name: 'Gamma', cwd: null },
];
const CONFIG: HomeConfig = { start: false, title: null, columns: SEED };

type T = ReturnType<typeof setup>;

function board(opts: Parameters<typeof setup>[0] = {}) {
  return setup({ homeBoard: CONFIG, ...opts });
}

function hook(t: T, id: string, tab: string) {
  return t.req('POST', '/api/hooks/SessionStart', { session_id: id, cwd: '/work/repo', hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': tab, 'X-Agterm-Pane': 'left' });
}

function tabs(t: T, list: { id: string; agent: string }[]) {
  return t.services.sessions.syncAgterm(parseTrees([{ ok: true, result: { tree: { workspaces: [{ name: 'ws', sessions: list.map((x) => ({ id: x.id, name: x.id, cwd: '/work/repo', foreground: [x.agent] })) }] } } }]));
}

function events(t: T): StreamEvent[] {
  const list: StreamEvent[] = [];
  t.services.bus.on((e) => list.push(e));
  return list;
}

describe('home board', () => {
  it('seeds the columns from config.json once', () => {
    const t = board();
    const { title, start, columns, allHidden, cards } = t.services.home.state();
    expect(title).toBe(homeTitle());
    expect(start).toBe(false);
    expect(columns.map((c) => [c.name, c.cwd, c.hidden, c.position])).toEqual(SEED.map((c, i) => [c.name, c.cwd, false, i]));
    expect(allHidden).toBe(false);
    expect(cards).toEqual({});
    for (const c of columns) t.services.home.remove(String(c.id));
    new Home(t.db, t.services.bus, undefined, CONFIG);
    expect(t.services.home.state().columns).toEqual([]);

    const db = openDb(':memory:');
    db.prepare(`INSERT INTO home_columns (name, position, created_at) VALUES ('Своя', 0, 1)`).run();
    expect(new Home(db, new Bus(), undefined, CONFIG).state().columns.map((c) => c.name)).toEqual(['Своя']);
  });

  it('has no columns without config and seeds them when the config gets columns later', () => {
    const db = openDb(':memory:');
    expect(new Home(db, new Bus()).state()).toEqual({ title: homeTitle(), start: false, columns: [], allHidden: false, artifactsEnabled: true, cards: {}, checks: { review: '/ag-review', test: '/ag-test' }, tickets: {}, kbColumns: [], kbPrompt: null, youtrack: false });
    const later = new Home(db, new Bus(), '/Users/me', { start: true, title: 'Моя доска', columns: [{ name: 'Core', cwd: '/Users/me/core' }, { name: ' ', cwd: null }] });
    expect(later.state()).toMatchObject({ title: 'Моя доска', start: true, columns: [{ name: 'Core', cwd: '~/core', hidden: false }] });
  });

  it('reads the home block of config.json', () => {
    expect(homeConfig({})).toEqual({ start: false, title: null, columns: [], tickets: {} });
    expect(homeConfig({ home: { start: false } })).toEqual({ start: false, title: null, columns: [], tickets: {} });
    expect(homeConfig({ home: { kbColumns: [' Research ', 7, ''] } })).toEqual({ start: false, title: null, columns: [], tickets: {}, kbColumns: ['Research'] });
    expect(homeConfig({ kb: { prompt: ' Обнови базу знаний ' } })).toEqual({ start: false, title: null, columns: [], tickets: {}, kbPrompt: 'Обнови базу знаний' });
    expect(homeConfig({ kb: { prompt: '  ' } }).kbPrompt).toBeUndefined();
    expect(homeConfig({ kb: 'x' }).kbPrompt).toBeUndefined();
    expect(homeConfig({ home: { start: true, title: ' Мои проекты ', columns: ['Core', { name: 'Agents', cwd: '~/agents' }, { cwd: '~/x' }, 7] } })).toEqual({
      start: true,
      title: 'Мои проекты',
      columns: [
        { name: 'Core', cwd: null },
        { name: 'Agents', cwd: '~/agents' },
      ],
      tickets: {},
    });
    expect(homeConfig({ home: { start: 'yes', columns: 'Core' } })).toEqual({ start: false, title: null, columns: [], tickets: {} });
  });

  it('reads ticket link templates', () => {
    expect(
      ticketsConfig({
        tickets: { ABC: 'https://jira.example.com/browse/{id}', '#': 'https://github.com/o/r/issues/{n}', abc: 'https://x/{id}', XY: 'javascript:alert({id})', NO: 'https://x/plain', Z: 7 },
      }),
    ).toEqual({ ABC: 'https://jira.example.com/browse/{id}', '#': 'https://github.com/o/r/issues/{n}' });
    expect(ticketsConfig({ tickets: ['x'] })).toEqual({});
    const t = splitTicket('ABC-12 фильтры Feature')!;
    expect(t).toEqual({ id: 'ABC-12', prefix: 'ABC', n: '12', rest: 'фильтры Feature' });
    expect(ticketUrl(t, { ABC: 'https://jira.example.com/browse/{id}' })).toBe('https://jira.example.com/browse/ABC-12');
    expect(ticketUrl(splitTicket('#45: fix')!, { '#': 'https://github.com/o/r/issues/{n}' })).toBe('https://github.com/o/r/issues/45');
    expect(splitTicket('#45: fix')!.rest).toBe('fix');
    expect(ticketUrl(t, {})).toBeNull();
    expect(splitTicket('фильтры ABC-12')).toBeNull();
    expect(splitTicket('ABC-12x')).toBeNull();
  });

  it('moves a column to another position', async () => {
    const t = board();
    const [a, b, c] = t.services.home.state().columns;
    const names = (h: HomeBoard) => h.columns.map((x) => [x.name, x.position]);
    expect(names((await t.json<HomeBoard>('PATCH', `/api/home/columns/${c.id}`, { position: 0 })).body)).toEqual([
      ['Gamma', 0],
      ['Alpha', 1],
      ['Beta', 2],
    ]);
    expect(names((await t.json<HomeBoard>('PATCH', `/api/home/columns/${c.id}`, { position: 99 })).body)).toEqual([
      ['Alpha', 0],
      ['Beta', 1],
      ['Gamma', 2],
    ]);
    expect(names((await t.json<HomeBoard>('PATCH', `/api/home/columns/${a.id}`, { position: 1, name: 'A' })).body)).toEqual([
      ['Beta', 0],
      ['A', 1],
      ['Gamma', 2],
    ]);
    expect((await t.json('PATCH', `/api/home/columns/${b.id}`, { position: -1 })).status).toBe(400);
    expect((await t.json('PATCH', `/api/home/columns/${b.id}`, { position: 1.5 })).status).toBe(400);
    expect((await t.json('PATCH', `/api/home/columns/${b.id}`, { position: '1' })).status).toBe(400);
    const created = await t.json<HomeBoard>('POST', '/api/home/columns', { name: 'Delta' });
    expect(created.body.columns.at(-1)).toMatchObject({ name: 'Delta', position: 3 });
  });

  it('creates, renames, hides and deletes columns over REST with SSE events', async () => {
    const t = board({ home: '/Users/me' });
    const seen = events(t);
    const created = await t.json<HomeBoard>('POST', '/api/home/columns', { name: '  Новая   колонка ', cwd: '/Users/me/git/x/' });
    expect(created.status).toBe(200);
    const col = created.body.columns.at(-1)!;
    expect(col).toMatchObject({ name: 'Новая колонка', cwd: '~/git/x', hidden: false, position: 3 });
    expect(seen.at(-1)).toEqual({ type: 'home.updated', home: created.body });

    const renamed = await t.json<HomeBoard>('PATCH', `/api/home/columns/${col.id}`, { name: 'Другая', hidden: true });
    expect(renamed.body.columns.at(-1)).toMatchObject({ name: 'Другая', cwd: '~/git/x', hidden: true });
    expect((await t.json<HomeBoard>('PATCH', `/api/home/columns/${col.id}`, { cwd: null })).body.columns.at(-1)!.cwd).toBeNull();
    expect((await t.json<HomeBoard>('PATCH', '/api/home/columns/all', { hidden: true })).body.allHidden).toBe(true);
    expect((await t.json<HomeBoard>('GET', '/api/home')).body.allHidden).toBe(true);

    expect((await t.json('POST', '/api/home/columns', { name: '  ' })).status).toBe(400);
    expect((await t.json('POST', '/api/home/columns', { name: 'x', cwd: 'relative/dir' })).status).toBe(400);
    expect((await t.json('PATCH', `/api/home/columns/${col.id}`, { hidden: 'yes' })).status).toBe(400);
    expect((await t.json('PATCH', '/api/home/columns/all', {})).status).toBe(400);
    expect((await t.json('PATCH', '/api/home/columns/999', { name: 'x' })).status).toBe(404);
    expect((await t.json('DELETE', '/api/home/columns/999')).status).toBe(404);

    const removed = await t.json<HomeBoard>('DELETE', `/api/home/columns/${col.id}`);
    expect(removed.body.columns.map((c) => c.name)).toEqual(SEED.map((c) => c.name));
  });

  it('binds a card to at most one column and unbinds on delete', async () => {
    const t = board();
    await hook(t, 's1', 'TAB-1');
    const [a, b] = t.services.home.state().columns;
    expect((await t.json<HomeBoard>('POST', '/api/cards/s1/column', { columnId: a.id })).body.cards).toEqual({ s1: a.id });
    expect((await t.json<HomeBoard>('POST', '/api/cards/s1/column', { columnId: b.id })).body.cards).toEqual({ s1: b.id });
    expect((await t.json<HomeBoard>('POST', '/api/cards/s1/column', { columnId: null })).body.cards).toEqual({});
    expect((await t.json('POST', '/api/cards/s1/column', {})).status).toBe(400);
    expect((await t.json('POST', '/api/cards/s1/column', { columnId: 999 })).status).toBe(404);
    expect((await t.json('POST', '/api/cards/nope/column', { columnId: a.id })).status).toBe(404);

    await t.json('POST', '/api/cards/s1/column', { columnId: a.id });
    expect((await t.json<HomeBoard>('DELETE', `/api/home/columns/${a.id}`)).body.cards).toEqual({});
  });

  it('binds a card launched from a column once its claude session shows up', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-home-'));
    mkdirSync(join(home, 'repo'));
    const t = board({ home });
    const col = t.services.home.state().columns[2];
    const launch = { cwd: '~/repo', agent: 'claude', model: 'claude-opus-5-6', effort: 'high' };
    expect((await t.json('POST', '/api/launch', { ...launch, columnId: 999 })).status).toBe(404);
    expect(t.agterm.created).toHaveLength(0);

    const r = await t.json<{ agtermSessionId: string }>('POST', '/api/launch', { ...launch, columnId: col.id });
    expect(r.status).toBe(200);
    const tab = r.body.agtermSessionId;
    expect(t.services.home.claim({ id: `agterm:${tab}:left`, agtermSessionId: tab })).toBe(false);
    expect(t.services.home.state().cards).toEqual({});

    const seen = events(t);
    await hook(t, 'c1', tab);
    t.services.sessions.update('c1', { title: 'задача' });
    await tick(30);
    expect(t.services.home.state().cards).toEqual({ c1: col.id });
    expect(seen.some((e) => e.type === 'home.updated' && e.home.cards.c1 === col.id)).toBe(true);

    await hook(t, 'c2', tab);
    await tick(30);
    expect(t.services.home.state().cards).toEqual({ c1: col.id });
  });

  it('binds codex launches to the agterm card and claims a card that already exists', async () => {
    const t = board();
    const col = t.services.home.state().columns[0];
    t.services.home.expect(col.id, 'TAB-C', 'codex');
    await tabs(t, [{ id: 'TAB-C', agent: 'codex' }]);
    expect(t.services.home.claim({ id: 'agterm:TAB-C:left', agtermSessionId: 'TAB-C' })).toBe(true);
    expect(t.services.home.state().cards).toEqual({ 'agterm:TAB-C:left': col.id });

    await hook(t, 'early', 'TAB-E');
    t.services.home.expect(col.id, 'TAB-E', 'claude');
    expect(t.services.home.state().cards.early).toBe(col.id);
  });

  it('moves the column of a pre-hook agterm card to the claude card that replaces it', async () => {
    const t = board();
    const col = t.services.home.state().columns[1];
    await tabs(t, [{ id: 'TAB-P', agent: 'claude' }]);
    expect((await t.json<HomeBoard>('POST', `/api/cards/${encodeURIComponent('agterm:TAB-P:left')}/column`, { columnId: col.id })).body.cards).toEqual({ 'agterm:TAB-P:left': col.id });
    await hook(t, 'real', 'TAB-P');
    await tick(30);
    expect(t.services.home.state().cards).toEqual({ real: col.id });
  });

  it('keeps one fallback column and gives columns an absolute path', async () => {
    const t = board();
    const [a, b, c] = t.services.home.state().columns;
    expect(a.match).toEqual([expect.stringMatching(/^\/.*\/git\/alpha$/)]);
    expect(c.match).toEqual([]);
    const withPaths = await t.json<HomeBoard>('PATCH', `/api/home/columns/${a.id}`, { paths: ['~', '~/git/alpha', ' ', '~/projects//*'] });
    expect(withPaths.body.columns[0].paths).toEqual(['~', '~/git/alpha', '~/projects/*']);
    expect(withPaths.body.columns[0].match).toHaveLength(3);
    expect(withPaths.body.columns[0].match.at(-1)).toMatch(/^\/.*\/projects\/\*$/);
    expect((await t.json('PATCH', `/api/home/columns/${a.id}`, { paths: 'x' })).status).toBe(400);
    expect((await t.json('PATCH', `/api/home/columns/${a.id}`, { paths: ['rel/dir'] })).status).toBe(400);
    expect((await t.json<HomeBoard>('PATCH', `/api/home/columns/${a.id}`, { fallback: true })).body.columns.map((x) => x.fallback)).toEqual([true, false, false]);
    expect((await t.json<HomeBoard>('PATCH', `/api/home/columns/${b.id}`, { fallback: true })).body.columns.map((x) => x.fallback)).toEqual([false, true, false]);
    expect((await t.json<HomeBoard>('PATCH', `/api/home/columns/${b.id}`, { name: 'B' })).body.columns[1]).toMatchObject({ name: 'B', fallback: true });
    expect((await t.json('PATCH', `/api/home/columns/${b.id}`, { fallback: 'yes' })).status).toBe(400);
    const created = await t.json<HomeBoard>('POST', '/api/home/columns', { name: 'Rest', fallback: true });
    expect(created.body.columns.map((x) => x.fallback)).toEqual([false, false, false, true]);
  });

  it('leaves deleted cards out of the board state', async () => {
    const t = board();
    const col = t.services.home.state().columns[0];
    await hook(t, 'gone', 'TAB-G');
    await t.json('POST', '/api/cards/gone/column', { columnId: col.id });
    t.services.db.prepare('DELETE FROM sessions WHERE id = ?').run('gone');
    expect(t.services.home.state().cards).toEqual({});
  });

  it('forgets pending launches after the TTL and keeps the last column for a repeated tab', async () => {
    const t = board();
    const [a, b] = t.services.home.state().columns;
    const now = 1_000_000_000;
    t.services.home.expect(a.id, 'TAB-T', 'codex', now);
    t.services.home.expect(b.id, 'TAB-T', 'codex', now);
    await tabs(t, [{ id: 'TAB-T', agent: 'codex' }]);
    expect(t.services.home.claim({ id: 'agterm:TAB-T:left', agtermSessionId: 'TAB-T' }, now + 1000)).toBe(true);
    expect(t.services.home.state().cards['agterm:TAB-T:left']).toBe(b.id);

    t.services.home.expect(a.id, 'TAB-OLD', 'codex', now);
    expect(t.services.home.claim({ id: 'agterm:TAB-OLD:left', agtermSessionId: 'TAB-OLD' }, now + PENDING_TTL_MS + 1)).toBe(false);
    expect(t.services.home.state().cards['agterm:TAB-OLD:left']).toBeUndefined();
  });

  it('launches without binding when the column is deleted during the launch', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-home-'));
    mkdirSync(join(home, 'repo'));
    const t = board({ home });
    const col = t.services.home.state().columns[0];
    const create = t.agterm.createSession.bind(t.agterm);
    t.agterm.createSession = async (input) => {
      t.services.home.remove(String(col.id));
      return create(input);
    };
    const r = await t.json('POST', '/api/launch', { cwd: '~/repo', agent: 'claude', model: 'claude-opus-5-6', effort: 'high', columnId: col.id });
    expect(r.status).toBe(200);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM home_column_pending').get()).toEqual({ n: 0 });
  });
});
