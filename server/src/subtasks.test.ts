import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Card, CardDetail, SubtaskBrief, SubtaskResult } from '../../shared/types.js';
import { setup, tick } from '../test/helpers.js';
import { styleRules } from './config.js';
import type { SummaryRunner } from './summarizer.js';
import { contextUsage } from './transcript.js';

const TAB = { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' };

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'agc-sub-'));
  const path = join(dir, 't.jsonl');
  const lines = [
    { type: 'user', message: { role: 'user', content: 'Сделай платежи через Stripe' } },
    { type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: 'Начинаю', usage: { input_tokens: 10, cache_read_input_tokens: 40000, cache_creation_input_tokens: 2000, output_tokens: 500 } } },
    { type: 'assistant', isSidechain: true, message: { role: 'assistant', model: 'x', content: 'side', usage: { input_tokens: 999999 } } },
  ];
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { dir, path };
}

class Runner implements SummaryRunner {
  prompts: string[] = [];
  async run(prompt: string): Promise<string> {
    this.prompts.push(prompt);
    return JSON.stringify({ type: 'result', is_error: false, result: '- цель: платежи\n- сделано: каркас' });
  }
}

describe('context usage', () => {
  it('reads the last main-thread usage and resets after a compact boundary', async () => {
    const { path } = workspace();
    expect(await contextUsage(path)).toEqual({ tokens: 42510, model: 'claude-opus-5-5', compacted: false });
    appendFileSync(path, JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 42510 } }) + '\n');
    expect(await contextUsage(path)).toEqual({ tokens: null, model: null, compacted: true });
    expect(await contextUsage('/nope/missing.jsonl')).toBeNull();
  });

  it('uses the status line limit on Claude cards without changing activity or creating sessions', async () => {
    const { dir, path } = workspace();
    const t = setup();
    const report = (size: unknown) => t.json('POST', '/api/hooks/StatusLine', { session_id: 'p1', context_window_size: size });
    await report(200000);
    expect(t.services.sessions.row('p1')).toBeNull();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path }, TAB);
    const before = t.services.sessions.row('p1');
    await report(200000);
    expect(t.services.sessions.row('p1')).toEqual({ ...before, context_window: 200000 });
    expect((await t.json<Card[]>('GET', '/api/cards')).body).toContainEqual(expect.objectContaining({ id: 'p1', contextTokens: 42510, contextWindow: 200000 }));
    for (const invalid of [null, -10, 0, 1.5, '10000']) await report(invalid);
    expect(t.services.cards.card('p1').contextWindow).toBe(200000);
    await report(500000);
    appendFileSync(path, JSON.stringify({ type: 'system', subtype: 'compact_boundary' }) + '\n');
    expect(await t.services.cards.detail('p1')).toMatchObject({ contextWindow: 500000, contextTokens: null, contextCompacted: true });
  });

  it('stores context on hooks, refreshes on detail and sends /compact', async () => {
    const { dir, path } = workspace();
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body).toMatchObject({ contextTokens: 42510, contextWindow: 1_000_000, contextModel: 'claude-opus-5-5' });
    appendFileSync(path, JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: 'ok', usage: { input_tokens: 5, cache_read_input_tokens: 60000, output_tokens: 100 } } }) + '\n');
    expect((await t.json<CardDetail>('GET', '/api/cards/p1')).body.contextTokens).toBe(60105);
    appendFileSync(path, JSON.stringify({ type: 'system', subtype: 'compact_boundary' }) + '\n');
    expect((await t.json<CardDetail>('GET', '/api/cards/p1')).body).toMatchObject({ contextTokens: null, contextCompacted: true });
    expect((await t.json('POST', '/api/cards/p1/compact')).status).toBe(409);
    t.agterm.tabs.set('TAB-P', 'tab');
    const sent = await t.json('POST', '/api/cards/p1/compact');
    expect(sent.body).toMatchObject({ text: '/compact', delivered: true });
    expect(t.agterm.sent).toEqual([{ target: 'TAB-P', pane: 'left', text: '/compact' }]);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body.compacting).toBe(true);
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart', source: 'compact' }, TAB);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body.compacting).toBe(false);
    await t.json('POST', '/api/hooks/PreCompact', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'PreCompact', trigger: 'auto' }, TAB);
    expect((await t.json<Card>('GET', '/api/cards/p1')).body.compacting).toBe(true);
  });
});

describe('stop', () => {
  it('sends escape to the card tab and refuses when unreachable', async () => {
    const { dir, path } = workspace();
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    expect((await t.json('POST', '/api/cards/p1/stop')).status).toBe(409);
    expect((await t.json('POST', '/api/cards/nope/stop')).status).toBe(404);
    t.agterm.tabs.set('TAB-P', 'tab');
    const res = await t.json('POST', '/api/cards/p1/stop');
    expect(res.body).toEqual({ delivered: true, error: null });
    expect(t.agterm.interrupted).toEqual([{ target: 'TAB-P', pane: 'left' }]);
    expect(t.agterm.sent).toEqual([]);
    t.agterm.failWith = 'boom';
    expect((await t.json('POST', '/api/cards/p1/stop')).body).toEqual({ delivered: false, error: 'boom' });
  });
});

