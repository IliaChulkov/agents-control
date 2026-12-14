import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Card } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { buildSlugPrompt, buildTitlePrompt, finishSlug, parseLineOutput, slugify, type SummaryRunner } from './summarizer.js';

const wrap = (result: string) => JSON.stringify({ type: 'result', is_error: false, result });

class Runner implements SummaryRunner {
  prompts: string[] = [];
  slugs: string[] = [];
  titles: string[] = [];
  gate: Promise<void> | null = null;

  async run(prompt: string): Promise<string> {
    this.prompts.push(prompt);
    if (prompt.startsWith('Сделай slug')) {
      if (this.gate) await this.gate;
      const out = this.slugs.shift();
      if (out == null) throw new Error('no slug');
      return wrap(out);
    }
    if (prompt.includes('Придумай новое короткое название')) {
      const out = this.titles.shift();
      if (out == null) throw new Error('no title');
      return wrap(out);
    }
    throw new Error('summary off');
  }
}

function transcript(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agc-naming-'));
  const path = join(dir, 't.jsonl');
  const lines = [
    { type: 'user', text: 'ABC-12 сделай фильтры на странице каталога' },
    { type: 'assistant', text: 'Фильтры готовы' },
  ];
  writeFileSync(path, lines.map((l) => JSON.stringify({ type: l.type, message: { role: l.type, content: l.text }, timestamp: '2026-12-01T10:00:00Z' })).join('\n') + '\n');
  return path;
}

async function claudeCard(t: ReturnType<typeof setup>, id = 'p1', tab: string | null = 'TAB-1') {
  if (tab) t.agterm.tabs.set(tab, 'cc repo');
  const headers: Record<string, string> = tab ? { 'x-agterm-session': tab } : {};
  const path = transcript();
  const hook = (event: string, extra: Record<string, unknown> = {}) =>
    t.req('POST', `/api/hooks/${event}`, { session_id: id, cwd: '/work/repo', transcript_path: path, hook_event_name: event, ...extra }, headers);
  await hook('SessionStart');
  return hook;
}

describe('slug helpers', () => {
  it('slugify transliterates, kebab-cases and cuts on a word boundary', () => {
    expect(slugify('Фильтры каталога')).toBe('filtry-kataloga');
    expect(slugify('  Hello, World!! ')).toBe('hello-world');
    expect(slugify('a'.repeat(10) + '-' + 'b'.repeat(40))).toBe('a'.repeat(10));
    expect(slugify('x'.repeat(60))).toHaveLength(40);
  });

  it('finishSlug cleans haiku output and puts the ticket first', () => {
    expect(finishSlug('Catalog Filters', 'ABC-12 фильтры')).toBe('abc-12-catalog-filters');
    expect(finishSlug('abc-12-filters', 'ABC-12 фильтры')).toBe('abc-12-filters');
    expect(finishSlug('filters-abc-12', 'ABC-12 фильтры')).toBe('abc-12-filters');
    expect(finishSlug('fix-login', '#123 баг логин')).toBe('123-fix-login');
    expect(finishSlug('utf-8-logs', 'Фикс UTF-8 в логах')).toBe('utf-8-logs');
    expect(finishSlug('logs', 'Фикс UTF-8 в логах')).toBe('logs');
    expect(finishSlug(null, 'Фильтры каталога')).toBe('filtry-kataloga');
    expect(finishSlug('!!!', '???')).toBe('session');
  });

  it('parseLineOutput takes the first clean line', () => {
    expect(parseLineOutput(wrap('"ABC-12 фильтры каталога".\nпояснение'), 60)).toBe('ABC-12 фильтры каталога');
    expect(parseLineOutput(wrap('Название: «Канбан»'), 60)).toBe('Канбан');
    expect(parseLineOutput(wrap('slug: `abc-1-x`'), 80)).toBe('abc-1-x');
    expect(parseLineOutput(JSON.stringify({ is_error: true, result: 'x' }), 60)).toBeNull();
    expect(parseLineOutput('garbage', 60)).toBeNull();
  });

  it('prompts carry the rules', () => {
    expect(buildSlugPrompt('ABC-12 фильтры')).toContain('Название: ABC-12 фильтры');
    expect(buildSlugPrompt('x')).toContain('abc-12-...');
    const p = buildTitlePrompt('Старое', 'сводка тут', 'первый запрос', [{ role: 'assistant', text: 'ответ', ts: null }]);
    expect(p).toContain('сейчас название "Старое"');
    expect(p).toContain('сводка тут');
    expect(p).toContain('первый запрос');
    expect(p).toContain('[агент] ответ');
    expect(p).toContain('начинается с этого номера');
  });
});

