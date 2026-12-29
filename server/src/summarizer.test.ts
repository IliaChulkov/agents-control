import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Card } from '../../shared/types.js';
import { setup, tick } from '../test/helpers.js';
import { summarizerConfig } from './config.js';
import { CliSummaryRunner, SUMMARY_MODELS, claudeArgs, buildPrompt, parseLineOutput, parseSummaryOutput, type SummaryRunner } from './summarizer.js';

class FakeRunner implements SummaryRunner {
  prompts: string[] = [];
  outputs: string[] = [];
  gate: Promise<void> | null = null;
  active = 0;
  maxActive = 0;

  async run(prompt: string, model: string): Promise<string> {
    expect(model).toBe('claude');
    this.prompts.push(prompt);
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.gate) await this.gate;
      const out = this.outputs.shift();
      if (out == null) throw new Error('no output');
      return out;
    } finally {
      this.active--;
    }
  }
}

const wrap = (obj: unknown, fenced = false) => {
  const text = JSON.stringify(obj);
  return JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: fenced ? `\`\`\`json\n${text}\n\`\`\`` : text });
};

function transcript(lines: { type: 'user' | 'assistant'; text: string }[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'agc-sum-'));
  const path = join(dir, 't.jsonl');
  writeFileSync(path, lines.map((l) => JSON.stringify({ type: l.type, message: { role: l.type, content: l.text }, timestamp: '2026-11-19T10:00:00Z' })).join('\n') + '\n');
  return path;
}

describe('summarizer parsing', () => {
  it('passes only Claude proxy settings to the isolated CLI and respects existing environment overrides', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agc-claude-proxy-'));
    try {
      const bin = join(cwd, 'claude');
      writeFileSync(bin, `#!${process.execPath}
const { HTTPS_PROXY, http_proxy, NO_PROXY, no_proxy, UNRELATED } = process.env;
process.stdout.write(JSON.stringify({ HTTPS_PROXY, http_proxy, NO_PROXY, no_proxy, UNRELATED }));
`, { mode: 0o700 });
      const env = { AGC_CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: cwd, no_proxy: 'localhost' };
      const runner = new CliSummaryRunner(cwd, 5000, env);
      expect(JSON.parse(await runner.run('title', 'claude'))).toEqual({ no_proxy: 'localhost' });
      const proxy = 'http://127.0.0.1:8080';
      const file = join(cwd, 'settings.json');
      writeFileSync(file, JSON.stringify({ env: { HTTPS_PROXY: proxy, http_proxy: proxy, NO_PROXY: '*', UNRELATED: 'private' } }));
      expect(JSON.parse(await runner.run('title', 'claude'))).toEqual({ HTTPS_PROXY: proxy, http_proxy: proxy, no_proxy: 'localhost' });
      expect(env).not.toHaveProperty('HTTPS_PROXY');
      writeFileSync(file, 'invalid settings');
      await expect(runner.run('title', 'claude')).rejects.toThrow('Cannot read Claude proxy settings');
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });

  it('uses ephemeral codex exec with stdin for both JSON summaries and plain titles without requiring Claude', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'agc-luna-'));
    try {
      const bin = join(cwd, 'codex');
      writeFileSync(bin, `#!${process.execPath}
const args = process.argv.slice(2);
const assert = require('node:assert/strict');
assert.equal(args[0], 'exec');
if (process.env.WANT_MODEL) assert.equal(args[args.indexOf('--model') + 1], process.env.WANT_MODEL);
else assert.ok(!args.includes('--model') && args.some(s => s.includes('project ID') || s.includes('ID проекта')));
assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
assert.ok(args.includes('--ephemeral') && args.includes('--ignore-user-config'));
assert.equal(process.env.AGTERM_SESSION_ID, undefined);
assert.equal(args.at(-1), '-');
process.stdout.write(require('node:fs').readFileSync(0));
`, { mode: 0o700 });
      const runner = new CliSummaryRunner(cwd, 5000, { AGC_CODEX_BIN: bin, AGTERM_SESSION_ID: 'tab', AGC_CLAUDE_BIN: '/missing', WANT_MODEL: SUMMARY_MODELS.codex });
      const router = new CliSummaryRunner(cwd, 5000, { AGC_CODEX_BIN: bin });
      expect(parseLineOutput(await router.run('1', 'codex', undefined, 'route'), 60)).toBe('1');
      const data = { title: 'Название', summary: 'Описание', done: true };
      expect(parseSummaryOutput(await runner.run(JSON.stringify(data), 'codex'))).toMatchObject(data);
      expect(parseLineOutput(await runner.run('Заголовок', 'codex'), 60)).toBe('Заголовок');
      // summarizer.codexModel of config.json replaces the default model.
      const own = new CliSummaryRunner(cwd, 5000, { AGC_CODEX_BIN: bin, WANT_MODEL: 'gpt-own' }, { codex: 'gpt-own' });
      expect(parseLineOutput(await own.run('Заголовок', 'codex'), 60)).toBe('Заголовок');
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });

  it('parses the --output-format json wrapper, fenced json and rejects garbage', () => {
    expect(parseSummaryOutput(wrap({ title: 'Канбан', summary: 'делаю бэк', emoji: '🗂️', done: false }))).toEqual({ title: 'Канбан', summary: 'делаю бэк', emoji: '🗂️', done: false });
    expect(parseSummaryOutput(wrap({ title: 'X', summary: 'Y', done: true }, true))).toEqual({ title: 'X', summary: 'Y', emoji: null, done: true });
    expect(parseSummaryOutput(wrap({ title: 'X', summary: 'Y', emoji: '  🏂 сноуборд' }))?.emoji).toBe('🏂');
    expect(parseSummaryOutput(wrap({ title: 'X', summary: 'Y', emoji: '👨‍💻' }))?.emoji).toBe('👨‍💻');
    expect(parseSummaryOutput(wrap({ title: 'X', summary: 'Y', emoji: 'ok' }))?.emoji).toBeNull();
    expect(parseSummaryOutput(wrap({ title: 'X', summary: 'Y', emoji: 5 }))?.emoji).toBeNull();
    expect(parseSummaryOutput(JSON.stringify({ result: 'Вот ответ: {"title":"T","summary":"S","done":false} готово' }))).toMatchObject({ title: 'T' });
    expect(parseSummaryOutput(JSON.stringify({ is_error: true, result: '{"title":"T","summary":"S"}' }))).toBeNull();
    expect(parseSummaryOutput(JSON.stringify({ result: 'не json' }))).toBeNull();
    expect(parseSummaryOutput('total garbage')).toBeNull();
    expect(parseSummaryOutput(wrap({ title: '', summary: 'S' }))).toBeNull();
    const long = parseSummaryOutput(wrap({ title: 'а'.repeat(100), summary: 'б'.repeat(300), done: false }))!;
    expect(long.title.length).toBe(60);
    expect(long.summary.length).toBe(160);
  });

  it('prompt contains the first prompt and the dialog tail within the budget', () => {
    const entries = Array.from({ length: 50 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `msg${i} ${'x'.repeat(1000)}`, ts: null }));
    const prompt = buildPrompt('Первый запрос', entries, 5000);
    expect(prompt).toContain('Первый запрос');
    expect(prompt).toContain('msg49');
    expect(prompt).not.toContain('msg40 ');
    expect(prompt).toContain('"title"');
    expect(prompt).toContain('"emoji"');
    expect(prompt).toContain('выбирается один раз');
    expect(prompt).toContain('title начинается с этого номера');
    expect(buildPrompt('x', [], 5000, '🏂')).toContain('Сейчас у задачи эмодзи 🏂');
    expect(claudeArgs('sonnet').slice(0, 3)).toEqual(['-p', '--model', 'sonnet']);
    expect(claudeArgs(SUMMARY_MODELS.claude)).toEqual([
      '-p', '--model', 'haiku', '--setting-sources', '', '--settings', '{"disableAllHooks":true}', '--no-session-persistence', '--tools', '', '--strict-mcp-config',
      '--disable-slash-commands', '--output-format', 'json',
    ]);
  });
});