describe('subtasks', () => {
  it('builds a brief with haiku or falls back to the card summary', async () => {
    const { dir, path } = workspace();
    const off = setup();
    await off.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    await off.json('POST', '/api/hooks/UserPromptSubmit', { session_id: 'p1', cwd: dir, transcript_path: path, prompt: 'Сделай платежи через Stripe' }, TAB);
    const fb = await off.json<SubtaskBrief>('POST', '/api/cards/p1/brief');
    expect(fb.body.source).toBe('fallback');
    expect(fb.body.context).toContain('- задача: Сделай платежи через Stripe');

    const runner = new Runner();
    const on = setup({ summarizer: { runner, minIntervalMs: 0 } });
    await on.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    const br = await on.json<SubtaskBrief>('POST', '/api/cards/p1/brief');
    expect(br.body).toEqual({ context: '- цель: платежи\n- сделано: каркас', source: 'summary', cachedAt: null });
    expect(runner.prompts.at(-1)).toContain('Сделай платежи через Stripe');
    const again = await on.json<SubtaskBrief>('POST', '/api/cards/p1/brief');
    expect(again.body.cachedAt).toEqual(expect.any(Number));
    expect(runner.prompts.length).toBe(1);
    const fresh = await on.json<SubtaskBrief>('POST', '/api/cards/p1/brief', { fresh: true });
    expect(fresh.body.cachedAt).toBeNull();
    expect(runner.prompts.length).toBe(2);
    expect((await on.json('POST', '/api/cards/nope/brief')).status).toBe(404);
  });

  it('creates a task and launches a hidden child agent in the card directory', async () => {
    const { dir, path } = workspace();
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    const base = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' };
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'x', effort: 'turbo' })).status).toBe(400);

    const r = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { ...base, title: 'Вебхуки Stripe', task: 'обработай invoice.paid', context: '- цель: платежи' });
    expect(r.status).toBe(200);
    expect(r.body.task).toMatchObject({ extId: 'M1', title: 'Вебхуки Stripe', state: 'in_progress', note: 'обработай invoice.paid' });
    const created = t.agterm.created[0];
    expect(created).toMatchObject({ cwd: dir, name: 'M1 Вебхуки Stripe', after: 'TAB-P' });
    for (const part of ['AGC_PARENT_SESSION=', 'p1', 'AGC_ROLE=', 'worker', 'AGC_TASK=', 'M1', 'child-register', 'claude --model', 'claude-sonnet-5-5', 'обработай invoice.paid', '- цель: платежи', 'agc task set M1 --state done']) {
      expect(created.command).toContain(part);
    }

    await t.json('POST', '/api/cards/p1/subtasks', { agent: 'codex', model: 'gpt-x', effort: 'low', title: 'Тесты' });
    const detail = (await t.json<CardDetail>('GET', '/api/cards/p1')).body;
    expect(detail.taskList.map((x) => x.extId)).toEqual(['M2', 'M1']);
    expect(t.agterm.created[1].command).toContain('codex -- ');
    expect(t.agterm.created[1].command).not.toContain('gpt-x');
    const question = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { agent: 'codex', kind: 'question', title: 'Что проверить?' });
    expect(question.status).toBe(200);
    expect(question.body.launch).toMatchObject({ model: null, effort: null });
    expect(question.body.launch.command).toContain('codex -- ');
    // No model: a Claude subtask starts with the defaults of the CLI.
    const plain = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { agent: 'claude', kind: 'question', title: 'Как в claude?' });
    expect(plain.status).toBe(200);
    expect(plain.body.launch).toMatchObject({ agent: 'claude', model: null, effort: null });
    expect(plain.body.launch.command).toContain('claude -- ');
    expect(plain.body.launch.command).not.toContain('--model');

    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'kid', cwd: dir, hook_event_name: 'SessionStart' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker', 'X-Agc-Task': 'M1' });
    const kid = (await t.json<CardDetail>('GET', '/api/cards/kid')).body;
    expect(kid).toMatchObject({ parentId: 'p1', title: 'M1 Вебхуки Stripe' });
    expect(detail.children.length).toBe(0);

    t.agterm.running = false;
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'y' })).status).toBe(409);
  });

  it('adds the review instruction only when review is on', async () => {
    const { dir, path } = workspace();
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    const base = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' };
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'x', review: 'yes' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/subtasks', { agent: 'codex', model: 'gpt-x', effort: 'low', title: 'x', review: true })).status).toBe(400);
    await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'Без ревью' });
    await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'С ревью', review: true });
    const [plain, reviewed] = t.agterm.created.map((c) => c.command);
    expect(plain).not.toContain('/ag-review');
    expect(reviewed).toContain('/ag-review');
    const run = (data: Record<string, unknown>) => t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { ...base, title: 'Автовыполнение', autoRun: true, ...data });
    expect((await run({ kind: 'question' })).status).toBe(400);
    expect((await run({ autoRun: 1 })).status).toBe(400);
    const both = await run({ review: true });
    expect(both.body.launch.command.match(/ag-review/g)).toHaveLength(1);
    expect(both.body.launch.command).toContain('/ag-review --auto');
    const codex = await run({ agent: 'codex' });
    expect(codex.body.launch.command).toContain('$ag-review --auto');
    expect(codex.body.launch.command).toContain('--state done');
  });

  it('asks for UI screenshots and the writing style only when the style rules are installed', async () => {
    const { dir, path } = workspace();
    const base = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' };
    const prompts = async (on: boolean | undefined) => {
      const t = setup({ styleRules: on });
      await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
      await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'Задача' });
      await t.json('POST', '/api/cards/p1/subtasks', { ...base, kind: 'question', title: 'Вопрос' });
      return t.agterm.created.map((c) => c.command);
    };
    const [task, question] = await prompts(undefined);
    for (const text of [task, question]) {
      expect(text).not.toContain('agc shot add');
      expect(text).not.toContain('УТР');
    }
    expect(task).toContain('agc task set M1 --state done');
    expect(question).toContain('agc task set M2 --state done');
    const [styledTask, styledQuestion] = await prompts(true);
    expect(styledTask).toContain('agc shot add');
    expect(styledTask).toContain('УТР');
    expect(styledQuestion).not.toContain('agc shot add');
    expect(styledQuestion).toContain('УТР');
  });

  it('reads rules.style from config.json on each call, off without the key', () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-style-'));
    expect(styleRules(home)).toBe(false);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ lang: 'ru' }));
    expect(styleRules(home)).toBe(false);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ rules: { style: true } }));
    expect(styleRules(home)).toBe(true);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ rules: { style: 'yes' } }));
    expect(styleRules(home)).toBe(false);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ rules: { style: false } }));
    expect(styleRules(home)).toBe(false);
  });

  it('closes the subtask tab after done unless autoclose is off', async () => {
    const { dir, path } = workspace();
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    const base = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' };
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'x', autoclose: 'yes' })).status).toBe(400);
    const keep = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { ...base, title: 'Остается', autoclose: false });
    const auto = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { ...base, title: 'Закроется' });
    expect(keep.body.task.autoclose).toBe(false);
    expect(auto.body.task.autoclose).toBe(true);

    await t.json('PATCH', '/api/tasks', { extId: 'M1', state: 'done', claudeSessionId: 'p1' });
    await tick(10);
    expect(t.agterm.closed).toEqual([]);

    await t.json('PATCH', '/api/tasks', { extId: 'M2', state: 'blocked', claudeSessionId: 'p1' });
    await tick(10);
    expect(t.agterm.closed).toEqual([]);

    await t.json('PATCH', '/api/tasks', { extId: 'M2', state: 'done', claudeSessionId: 'p1' });
    await tick(10);
    expect(t.agterm.closed).toEqual([auto.body.launch.agtermSessionId]);
  });

  it('launches a question without review and autoclose', async () => {
    const { dir, path } = workspace();
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    const base = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium', kind: 'question' };
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'x', kind: 'ask' })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'x', review: true })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/p1/subtasks', { ...base, title: 'x', autoclose: true })).status).toBe(400);

    const q = await t.json<SubtaskResult>('POST', '/api/cards/p1/subtasks', { ...base, title: 'Почему падает сборка', task: 'смотри логи CI' });
    expect(q.status).toBe(200);
    expect(q.body.task).toMatchObject({ extId: 'M1', title: 'Почему падает сборка', state: 'in_progress', autoclose: false });
    expect(q.body.task.agent).toContain('вопрос');
    const cmd = t.agterm.created[0].command;
    for (const part of ['Вопрос M1', 'Почему падает сборка', 'смотри логи CI', 'Файлы не меняй', 'agc task set M1 --state done']) expect(cmd).toContain(part);
    expect(cmd).not.toContain('/ag-review');

    await t.json('PATCH', '/api/tasks', { extId: 'M1', state: 'done', claudeSessionId: 'p1' });
    await tick(10);
    expect(t.agterm.closed).toEqual([]);
  });
});

describe('close tab', () => {
  it('closes the card tab and refuses when unreachable', async () => {
    const { dir, path } = workspace();
    const t = setup();
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'p1', cwd: dir, transcript_path: path, hook_event_name: 'SessionStart' }, TAB);
    expect((await t.json('POST', '/api/cards/p1/close')).status).toBe(409);
    t.agterm.tabs.set('TAB-P', 'tab');
    const r = await t.json('POST', '/api/cards/p1/close');
    expect(r.body).toEqual({ closed: true, error: null });
    expect(t.agterm.closed).toEqual(['TAB-P']);
    expect((await t.json('POST', '/api/cards/nope/close')).status).toBe(404);
  });
});
