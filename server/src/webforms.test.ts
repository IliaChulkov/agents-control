import { describe, expect, it } from 'vitest';
import type { LaunchAgentOptions, LaunchOptions } from '../../shared/types.js';
import { CLI_DEFAULT, backlogMessage, commandPreview, defaultEffort, defaultModel, initialChoice, launchChoice, matchesLaunch, modelChips, needsEffort, templateChoice } from '../../web/src/launchModel.ts';
import { boardPaths, scopeOf, SHORTCUTS, visibleShortcuts } from '../../web/src/shortcuts.ts';

it.each([undefined, true, false])('keeps navigation and shortcuts consistent for home.start=%s', (start) => {
  const paths = boardPaths(start);
  expect(paths).toEqual(start === false ? { stages: '/', projects: '/projects' } : { stages: '/board', projects: '/' });
  expect(scopeOf(paths.projects, start)).toBe('home');
  expect(scopeOf(paths.stages, start)).toBe('board');
  expect(scopeOf('/projects', start)).toBe('home');
  expect(scopeOf('/board', start)).toBe('board');
});

const MODELS = [
  { id: 'claude-opus-5-6', label: 'Opus 5.6' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
];
const claude = (model: string | null, effort = 'high'): LaunchAgentOptions => ({ models: MODELS, efforts: ['low', 'medium', 'high'], model, effort, cliDefault: true });
const kilo: LaunchAgentOptions = { models: [{ id: 'prov/a', label: 'A' }], efforts: [], model: null, effort: null, cliDefault: false };
const options = (c: LaunchAgentOptions): LaunchOptions => ({
  dirs: ['~'],
  defaults: { cwd: '~', agent: 'claude', model: c.model, effort: c.model ? c.effort : null },
  agents: { claude: c, codex: { ...claude(null), models: [] }, kilo },
  agterm: true,
  pickRoots: ['~'],
  templates: [],
});

it('opens a pending Claude trust dialog without waiting for SessionStart', () => {
  const launch = { tab: 'target', agent: 'claude' } as const;
  const pane = { id: 'agterm:target:left', agtermSessionId: 'target', dialog: null };
  const dialog = { text: 'Trust this folder?', options: ['No, exit', 'Yes, I trust this folder'], selected: 0, numbered: false };
  expect(matchesLaunch(pane, launch)).toBe(false);
  expect(matchesLaunch({ ...pane, dialog }, launch)).toBe(true);
  expect(matchesLaunch({ ...pane, dialog, agtermSessionId: 'other' }, launch)).toBe(false);
  expect(matchesLaunch({ ...pane, id: 'real-session' }, launch)).toBe(true);
  expect(matchesLaunch(pane, { ...launch, agent: 'codex' })).toBe(true);
});

it('keeps the backlog task when applying launch instructions, including empty and identical templates', () => {
  expect(backlogMessage('Title', 'Task', 'Check tests')).toEqual({ message: 'Task\n\nCheck tests', extra: 'Check tests' });
  expect(backlogMessage('Title', 'Task', '  ').message).toBe('Task');
  expect(backlogMessage('Title', 'Task', 'Task').message).toBe('Task');
  expect(backlogMessage('Title', '', 'Check tests').message).toBe('Title\n\nCheck tests');
});

describe('launch form: model choice', () => {
  it('opens each agent preset with its own model and effort without changing the default', () => {
    const opts = options(claude('claude-opus-5-6'));
    opts.agents.codex = { ...opts.agents.codex!, model: 'gpt-6.3-astra', effort: 'high' };
    const opus = { agent: 'claude', model: 'claude-opus-5-6', effort: 'high' };
    const astra = { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' };
    expect(initialChoice(null, 'codex').agent).toBe('codex');
    expect(initialChoice(opts, 'codex')).toEqual(astra);
    expect(initialChoice(opts)).toEqual(opus);
    opts.defaults = { cwd: '~', agent: 'codex', model: astra.model, effort: astra.effort };
    expect(initialChoice(opts, 'claude')).toEqual(opus);
    expect(initialChoice(opts, 'quick')).toEqual({ agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' });
    expect(initialChoice(opts)).toEqual(astra);
    expect(initialChoice(options(claude(null)), 'codex').model).toBe(CLI_DEFAULT);
  });

  it('starts with the CLI default unless config.json names a model', () => {
    expect(defaultModel(claude(null))).toBe(CLI_DEFAULT);
    expect(defaultModel(claude('claude-sonnet-5-5'))).toBe('claude-sonnet-5-5');
    expect(defaultModel(kilo)).toBe('prov/a');
    expect(defaultModel(undefined)).toBe('');
    expect(defaultEffort(claude(null, 'medium'))).toBe('medium');
    expect(defaultEffort(claude(null, 'turbo'))).toBe('low');
    expect(defaultEffort(kilo)).toBe('');
  });

  it('puts the CLI default first in the model row of claude and codex, not of kilo', () => {
    expect(modelChips('claude', claude(null)).map((c) => c.id)).toEqual([CLI_DEFAULT, 'claude-opus-5-6', 'claude-sonnet-5-5']);
    expect(modelChips('codex', { models: [], cliDefault: true }).map((c) => c.id)).toEqual([CLI_DEFAULT]);
    expect(modelChips('kilo', kilo).map((c) => c.id)).toEqual(['prov/a']);
    expect(modelChips('claude', claude(null))[2].title).toBe('claude-sonnet-5-5, ⌥S');
  });

  it('sends no model and no effort for the CLI default and shows the bare command', () => {
    const opts = options(claude(null));
    expect(launchChoice(opts, 'claude', CLI_DEFAULT, 'high')).toEqual({});
    expect(needsEffort(opts, 'claude', CLI_DEFAULT)).toBe(false);
    expect(commandPreview('claude', CLI_DEFAULT, 'high')).toBe('claude');
    expect(commandPreview('codex', CLI_DEFAULT, '')).toBe('codex');
    expect(launchChoice(opts, 'claude', 'claude-opus-5-6', 'low')).toEqual({ model: 'claude-opus-5-6', effort: 'low' });
    expect(needsEffort(opts, 'claude', 'claude-opus-5-6')).toBe(true);
    expect(commandPreview('claude', 'claude-opus-5-6', 'low')).toBe('claude --model claude-opus-5-6 --effort low');
    expect(launchChoice(opts, 'kilo', 'prov/a', '')).toEqual({ model: 'prov/a' });
    expect(commandPreview('kilo', 'prov/a', '')).toBe('kilo -m prov/a');
  });

  it('applies templates saved before and after the CLI default appeared', () => {
    const o = claude(null);
    const current = { model: CLI_DEFAULT, effort: 'high' };
    // Saved by an older version: always a model and an effort.
    expect(templateChoice({ agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' }, o, false, current)).toEqual({ model: 'claude-sonnet-5-5', effort: 'medium' });
    // Its model is gone from the list: the form keeps its choice, after an agent switch it takes the agent default.
    expect(templateChoice({ agent: 'claude', model: 'claude-old', effort: 'medium' }, o, false, { model: 'claude-opus-5-6', effort: 'low' })).toEqual({ model: 'claude-opus-5-6', effort: 'medium' });
    expect(templateChoice({ agent: 'claude', model: 'claude-old', effort: null }, o, true, current)).toEqual({ model: CLI_DEFAULT, effort: 'high' });
    // Saved with the CLI default: no model.
    expect(templateChoice({ agent: 'claude', model: null, effort: null }, o, false, { model: 'claude-opus-5-6', effort: 'low' })).toEqual({ model: CLI_DEFAULT, effort: 'low' });
    // Kilo has no CLI default.
    expect(templateChoice({ agent: 'kilo', model: null, effort: null }, kilo, true, current)).toEqual({ model: 'prov/a', effort: '' });
  });
});

describe('shortcuts help', () => {
  const texts = (on: { youtrack: boolean; kb: boolean }) => visibleShortcuts(on).flatMap((g) => g.rows.map(([keys, text]) => `${g.scope}: ${keys} ${text}`));

  it('hides the YouTrack board and the knowledge base rows unless config.json turns them on', () => {
    const off = visibleShortcuts({ youtrack: false, kb: false });
    expect(off.some((g) => g.scope === 'yt')).toBe(false);
    expect(texts({ youtrack: false, kb: false }).filter((r) => /YouTrack|KB/.test(r))).toEqual([]);
    expect(off.find((g) => g.scope === 'card')!.rows.some(([keys]) => keys === 'B')).toBe(false);

    const on = visibleShortcuts({ youtrack: true, kb: true });
    expect(on).toHaveLength(SHORTCUTS.length);
    expect(on.some((g) => g.scope === 'yt')).toBe(true);
    expect(on.find((g) => g.scope === 'card')!.rows.some(([keys]) => keys === 'B')).toBe(true);
    expect(texts({ youtrack: true, kb: false }).some((r) => r.includes('YouTrack'))).toBe(true);
  });

  it('shows the Winc shortcut only when available on the card', () => {
    const card = (winc: boolean) => visibleShortcuts({ winc }).find((g) => g.scope === 'card')!.rows;
    expect(card(false).some(([, text]) => text.includes('Winc'))).toBe(false);
    expect(card(true).find(([, text]) => text.includes('Winc'))?.[0]).toMatch(/^V .+ V$/);
  });

  it('names no editor', () => {
    expect(texts({ youtrack: true, kb: true }).filter((r) => /IDEA/.test(r))).toEqual([]);
  });
});