describe('summarizer config', () => {
  it('is on with the default models unless config.json says otherwise', () => {
    const defaults = { enabled: true, claudeModel: 'haiku', codexModel: 'gpt-6-luna', renameSession: true };
    expect(summarizerConfig({})).toEqual(defaults);
    expect(summarizerConfig({ summarizer: true })).toEqual(defaults);
    expect(summarizerConfig({ summarizer: {} })).toEqual(defaults);
    expect(summarizerConfig({ summarizer: false })).toEqual({ ...defaults, enabled: false });
    expect(summarizerConfig({ summarizer: { claudeModel: ' sonnet ', codexModel: 'gpt-own', renameSession: false } })).toEqual({ enabled: true, claudeModel: 'sonnet', codexModel: 'gpt-own', renameSession: false });
    expect(summarizerConfig({ summarizer: { claudeModel: 'x; rm -rf', codexModel: 7, renameSession: 'no' } })).toEqual(defaults);
  });
});

describe('summarizer queue', () => {
  const hook = (t: ReturnType<typeof setup>, event: string, id: string, path: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    t.req('POST', `/api/hooks/${event}`, { session_id: id, cwd: '/work/repo', transcript_path: path, hook_event_name: event, ...extra }, headers);
  const card = async (t: ReturnType<typeof setup>, id: string) => (await t.json<Card>('GET', `/api/cards/${id}`)).body;

  it('runs on Stop, fills title/summary and done, skips children and throttles', async () => {
    const runner = new FakeRunner();
    const t = setup({ summarizer: { runner, minIntervalMs: 80 } });
    const path = transcript([
      { type: 'user', text: 'Сделай канбан-доску для агентов' },
      { type: 'assistant', text: 'Готово, доска работает' },
    ]);
    await hook(t, 'SessionStart', 'p1', path);
    await hook(t, 'UserPromptSubmit', 'p1', path, { prompt: 'Сделай канбан-доску для агентов' });
    runner.outputs.push(wrap({ title: 'Канбан-доска агентов', summary: 'Доска готова и работает', emoji: '🗂️', done: true }));
    await hook(t, 'Stop', 'p1', path, { last_assistant_message: 'Готово' });
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(1);
    expect(runner.prompts[0]).toContain('Сделай канбан-доску для агентов');
    expect(runner.prompts[0]).toContain('[агент] Готово, доска работает');
    expect(runner.prompts[0]).toMatch(/\[агент\] Готово$/m);
    let c = await card(t, 'p1');
    expect(c).toMatchObject({ title: 'Канбан-доска агентов', emoji: '🗂️', titleSource: 'summary', summary: 'Доска готова и работает', summarySource: 'summary', stage: 'done', stageSource: 'summary', activity: 'idle', attention: null });

    appendFileSync(path, JSON.stringify({ type: 'user', message: { role: 'user', content: 'а еще тесты' } }) + '\n');
    await hook(t, 'UserPromptSubmit', 'p1', path, { prompt: 'а еще тесты' });
    expect((await card(t, 'p1')).stage).toBe('working');
    runner.outputs.push(wrap({ title: 'Канбан-доска агентов', summary: 'Пишет тесты', done: false }));
    await hook(t, 'PreToolUse', 'p1', path, { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'какие?' }] } });
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(1);
    await tick(120);
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(2);
    expect(runner.prompts[1]).toContain('Сейчас у задачи эмодзи 🗂️');
    c = await card(t, 'p1');
    expect(c).toMatchObject({ summary: 'Пишет тесты', emoji: '🗂️', stage: 'working', stageSource: 'auto' });

    await hook(t, 'SessionStart', 'c1', path, {}, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'review' });
    await hook(t, 'Stop', 'c1', path, {}, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'review' });
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(2);
  });

  it('skips when the agent set the summary recently, keeps agent title and survives garbage', async () => {
    const runner = new FakeRunner();
    const t = setup({ summarizer: { runner, minIntervalMs: 0 } });
    const path = transcript([{ type: 'user', text: 'задача' }]);
    await hook(t, 'SessionStart', 'p1', path);
    await t.json('PATCH', '/api/cards/self', { claudeSessionId: 'p1', summary: 'сам написал', title: 'Мое' });
    await hook(t, 'Stop', 'p1', path);
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(0);

    t.db.prepare('UPDATE sessions SET summary_at = ? WHERE id = ?').run(Date.now() - 11 * 60_000, 'p1');
    runner.outputs.push('garbage');
    await hook(t, 'Stop', 'p1', path);
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(1);
    expect(await card(t, 'p1')).toMatchObject({ summary: 'сам написал', title: 'Мое' });

    appendFileSync(path, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: 'ok' } }) + '\n');
    runner.outputs.push(wrap({ title: 'Авто', summary: 'авто саммари', emoji: '🤖', done: false }));
    await hook(t, 'Stop', 'p1', path);
    await t.services.summarizer.idle();
    expect(await card(t, 'p1')).toMatchObject({ summary: 'авто саммари', summarySource: 'summary', title: 'Мое', titleSource: 'agent' });

    await hook(t, 'Stop', 'p1', path);
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(2);
  });

  it('runs at most 2 in parallel and periodic picks running sessions with grown transcripts', async () => {
    const runner = new FakeRunner();
    let release: () => void = () => undefined;
    runner.gate = new Promise((r) => (release = r));
    const t = setup({ summarizer: { runner, minIntervalMs: 0, periodicMs: 0 } });
    for (const id of ['a', 'b', 'c']) {
      const path = transcript([{ type: 'user', text: `задача ${id}` }]);
      await hook(t, 'SessionStart', id, path);
      await hook(t, 'UserPromptSubmit', id, path, { prompt: `задача ${id}` });
      runner.outputs.push(wrap({ title: id, summary: id, done: false }));
    }
    await t.services.summarizer.periodic();
    await tick(10);
    expect(runner.active).toBe(2);
    release();
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(3);
    expect(runner.maxActive).toBe(2);
    await t.services.summarizer.periodic();
    await t.services.summarizer.idle();
    expect(runner.prompts).toHaveLength(3);
  });

  it('does nothing when disabled', async () => {
    const t = setup();
    expect(t.services.summarizer.enabled).toBe(false);
    const path = transcript([{ type: 'user', text: 'x' }]);
    await hook(t, 'SessionStart', 'p1', path);
    await hook(t, 'Stop', 'p1', path);
    await t.services.summarizer.idle();
    expect((await card(t, 'p1')).summary).toBeNull();
  });
});
