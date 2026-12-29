import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { LaunchOptions, LaunchResult } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { SHELL, agentCommand, shq } from './launch.js';
import { launchConfig } from './config.js';

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'agc-home-'));
  mkdirSync(join(home, 'projects', 'app'), { recursive: true });
  mkdirSync(join(home, 'projects', 'shop'), { recursive: true });
  const codexHome = join(home, '.codex');
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, 'config.toml'), 'model = "gpt-b"\nmodel_reasoning_effort = "medium"\n');
  writeFileSync(
    join(codexHome, 'models_cache.json'),
    JSON.stringify({ models: [{ slug: 'gpt-a', display_name: 'GPT A', visibility: 'list' }, { slug: 'gpt-hidden', visibility: 'hide' }, { slug: 'gpt-b', display_name: 'GPT B', visibility: 'list' }] }),
  );
  return { home, codexHome };
}

describe('launch', () => {
  it.each([['claude', '/'], ['codex', '$']])('gives %s one ordered auto-run sequence only on request', async (agent, prefix) => {
    const t = setup(fakeHome());
    const launch = (autoRun?: unknown, prompt = 'Проверь фильтры') => t.json<LaunchResult>('POST', '/api/launch', { cwd: '~', agent, prompt, autoRun });
    const normal = await launch();
    expect(normal.status).toBe(200);
    expect(normal.body.command).not.toContain('ag-review');
    expect((await launch(false)).body.command).toBe(normal.body.command);
    expect((await launch('true')).status).toBe(400);
    expect((await launch(true, '  ')).status).toBe(400);
    const result = await launch(true);
    expect(result.status).toBe(200);
    const command = result.body.command;
    expect(command).toContain('Проверь фильтры');
    expect(command.match(/ag-review/g)).toHaveLength(1);
    const start = command.indexOf('1. Протестируй');
    const review = command.indexOf(prefix + 'ag-review --auto');
    const repeat = command.indexOf('3. Только если при разборе ревью изменились файлы задачи');
    expect(start).toBeGreaterThan(0);
    expect(review).toBeGreaterThan(start);
    expect(repeat).toBeGreaterThan(review);
    expect(t.agterm.created.at(-1)?.command).toBe(command);
  });

  it('quotes commands so the shell gets the exact argv', () => {
    expect(shq(`it's`)).toBe(`'it'\\''s'`);
    const cmd = agentCommand('claude', 'claude-opus-5-6', 'high', `сделай 'это' && rm -rf $HOME`);
    expect(cmd.startsWith(SHELL)).toBe(true);
    const inner = execFileSync('/bin/sh', ['-c', `printf '%s' ${cmd.slice(SHELL.length)}`], { encoding: 'utf8' });
    expect(inner).toBe(`claude --model 'claude-opus-5-6' --effort 'high' -- 'сделай '\\''это'\\'' && rm -rf $HOME'`);
    const argv = execFileSync('/bin/sh', ['-c', `set -- ${inner.replace(/^claude /, '')}; for a in "$@"; do printf '%s\\n' "$a"; done`], { encoding: 'utf8' });
    expect(argv.trim().split('\n')).toEqual(['--model', 'claude-opus-5-6', '--effort', 'high', '--', `сделай 'это' && rm -rf $HOME`]);
    expect(agentCommand('codex', 'gpt-b', 'xhigh', null)).toContain(`codex -m '\\''gpt-b'\\'' -c '\\''model_reasoning_effort="xhigh"'\\''`);
  });

  it('starts the agent with the defaults of its CLI when no model and no effort are given', () => {
    const inner = (cmd: string) => execFileSync('/bin/sh', ['-c', `printf '%s' ${cmd.slice(SHELL.length)}`], { encoding: 'utf8' });
    expect(inner(agentCommand('claude', null, null, null))).toBe('claude');
    expect(inner(agentCommand('claude', null, null, 'привет'))).toBe(`claude -- 'привет'`);
    expect(inner(agentCommand('codex', null, null, null))).toBe('codex');
    expect(inner(agentCommand('claude', 'claude-opus-5-6', null, null))).toBe(`claude --model 'claude-opus-5-6'`);
    expect(inner(agentCommand('claude', null, 'low', null))).toBe(`claude --effort 'low'`);
    expect(inner(agentCommand('codex', null, 'low', null))).toBe(`codex -c 'model_reasoning_effort="low"'`);
  });

  it('serves options with defaults, recent dirs and codex models from its config', async () => {
    const { home, codexHome } = fakeHome();
    mkdirSync(join(home, 'git', 'shop-api'), { recursive: true });
    const t = setup({ home, codexHome, launch: { cwd: '~/projects/app', dirs: ['~/git/shop-api', '~/git/missing', '~/projects/shop', 'relative'] } });
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: join(home, 'projects', 'shop'), hook_event_name: 'SessionStart' });
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 's2', cwd: '/definitely/missing', hook_event_name: 'SessionStart' });
    const { body } = await t.json<LaunchOptions>('GET', '/api/launch/options');
    expect(body.defaults).toEqual({ cwd: '~/projects/app', agent: 'claude', model: null, effort: null });
    expect(body.agents.claude).toMatchObject({ model: null, effort: 'high', cliDefault: true });
    expect(body.dirs).toEqual(['~/projects/app', '~/git/shop-api', '~/projects/shop']);
    expect(body.agents.claude.models.filter((m) => m.id.startsWith('claude-opus-'))).toEqual([{ id: 'claude-opus-5-6', label: 'Opus 5.6' }]);
    expect(body.agents.claude.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(body.agents.codex).toMatchObject({ model: null, effort: 'medium', cliDefault: true });
    expect(body.agents.codex.models.map((m) => m.id)).toEqual(['gpt-b', 'gpt-a']);
  });

  it('suggests only git repos among recent session dirs', async () => {
    const { home, codexHome } = fakeHome();
    mkdirSync(join(home, 'git', 'repo', '.git'), { recursive: true });
    mkdirSync(join(home, 'git', 'wt'), { recursive: true });
    writeFileSync(join(home, 'git', 'wt', '.git'), 'gitdir: ../repo/.git/worktrees/wt');
    mkdirSync(join(home, 'notes', 'scratch'), { recursive: true });
    const t = setup({ home, codexHome, launch: { cwd: '~/projects/app' } });
    for (const [id, cwd] of [['s1', join(home, 'git', 'repo')], ['s2', join(home, 'git', 'wt')], ['s3', join(home, 'notes', 'scratch')]]) {
      await t.json('POST', '/api/hooks/SessionStart', { session_id: id, cwd, hook_event_name: 'SessionStart' });
    }
    const { body } = await t.json<LaunchOptions>('GET', '/api/launch/options');
    expect(body.dirs.slice(1).sort()).toEqual(['~/git/repo', '~/git/wt']);
  });

  it('parses the launch section of config.json and keeps old launchDirs', () => {
    expect(
      launchConfig({
        launchDirs: ['~/old', 5],
        launch: { cwd: ' ~/work ', dirs: ['~/a', ''], pickRoots: ['~/git'], agent: 'gemini', claude: { model: 'claude-sonnet-5-5', effort: 'max' }, codex: 'x' },
      }),
    ).toEqual({ cwd: '~/work', masterCwd: null, dirs: ['~/a', '~/old'], pickRoots: ['~/git'], agent: null, claude: { model: 'claude-sonnet-5-5', effort: 'max', models: [] }, codex: { model: null, effort: null, models: [] }, kilo: { model: null, effort: null, models: [], enabled: false } });
    expect(launchConfig({ launch: { kilo: { enabled: true } } }).kilo?.enabled).toBe(true);
    expect(launchConfig({ launch: { kilo: { enabled: 'yes' } } }).kilo?.enabled).toBe(false);
    expect(launchConfig({ launch: { claude: { models: ['claude-a', { id: 'claude-b', label: 'B' }, { label: 'no id' }, 'claude-a', 7] } } }).claude?.models).toEqual([
      { id: 'claude-a', label: 'claude-a' },
      { id: 'claude-b', label: 'B' },
    ]);
    expect(launchConfig({ launch: [] })).toMatchObject({ cwd: null, dirs: [], pickRoots: [], agent: null });
  });

  it('falls back to neutral defaults without config', async () => {
    const { home, codexHome } = fakeHome();
    const t = setup({ home, codexHome });
    const { body } = await t.json<LaunchOptions>('GET', '/api/launch/options');
    expect(body.defaults).toEqual({ cwd: '~', agent: 'claude', model: null, effort: null });
    expect(body.dirs[0]).toBe('~');
    expect(body.pickRoots).toEqual(['~']);
  });

  it('takes default agent, model and effort from config', async () => {
    const { home, codexHome } = fakeHome();
    const opts = async (launch: Parameters<typeof setup>[0]['launch']) =>
      (await setup({ home, codexHome, launch }).json<LaunchOptions>('GET', '/api/launch/options')).body;

    let o = await opts({ cwd: '~/missing', claude: { model: 'claude-sonnet-5-5', effort: 'xhigh' } });
    expect(o.defaults).toEqual({ cwd: '~', agent: 'claude', model: 'claude-sonnet-5-5', effort: 'xhigh' });
    expect(o.agents.claude).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'xhigh' });

    o = await opts({ claude: { model: 'claude-next', effort: 'turbo' } });
    expect(o.agents.claude).toMatchObject({ model: 'claude-next', effort: 'high' });
    expect(o.agents.claude.models[0].id).toBe('claude-next');

    o = await opts({ agent: 'codex', codex: { model: 'gpt-a', effort: 'xhigh' } });
    expect(o.defaults).toMatchObject({ agent: 'codex', model: 'gpt-a', effort: 'xhigh' });
    expect(o.agents.codex.models[0].id).toBe('gpt-a');

    o = await opts({ claude: { model: 'x; rm -rf' } });
    expect(o.defaults.model).toBeNull();

    o = await opts({ agent: 'codex' });
    expect(o.defaults).toMatchObject({ agent: 'codex', model: null, effort: null });

    o = await opts({ claude: { effort: 'low' } });
    expect(o.defaults).toMatchObject({ model: null, effort: null });
    expect(o.agents.claude).toMatchObject({ model: null, effort: 'low' });
  });

  it('replaces model lists from config', async () => {
    const { home, codexHome } = fakeHome();
    const opts = async (launch: Parameters<typeof setup>[0]['launch']) =>
      (await setup({ home, codexHome, launch }).json<LaunchOptions>('GET', '/api/launch/options')).body;

    let o = await opts({ claude: { models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet' }, { id: 'bad id', label: 'x' }, { id: 'claude-haiku-5-5', label: 'Haiku' }] } });
    expect(o.agents.claude.models.map((m) => m.id)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(o.defaults.model).toBeNull();

    o = await opts({ claude: { model: 'claude-haiku-5-5', models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet' }, { id: 'claude-haiku-5-5', label: 'Haiku' }] } });
    expect(o.defaults.model).toBe('claude-haiku-5-5');

    o = await opts({ codex: { models: [{ id: 'gpt-z', label: 'Z' }] } });
    expect(o.agents.codex.models.map((m) => m.id)).toEqual(['gpt-b', 'gpt-z']);
  });

  it('validates and creates an agterm session', async () => {
    const { home, codexHome } = fakeHome();
    const t = setup({ home, codexHome });
    const ok = { cwd: '~/projects/app', agent: 'claude', model: 'claude-opus-5-6', effort: 'high' };
    const bad = async (b: unknown) => (await t.json('POST', '/api/launch', b)).status;
    expect(await bad({ ...ok, agent: 'gemini' })).toBe(400);
    expect(await bad({ ...ok, model: 'x; rm' })).toBe(400);
    expect(await bad({ ...ok, effort: 'max', agent: 'codex', model: 'gpt-b' })).toBe(400);
    expect(await bad({ ...ok, cwd: '~/nope' })).toBe(400);
    expect(await bad({ ...ok, cwd: 'relative/dir' })).toBe(400);
    expect(await bad({ ...ok, name: 'x'.repeat(41) })).toBe(400);
    expect(t.agterm.created).toEqual([]);

    const r = await t.json<LaunchResult>('POST', '/api/launch', { ...ok, prompt: '  привет  ' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ agtermSessionId: 'NEW-1', cwd: '~/projects/app', name: 'cc app', agent: 'claude' });
    expect(t.agterm.created[0]).toMatchObject({ cwd: join(home, 'projects', 'app'), name: 'cc app' });
    expect(t.agterm.created[0].command).toContain(`-- '\\''привет'\\''`);

    const c = await t.json<LaunchResult>('POST', '/api/launch', { cwd: join(home, 'projects', 'shop'), agent: 'codex', model: 'gpt-a', effort: 'low', name: 'shop review' });
    expect(c.body).toMatchObject({ name: 'shop review', cwd: '~/projects/shop' });
    expect(t.agterm.created[1].command).toContain('codex -m');

    // No model: the CLI default. An effort that came without a model is still passed.
    const plain = await t.json<LaunchResult>('POST', '/api/launch', { cwd: '~/projects/app', agent: 'claude' });
    expect(plain.body).toMatchObject({ agent: 'claude', model: null, effort: null });
    expect(t.agterm.created[2].command).toContain(`'claude'`);
    const plainCodex = await t.json<LaunchResult>('POST', '/api/launch', { cwd: '~/projects/app', agent: 'codex', model: null });
    expect(plainCodex.body).toMatchObject({ agent: 'codex', model: null, effort: null });
    expect(t.agterm.created[3].command).toContain(`'codex'`);
    const onlyEffort = await t.json<LaunchResult>('POST', '/api/launch', { cwd: '~/projects/app', agent: 'claude', effort: 'low' });
    expect(onlyEffort.body).toMatchObject({ model: null, effort: 'low' });
    expect(t.agterm.created[4].command).toContain('claude --effort');
    expect(await bad({ cwd: '~/projects/app', agent: 'claude', effort: 'turbo' })).toBe(400);

    t.agterm.running = false;
    expect(await bad(ok)).toBe(409);
  });

  it('keeps kilo off by default, reads its models from kilo.jsonc and launches it without effort when enabled', async () => {
    const { home, codexHome } = fakeHome();
    mkdirSync(join(home, '.config', 'kilo'), { recursive: true });
    writeFileSync(
      join(home, '.config', 'kilo', 'kilo.jsonc'),
      `{
  // comment with "quotes" and a url-like https://x
  "model": "prov/DeepSeek-V4-Flash",
  "provider": {
    "prov": {
      "options": { "baseURL": "https://proxy.example" },
      "models": {
        "Qwen3.6-35B-A3B-FP8": { "name": "Qwen3.6-35B-A3B-FP8" },
        "DeepSeek-V4-Flash": { "name": "DeepSeek-V4-Flash", },
      },
    },
  },
}`,
    );
    const opts = async (launch: Parameters<typeof setup>[0]['launch']) =>
      (await setup({ home, codexHome, launch }).json<LaunchOptions>('GET', '/api/launch/options')).body;

    let o = await opts({ agent: 'kilo' });
    expect(o.agents.kilo).toEqual({ models: [], efforts: [], model: null, effort: null, cliDefault: false });
    expect(o.defaults.agent).toBe('claude');
    const off = setup({ home, codexHome });
    expect((await off.json('POST', '/api/launch', { cwd: '~/projects/shop', agent: 'kilo', model: 'prov/Qwen3.6-35B-A3B-FP8' })).status).toBe(400);
    expect(off.agterm.created).toEqual([]);

    o = await opts({ kilo: { enabled: true } });
    expect(o.agents.kilo).toEqual({
      models: [
        { id: 'prov/DeepSeek-V4-Flash', label: 'DeepSeek-V4-Flash' },
        { id: 'prov/Qwen3.6-35B-A3B-FP8', label: 'Qwen3.6-35B-A3B-FP8' },
      ],
      efforts: [],
      model: 'prov/DeepSeek-V4-Flash',
      effort: null,
      cliDefault: false,
    });
    expect(o.defaults.agent).toBe('claude');

    o = await opts({ agent: 'kilo', kilo: { enabled: true, model: 'prov/Qwen3.6-35B-A3B-FP8', models: [{ id: 'prov/DeepSeek-V4-Flash', label: 'DeepSeek' }, { id: 'prov/Qwen3.6-35B-A3B-FP8', label: 'Qwen' }] } });
    expect(o.defaults).toMatchObject({ agent: 'kilo', model: 'prov/Qwen3.6-35B-A3B-FP8', effort: null });
    expect(o.agents.kilo.models.map((m) => m.label)).toEqual(['Qwen', 'DeepSeek']);

    const t = setup({ home, codexHome, launch: { kilo: { enabled: true } } });
    const r = await t.json<LaunchResult>('POST', '/api/launch', { cwd: '~/projects/shop', agent: 'kilo', model: 'prov/Qwen3.6-35B-A3B-FP8', effort: 'high', prompt: 'привет' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ agent: 'kilo', effort: null, name: 'kilo shop' });
    expect(t.agterm.created[0].command).toContain(`kilo -m '\\''prov/Qwen3.6-35B-A3B-FP8'\\'' --prompt '\\''привет'\\''`);
    expect(t.agterm.created[0].command).not.toContain('effort');
    expect((await t.json('POST', '/api/launch', { cwd: '~/projects/shop', agent: 'kilo', model: 'a/b;rm' })).status).toBe(400);
  });

  it('opens the folder picker from an allowed root and returns a ~ path', async () => {
    const { home, codexHome } = fakeHome();
    mkdirSync(join(home, 'git', 'shop-web'), { recursive: true });
    const calls: string[] = [];
    let answer: string | null = join(home, 'git', 'shop-web') + '/';
    let release: () => void = () => undefined;
    let gate: Promise<void> | null = null;
    const picker = async (start: string) => {
      calls.push(start);
      if (gate) await gate;
      return answer;
    };
    const t = setup({ home, codexHome, picker, launch: { pickRoots: ['~/projects', '~/git', '~/nope'] } });
    expect((await t.json<LaunchOptions>('GET', '/api/launch/options')).body.pickRoots).toEqual(['~/projects', '~/git']);
    expect((await t.json('POST', '/api/launch/pick', { root: '/etc' })).status).toBe(400);
    expect((await t.json('POST', '/api/launch/pick', {})).status).toBe(400);
    const r = await t.json('POST', '/api/launch/pick', { root: '~/git' });
    expect(r.body).toEqual({ path: '~/git/shop-web' });
    expect(calls).toEqual([join(home, 'git')]);

    gate = new Promise((res) => (release = res));
    const first = t.json('POST', '/api/launch/pick', { root: '~/projects' });
    await new Promise((res) => setTimeout(res, 10));
    expect((await t.json('POST', '/api/launch/pick', { root: '~/git' })).status).toBe(409);
    answer = null;
    release();
    expect((await first).body).toEqual({ path: null });
  });
});

describe('master working directory', () => {
  it('selects a board project before opening a session, preserving the task and dropping the master column binding', async () => {
    const calls: string[] = [];
    const t = setup({
      ...fakeHome(),
      launch: { cwd: '~/projects/app' },
      homeBoard: { start: true, title: null, columns: [{ name: 'Inbox', cwd: '~/projects/app' }, { name: 'Storefront', cwd: '~/projects/shop' }] },
      summarizer: { runner: { async run(input, cli) {
        calls.push(cli);
        expect(input).toContain('Storefront');
        expect(input).toContain('~/projects/shop');
        return JSON.stringify({ result: '1' });
      } } },
    });
    const columnId = t.services.home.columns()[0].id;
    const result = await t.json<LaunchResult>('POST', '/api/launch', { cwd: '~/projects/app', agent: 'codex', columnId, prompt: 'Fix Storefront login' });
    expect(result.body).toMatchObject({ routedFrom: '~/projects/app', cwd: '~/projects/shop', agent: 'codex' });
    expect(t.agterm.created[0].cwd).toBe(join(t.services.launcher.homeDir, 'projects/shop'));
    expect(t.agterm.created[0].command).toContain('Fix Storefront login');
    expect(t.services.db.prepare('SELECT * FROM home_column_pending').all()).toHaveLength(0);
    expect(calls).toEqual(['codex']);
  });

  it('respects a custom master, other folders, blank launches and child sessions', async () => {
    const calls: string[] = [];
    const t = setup({
      ...fakeHome(),
      launch: { masterCwd: '~/projects/app', dirs: ['~/projects/shop'], kilo: { enabled: true } },
      summarizer: { runner: { async run(_, cli) { calls.push(cli); return '{"result":"1"}'; } } },
    });
    const options = t.services.launcher.options();
    expect(options.defaults.cwd).toBe('~');
    expect(options.dirs).toContain('~/projects/app');
    const task = { cwd: '~/projects/app', agent: 'claude', prompt: 'Test shop' };
    const start = t.services.launcher.start.bind(t.services.launcher);
    expect((await start({ ...task, cwd: '~' })).cwd).toBe('~');
    expect((await start({ ...task, prompt: '' })).cwd).toBe(task.cwd);
    expect((await start(task, { env: { AGC_PARENT_SESSION: 'parent' } })).cwd).toBe(task.cwd);
    expect((await start(task, { env: { AGC_ISSUE: 'ABC-1' } })).cwd).toBe(task.cwd);
    expect((await start({ ...task, agent: 'kilo', model: 'local/agent' })).cwd).toBe(task.cwd);
    expect(calls).toHaveLength(0);
    expect((await start(task)).cwd).toBe('~/projects/shop');
    expect(calls).toEqual(['claude']);
  });

  it('never runs a model-provided path or changes folders on uncertainty, errors or opt-out', async () => {
    const calls: string[] = [];
    for (const answer of ['0', '/tmp', '99', '1; echo unsafe', 'error', 'disabled']) {
      const t = setup({
        ...fakeHome(),
        launch: launchConfig({ launch: { masterCwd: answer === 'disabled' ? false : '~', dirs: ['~/projects/shop'] } }),
        summarizer: { runner: { async run() {
          calls.push(answer);
          if (answer === 'error') throw new Error('offline');
          return JSON.stringify({ result: answer });
        } } },
      });
      const result = await t.services.launcher.launch({ cwd: '~', agent: 'claude', prompt: 'General task' });
      expect(result.cwd).toBe('~');
      expect(result.routedFrom).toBeUndefined();
    }
    expect(calls).not.toContain('disabled');
  });
});
