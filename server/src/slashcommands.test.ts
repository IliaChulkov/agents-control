import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SlashCommand } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { argumentFlags, argumentHint, listSlashCommands, parseFrontmatter } from './slashcommands.js';

function write(path: string, text: string) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

describe('slash commands', () => {
  it('parses quoted, plain and block frontmatter values', () => {
    expect(parseFrontmatter('---\nname: a\ndescription: "Двойные: кавычки"\n---\nbody')).toEqual({ name: 'a', description: 'Двойные: кавычки' });
    expect(parseFrontmatter('---\ndescription: >\n  первая\n  вторая\nuser-invocable: false\n---')).toEqual({ description: 'первая вторая', 'user-invocable': 'false' });
    expect(parseFrontmatter('no frontmatter')).toEqual({});
  });

  it('reads the argument hint from frontmatter or from the description, flags get notes from the body', () => {
    expect(argumentHint({ 'argument-hint': '[file]' }, 'x', '')).toBe('[file]');
    expect(argumentHint({}, 'ag-review', 'Ревью. Запускается как `/ag-review [--codex] [--to <session>]`. Дальше')).toBe('[--codex] [--to <session>]');
    expect(argumentHint({}, 'ag-review', 'Без шаблона, только `/ag-review`')).toBeUndefined();
    const body = '---\ndescription: x\n---\n## Аргументы\n- `--claude` (по умолчанию) — отдельный `claude -p`.\n- `--branch [base]` — ветка.\n- `--other` — не из шаблона.\n';
    expect(argumentFlags('[--claude | --codex] [--branch [base]] [--max N] [--to <s>]', body)).toEqual([
      { flag: '--claude', usage: '--claude', description: 'По умолчанию. Отдельный claude -p.', group: 0 },
      { flag: '--codex', usage: '--codex', description: '', group: 0 },
      { flag: '--branch', usage: '--branch [base]', description: 'Ветка.' },
      { flag: '--max', usage: '--max N', description: '' },
      { flag: '--to', usage: '--to <s>', description: '' },
    ]);
    expect(argumentFlags('[range | since <ref>]', body)).toEqual([]);
  });

  it('collects skills, commands, plugins and built-ins, user wins over project, disabled plugins are skipped', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-cmd-home-'));
    const proj = mkdtempSync(join(tmpdir(), 'agc-cmd-proj-'));
    write(join(home, '.claude/skills/ag-review/SKILL.md'), '---\nname: ag-review\ndescription: Внешнее ревью\n---\n# x');
    write(join(home, '.claude/skills/shared/SKILL.md'), '---\ndescription: user version\n---');
    write(join(home, '.claude/skills/hidden/SKILL.md'), '---\ndescription: no\nuser-invocable: false\n---');
    write(join(home, '.claude/commands/team/ship.md'), '# Выпустить релиз\nшаги');
    write(join(proj, '.claude/skills/shared/SKILL.md'), '---\ndescription: project version\n---');
    const plug = join(home, 'plug/tools');
    write(join(plug, 'skills/cloud/SKILL.md'), '---\nname: cloud\ndescription: Облачные агенты\n---');
    write(join(plug, 'commands/help.md'), '---\ndescription: Справка плагина\n---');
    const stale = join(home, 'cache/figma/1.0.0');
    mkdirSync(stale, { recursive: true });
    write(join(home, 'cache/figma/2.0.0/skills/figma-use/SKILL.md'), '---\ndescription: Фигма\n---');
    const hooksOnly = join(home, 'cache/hooky/2.0.0');
    write(join(hooksOnly, 'hooks/hooks.json'), '{}');
    write(join(home, 'cache/hooky/1.0.0/skills/old/SKILL.md'), '---\ndescription: старая версия\n---');
    const off = join(home, 'plug/off');
    write(join(off, 'skills/nope/SKILL.md'), '---\ndescription: выключен\n---');
    const local = join(home, 'plug/local');
    write(join(local, 'skills/mine/SKILL.md'), '---\ndescription: выключен в проекте\n---');
    write(join(home, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'off@x': false, 'local@x': true } }));
    write(join(proj, '.claude/settings.local.json'), JSON.stringify({ enabledPlugins: { 'local@x': false } }));
    write(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'tools@tools': [{ installPath: plug }], 'figma@x': [{ installPath: stale }], 'hooky@x': [{ installPath: hooksOnly }], 'off@x': [{ installPath: off }], 'local@x': [{ installPath: local }] } }));

    const list = await listSlashCommands(home, [proj, proj, null]);
    const by = Object.fromEntries(list.map((c) => [c.name, c]));
    expect(by['ag-review']).toMatchObject({ source: 'skill', description: 'Внешнее ревью', origin: null });
    expect(by['ag-review'].hint).toBeUndefined();
    expect(by['compact']).toMatchObject({ hint: '[что сохранить]' });
    expect(by['shared']).toMatchObject({ description: 'user version', origin: null });
    expect(by['hidden']).toBeUndefined();
    expect(by['team:ship']).toBeUndefined();
    expect(by['ship']).toMatchObject({ source: 'command', description: '(team) Выпустить релиз' });
    expect(by['tools:cloud']).toMatchObject({ source: 'plugin', origin: 'tools' });
    expect(by['tools:help']).toMatchObject({ description: 'Справка плагина' });
    expect(by['figma:figma-use']).toMatchObject({ source: 'plugin', description: 'Фигма' });
    expect(by['hooky:old']).toBeUndefined();
    expect(by['off:nope']).toBeUndefined();
    expect(by['local:mine']).toBeUndefined();
    expect(by['compact']).toMatchObject({ source: 'builtin' });
    expect(list.map((c) => c.name)).toEqual([...list.map((c) => c.name)].sort((a, b) => a.localeCompare(b)));
  });

  it('serves the list for a session by id', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-cmd-home-'));
    write(join(home, '.claude/skills/make-plan/SKILL.md'), '---\ndescription: План\n---');
    const t = setup({ home });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: '/work/repo', transcript_path: '/nonexistent/s1.jsonl', hook_event_name: 'SessionStart', source: 'startup' });
    const res = await t.json<SlashCommand[]>('GET', '/api/sessions/s1/commands');
    expect(res.status).toBe(200);
    expect(res.body.find((c) => c.name === 'make-plan')).toMatchObject({ description: 'План' });
    expect((await t.json('GET', '/api/sessions/nope/commands')).status).toBe(404);
  });

  it('keeps native Codex commands separate from skills and excludes Claude commands from Kilo', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-cmd-home-'));
    write(join(home, '.agents/skills/shared/SKILL.md'), '# Shared');
    write(join(home, '.claude/commands/only-claude.md'), '# Claude');
    write(join(home, '.config/kilo/skills/only-kilo/SKILL.md'), '# Kilo');
    write(join(home, 'repo/.kilo/skills/local/SKILL.md'), '# Local');
    const t = setup({ home });
    const list = async (agent: string) => (await t.json<SlashCommand[]>('GET', '/api/commands?cwd=~/repo&agent=' + agent)).body;
    const codex = await list('codex');
    expect(codex.filter((c) => c.source === 'builtin').map((c) => c.name)).toEqual(expect.arrayContaining(['compact', 'status', 'init', 'review']));
    expect(codex.find((c) => c.name === 'shared')?.source).toBe('skill');
    expect((await list('kilo')).map((c) => c.name)).toEqual(['local', 'only-kilo', 'shared']);
  });

  it('serves the list for a folder without a session, user skills only when the folder is missing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-cmd-home-'));
    write(join(home, '.claude/skills/make-plan/SKILL.md'), '---\ndescription: План\n---');
    write(join(home, 'repo/.claude/skills/deploy/SKILL.md'), '---\ndescription: Деплой\n---');
    const t = setup({ home });
    const names = async (cwd: string) => ((await t.json<SlashCommand[]>('GET', `/api/commands?cwd=${encodeURIComponent(cwd)}`)).body ?? []).map((c) => c.name);
    expect(await names('~/repo')).toEqual(expect.arrayContaining(['deploy', 'make-plan', 'compact']));
    const missing = await names('~/nope');
    expect(missing).toContain('make-plan');
    expect(missing).not.toContain('deploy');
    expect((await t.json('GET', '/api/commands')).status).toBe(400);
    expect((await t.json('GET', '/api/commands?cwd=relative/dir')).status).toBe(400);
  });
});