describe('magic title and /rename', () => {
  it('magic title renames the card and types /rename <slug> into an idle claude tab', async () => {
    const runner = new Runner();
    const t = setup({ summarizer: { runner } });
    await claudeCard(t);
    runner.titles.push('ABC-12 фильтры каталога');
    runner.slugs.push('abc-12-catalog-filters');
    const res = await t.json<Card>('POST', '/api/cards/p1/magic-title');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'ABC-12 фильтры каталога', titleSource: 'user' });
    expect(runner.prompts.find((p) => p.includes('Придумай новое'))).toContain('ABC-12 сделай фильтры на странице каталога');
    await t.services.naming.idle();
    expect(t.agterm.sent).toEqual([{ target: 'TAB-1', pane: 'left', text: '/rename abc-12-catalog-filters' }]);
  });

  it('magic title fails clearly when the summarizer is off or haiku gives nothing', async () => {
    const off = setup();
    await claudeCard(off);
    expect((await off.json('POST', '/api/cards/p1/magic-title')).status).toBe(409);
    expect((await off.json('POST', '/api/cards/nope/magic-title')).status).toBe(404);
    const runner = new Runner();
    const t = setup({ summarizer: { runner } });
    await claudeCard(t);
    const res = await t.json<{ error: string }>('POST', '/api/cards/p1/magic-title');
    expect(res.status).toBe(502);
    expect(t.agterm.sent).toEqual([]);
  });

  it('does not type /rename into the session when summarizer.renameSession is false', async () => {
    const runner = new Runner();
    const t = setup({ summarizer: { runner, renameSession: false } });
    await claudeCard(t);
    runner.slugs.push('some-name');
    expect((await t.json<Card>('POST', '/api/cards/p1/title', { title: 'Новое название' })).body.title).toBe('Новое название');
    await t.services.naming.idle();
    expect(t.agterm.sent).toEqual([]);
    expect(t.services.naming.pendingSlug('p1')).toBeNull();
    expect(runner.slugs).toEqual(['some-name']);
  });

  it('waits while the agent works and sends only the last slug', async () => {
    const runner = new Runner();
    const t = setup({ summarizer: { runner } });
    const hook = await claudeCard(t);
    await hook('UserPromptSubmit', { prompt: 'работай' });
    runner.slugs.push('first-name', 'second-name');
    await t.json('POST', '/api/cards/p1/title', { title: 'Первое' });
    await t.json('POST', '/api/cards/p1/title', { title: 'Второе' });
    await t.services.naming.idle();
    expect(t.agterm.sent).toEqual([]);
    expect(t.services.naming.pendingSlug('p1')).toBe('second-name');
    await hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Да?', options: [] }] } });
    await t.services.naming.idle();
    expect(t.agterm.sent).toEqual([]);
    await hook('Stop', { last_assistant_message: 'готово' });
    await t.services.naming.idle();
    expect(t.agterm.sent.map((s) => s.text)).toEqual(['/rename second-name']);
    expect(t.services.naming.pendingSlug('p1')).toBeNull();
  });

  it('waits while the user has a draft in the prompt and sends after it is gone', async () => {
    const runner = new Runner();
    const t = setup({ summarizer: { runner } });
    t.services.naming['opts'].draftRetryMs = 20;
    await claudeCard(t);
    const box = (line: string) => ['⏺ готово', '', '─'.repeat(40), line, '─'.repeat(40), '  ? for shortcuts'].join('\n');
    t.agterm.screens.set('TAB-1', box('❯ мой недописанный промпт'));
    t.agterm.cursors.set('TAB-1', 27);
    runner.slugs.push('draft-wait');
    await t.json('POST', '/api/cards/p1/title', { title: 'Черновик' });
    await t.services.naming.idle();
    expect(t.agterm.sent).toEqual([]);
    expect(t.services.naming.pendingSlug('p1')).toBe('draft-wait');
    t.agterm.cursors.set('TAB-1', 2);
    await new Promise((r) => setTimeout(r, 40));
    await t.services.naming.idle();
    expect(t.agterm.sent.map((s) => s.text)).toEqual(['/rename draft-wait']);
  });

  it('magic title does not overwrite a title the user set while haiku was thinking', async () => {
    const runner = new Runner();
    const t = setup({ summarizer: { runner } });
    await claudeCard(t);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const run = runner.run.bind(runner);
    runner.run = async (prompt: string) => {
      if (prompt.includes('Придумай новое')) await gate;
      return run(prompt);
    };
    runner.titles.push('Название от haiku');
    runner.slugs.push('mine');
    const magic = t.json('POST', '/api/cards/p1/magic-title');
    await new Promise((r) => setTimeout(r, 5));
    await t.json('POST', '/api/cards/p1/title', { title: 'Мое название' });
    release();
    expect((await magic).status).toBe(409);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body.title).toBe('Мое название');
  });

  it('drops a stale slug when the title changes again while haiku is thinking', async () => {
    const runner = new Runner();
    let open: () => void = () => undefined;
    runner.gate = new Promise((r) => (open = r));
    const t = setup({ summarizer: { runner } });
    await claudeCard(t);
    runner.slugs.push('old-one', 'new-one');
    await t.json('POST', '/api/cards/p1/title', { title: 'Старое' });
    await t.json('POST', '/api/cards/p1/title', { title: 'Новое' });
    open();
    await t.services.naming.idle();
    expect(t.agterm.sent.map((s) => s.text)).toEqual(['/rename new-one']);
  });

  it('falls back to a local slug when haiku fails and skips reset, same title and sessions without a claude tab', async () => {
    const runner = new Runner();
    const t = setup({ summarizer: { runner } });
    await claudeCard(t);
    await t.json('POST', '/api/cards/p1/title', { title: 'XY-7 Оплата картой' });
    await t.services.naming.idle();
    expect(t.agterm.sent.map((s) => s.text)).toEqual(['/rename xy-7-oplata-kartoy']);
    await t.json('POST', '/api/cards/p1/title', { title: 'XY-7 Оплата картой' });
    await t.json('POST', '/api/cards/p1/title', { title: null });
    await claudeCard(t, 'p2', null);
    await t.json('POST', '/api/cards/p2/title', { title: 'Без вкладки' });
    await t.services.naming.idle();
    expect(t.agterm.sent).toHaveLength(1);
    expect(runner.prompts.filter((p) => p.startsWith('Сделай slug'))).toHaveLength(1);
  });

  it('works without the summarizer with a local slug', async () => {
    const t = setup();
    await claudeCard(t);
    await t.json('POST', '/api/cards/p1/title', { title: '#77 Фильтры' });
    await t.services.naming.idle();
    expect(t.agterm.sent.map((s) => s.text)).toEqual(['/rename 77-filtry']);
  });
});
