import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { PrereviewStatus } from '../../shared/types.js';
import { REVIEW_MAX_COMMENTS, parseDiff, type DiffTarget } from './diff.js';
import type { GitRunner } from './git.js';
import { parsePrereview, scopeArgs, type PrereviewOutcome, type PrereviewRunner, type PrereviewStart } from './prereview.js';
import { setup, tick } from '../test/helpers.js';

const WORK = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1,2 +1,4 @@
 one
-two
+deux
+three
 four
`;

const ok = (stdout: string) => ({ code: 0, stdout });
const git: GitRunner = async (args) => {
  const a = args.join(' ');
  if (a === 'rev-parse --is-inside-work-tree') return ok('true\n');
  if (a === 'rev-parse --show-toplevel') return ok('/repo\n');
  if (a === 'branch --show-current') return ok('feature\n');
  if (a === 'rev-parse --verify --quiet HEAD') return ok('h2\n');
  if (a === 'rev-parse --verify --quiet main^{commit}') return ok('h1\n');
  if (a === 'merge-base main HEAD') return ok('h1\n');
  if (args.includes('ls-files')) return ok('');
  if (args.includes('diff')) return ok(WORK);
  return { code: 1, stdout: '' };
};

class FakeRunner implements PrereviewRunner {
  starts: PrereviewStart[] = [];
  closed: string[] = [];
  private pending = new Map<string, (o: PrereviewOutcome) => void>();
  async start(input: PrereviewStart) {
    this.starts.push(input);
    return { dir: `/tmp/fake-review-${this.starts.length}` };
  }
  wait(dir: string) {
    return new Promise<PrereviewOutcome>((resolve) => this.pending.set(dir, resolve));
  }
  async close(dir: string) {
    this.closed.push(dir);
  }
  finish(outcome: PrereviewOutcome, json?: unknown) {
    const last = this.starts.at(-1) as PrereviewStart;
    if (json !== undefined) writeFileSync(last.json, typeof json === 'string' ? json : JSON.stringify(json));
    this.pending.get(`/tmp/fake-review-${this.starts.length}`)?.(outcome);
  }
}

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

async function card(runner: FakeRunner | null = new FakeRunner()) {
  const root = mkdtempSync(join(tmpdir(), 'agc-prereview-'));
  roots.push(root);
  const t = setup({ git, prereview: { dir: join(root, 'store'), runner } });
  await t.req('POST', '/api/hooks/SessionStart', { session_id: 'c1', cwd: root, hook_event_name: 'SessionStart' }, { 'X-Agterm-Session': 'TAB-D', 'X-Agterm-Pane': 'left' });
  const status = async () => (await t.json<PrereviewStatus>('GET', '/api/cards/c1/prereview')).body;
  const settle = async (want: PrereviewStatus['state']) => {
    for (let i = 0; i < 50 && (await status()).state !== want; i++) await tick(5);
    return status();
  };
  return { t, runner, root, status, settle };
}

describe('prereview', () => {
  it('starts a reviewer tab as a child of the card, holds one run per card and stores the drafts', async () => {
    const { t, runner, root, status, settle } = await card();
    expect(await status()).toMatchObject({ state: 'idle', count: 0, items: [] });

    const started = await t.json<PrereviewStatus>('POST', '/api/cards/c1/prereview', { scope: 'work' });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ state: 'running', scope: 'work', count: 0 });
    expect(started.body.startedAt).toBeTypeOf('number');
    expect(runner!.starts).toHaveLength(1);
    expect(runner!.starts[0]).toMatchObject({ cwd: '/repo', args: ['--raw'], env: { AGC_PARENT_SESSION: 'c1', AGTERM_SESSION_ID: 'TAB-D' } });
    expect(runner!.starts[0].json.startsWith(join(root, 'store'))).toBe(true);
    expect((await t.json('POST', '/api/cards/c1/prereview', { scope: 'work' })).status).toBe(409);
    expect(runner!.starts).toHaveLength(1);

    runner!.finish('findings', [
      { path: 'a.txt', line: 3, side: 'new', severity: 'high', text: 'Тут баг' },
      { path: 'b/a.txt', line: 2, side: 'old', severity: 'LOW', text: 'Зря удалил' },
      { path: 'other.txt', line: 1, side: 'new', severity: 'HIGH', text: 'Файла нет в диффе' },
      { path: 'a.txt', line: 3, text: '' },
      'мусор',
    ]);
    const done = await settle('done');
    expect(done).toMatchObject({ state: 'done', count: 2, dropped: 3, error: null });
    expect(done.items.map((i) => [i.path, i.side, i.line, i.severity, i.text])).toEqual([
      ['a.txt', 'new', 3, 'HIGH', 'Тут баг'],
      ['a.txt', 'old', 2, 'LOW', 'Зря удалил'],
    ]);
    expect(runner!.closed).toEqual(['/tmp/fake-review-1']);

    const left = await t.json<PrereviewStatus>('POST', '/api/cards/c1/prereview/resolve', { ids: [done.items[0].id] });
    expect(left.body).toMatchObject({ state: 'done', count: 1 });
    expect(left.body.items[0].text).toBe('Зря удалил');
    expect((await t.json('POST', '/api/cards/c1/prereview/resolve', { ids: 'x' })).status).toBe(400);
    const gone = await t.json<PrereviewStatus>('POST', '/api/cards/c1/prereview/resolve', { ids: [done.items[1].id] });
    expect(gone.body).toMatchObject({ state: 'idle', count: 0 });
    expect(await status()).toMatchObject({ state: 'idle' });
  });

  it('a new run replaces the old result, and the result survives a restart', async () => {
    const { t, runner, root, settle } = await card();
    await t.json('POST', '/api/cards/c1/prereview', { scope: 'branch' });
    expect(runner!.starts[0].args).toEqual(['--range', 'h1']);
    runner!.finish('findings', [{ path: 'a.txt', line: 4, text: 'Первое' }]);
    expect((await settle('done')).items.map((i) => i.text)).toEqual(['Первое']);

    const again = await t.json<PrereviewStatus>('POST', '/api/cards/c1/prereview', { scope: 'work' });
    expect(again.body).toMatchObject({ state: 'running', count: 0, scope: 'work' });
    runner!.finish('findings', [{ path: 'a.txt', line: 1, text: 'Второе' }]);
    expect((await settle('done')).items.map((i) => i.text)).toEqual(['Второе']);

    const t2 = setup({ git, prereview: { dir: join(root, 'store'), runner: new FakeRunner() } });
    await t2.req('POST', '/api/hooks/SessionStart', { session_id: 'c1', cwd: root, hook_event_name: 'SessionStart' });
    expect((await t2.json<PrereviewStatus>('GET', '/api/cards/c1/prereview')).body).toMatchObject({ state: 'done', count: 1 });
  });

  it('reports garbage, a failed reviewer and no findings', async () => {
    const { t, runner, settle } = await card();
    await t.json('POST', '/api/cards/c1/prereview', {});
    runner!.finish('findings', 'Вот мои замечания: все плохо');
    expect(await settle('error')).toMatchObject({ state: 'error', error: 'ревьюер ответил не JSON-массивом', count: 0 });
    expect(runner!.closed).toEqual([]);

    await t.json('POST', '/api/cards/c1/prereview', {});
    runner!.finish('findings', { path: 'a.txt', line: 1, text: 'не массив' });
    expect((await settle('error')).error).toBe('ревьюер ответил не JSON-массивом');

    await t.json('POST', '/api/cards/c1/prereview', {});
    runner!.finish('failed');
    expect((await settle('error')).error).toMatch(/с ошибкой/);

    await t.json('POST', '/api/cards/c1/prereview', {});
    runner!.finish('no-findings', '[]');
    expect(await settle('done')).toMatchObject({ state: 'done', count: 0, dropped: 0 });
    expect(runner!.closed).toEqual(['/tmp/fake-review-4']);
    expect((await t.json<PrereviewStatus>('POST', '/api/cards/c1/prereview/resolve', { ids: [] })).body.state).toBe('idle');
  });

  it('rejects bad input, an unknown card and a server without a runner', async () => {
    const { t } = await card();
    expect((await t.json('POST', '/api/cards/c1/prereview', { scope: 'nope' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/c1/prereview', { scope: 5 })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/c1/prereview', { scope: 'work', from: 'abc1234' })).status).toBe(400);
    expect((await t.json('GET', '/api/cards/nope/prereview')).status).toBe(404);
    expect((await t.json('POST', '/api/cards/nope/prereview', {})).status).toBe(404);
    const bare = await card(null);
    expect((await bare.t.json('POST', '/api/cards/c1/prereview', {})).status).toBe(409);
  });

  it('a reviewer that fails to start frees the card', async () => {
    const runner = new FakeRunner();
    runner.start = async () => {
      throw new Error('agterm is not running');
    };
    const { t, status } = await card(runner);
    const res = await t.json<{ error: string }>('POST', '/api/cards/c1/prereview', {});
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toMatch(/agterm is not running/);
    expect((await status()).state).toBe('idle');
    expect((await t.json('POST', '/api/cards/c1/prereview', {})).status).toBe(409);
  });
});

describe('parsePrereview', () => {
  const files = parseDiff(WORK);

  it('keeps lines of the diff, turns other lines into file notes and checks ranges', () => {
    const { items, dropped } = parsePrereview(
      JSON.stringify([
        { path: 'a.txt', line: 3, from: 2, side: 'new', severity: 'MEDIUM', text: 'Диапазон' },
        { path: 'a.txt', line: 3, from: 5, text: 'from после line' },
        { path: 'a.txt', line: 40, side: 'new', text: 'Далеко' },
        { path: 'a.txt', line: null, text: 'Про файл', severity: 'SEVERE' },
        { path: 'a.txt', line: 0, text: 'Ноль' },
        { path: 'a.txt', line: 2, side: 'both', text: 'Сторона' },
        { path: 'a.txt', text: 'x'.repeat(2001) },
        { path: 'a.txt', line: 3, from: 1, side: 'old', text: 'Контекст по старой стороне' },
      ]),
      files,
      'r',
    );
    expect(items).toEqual([
      { id: 'r-0', path: 'a.txt', line: 3, from: 2, side: 'new', severity: 'MEDIUM', text: 'Диапазон' },
      { id: 'r-1', path: 'a.txt', line: 3, side: 'new', severity: 'MEDIUM', text: 'from после line' },
      { id: 'r-2', path: 'a.txt', line: null, side: 'new', severity: 'MEDIUM', text: 'Строка 40: Далеко' },
      { id: 'r-3', path: 'a.txt', line: null, side: 'new', severity: 'MEDIUM', text: 'Про файл' },
      { id: 'r-4', path: 'a.txt', line: 4, from: 1, side: 'new', severity: 'MEDIUM', text: 'Контекст по старой стороне' },
    ]);
    expect(dropped).toBe(3);
  });

  it(`keeps at most ${REVIEW_MAX_COMMENTS} drafts and rejects what is not an array`, () => {
    const many = Array.from({ length: REVIEW_MAX_COMMENTS + 5 }, (_, i) => ({ path: 'a.txt', line: 1, text: `n${i}` }));
    const { items, dropped } = parsePrereview(JSON.stringify(many), files);
    expect(items).toHaveLength(REVIEW_MAX_COMMENTS);
    expect(dropped).toBe(5);
    expect(() => parsePrereview('', files)).toThrow(/JSON/);
    expect(() => parsePrereview('{"a":1}', files)).toThrow(/JSON/);
  });

  it('maps each diff scope to ag-review.sh arguments', () => {
    const base = { folder: '/r', cwd: '/r', branch: 'b', head: 'h', base: 'main', scopes: [], range: null } as unknown as DiffTarget;
    expect(scopeArgs({ ...base, scope: 'work', against: 'h', newRev: null })).toEqual(['--raw']);
    expect(scopeArgs({ ...base, scope: 'branch', against: 'mb', newRev: null })).toEqual(['--range', 'mb']);
    expect(scopeArgs({ ...base, scope: 'commits', against: 'p', newRev: 'n', range: { from: 'o', to: 'n' } })).toEqual(['--range', 'p', 'n']);
  });
});
