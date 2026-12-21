import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { t } from '../../shared/i18n.js';
import type { SlashArg, SlashCommand } from '../../shared/types.js';

const DESC_MAX = 300;
const HINT_MAX = 200;
const ARG_DESC_MAX = 160;
const FLAG_IN_HINT = /(--[\w-]+)((?:[ =](?:\[[^\]|]*\]|<[^>|]*>|"[^"]*"|[A-Z][A-Z_]*\b))?)/g;
const FLAG_LINE = /^\s*[-*]\s+`(--[\w-]+)[^`]*`\s*(?:\(([^)]*)\))?\s*[—–:-]+\s*(.+)$/;

/** Built-in Claude Code commands of the menu, in the current language. */
export const builtinCommands = (): { name: string; description: string; hint?: string }[] => [
  { name: 'add-dir', description: t('Добавить рабочую папку в сессию'), hint: t('<путь>') },
  { name: 'agents', description: t('Управлять субагентами') },
  { name: 'clear', description: t('Очистить историю и начать чистый диалог') },
  { name: 'compact', description: t('Сжать диалог, можно с подсказкой, что сохранить'), hint: t('[что сохранить]') },
  { name: 'config', description: t('Открыть настройки') },
  { name: 'context', description: t('Показать, чем занят контекст') },
  { name: 'cost', description: t('Показать расход токенов сессии') },
  { name: 'doctor', description: t('Проверить установку Claude Code') },
  { name: 'export', description: t('Выгрузить диалог в файл или буфер'), hint: t('[файл]') },
  { name: 'help', description: t('Справка по командам') },
  { name: 'hooks', description: t('Настроить хуки') },
  { name: 'init', description: t('Создать CLAUDE.md для проекта') },
  { name: 'mcp', description: t('Управлять MCP-серверами') },
  { name: 'memory', description: t('Открыть файлы памяти') },
  { name: 'model', description: t('Выбрать модель'), hint: t('[модель]') },
  { name: 'permissions', description: t('Права на инструменты') },
  { name: 'plan', description: t('Включить режим плана') },
  { name: 'resume', description: t('Вернуться в прошлую сессию'), hint: t('[сессия]') },
  { name: 'rewind', description: t('Откатить диалог и код к прошлой точке') },
  { name: 'status', description: t('Версия, модель и статус аккаунта') },
  { name: 'usage', description: t('Лимиты и расход подписки') },
  { name: 'vim', description: t('Режим vim в поле ввода') },
];

export function parseFrontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    const block = /^[>|][+-]?$/.test(value);
    if (block || value === '') {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(' ');
    }
    if (/^"[\s\S]*"$/.test(value) || /^'[\s\S]*'$/.test(value)) value = value.slice(1, -1);
    out[kv[1]] = value;
  }
  return out;
}

function clip(text: string, max = DESC_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function capital(text: string): string {
  const t = text.trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function argumentHint(fm: Record<string, string>, name: string, description: string): string | undefined {
  const own = fm['argument-hint']?.trim();
  if (own) return clip(own, HINT_MAX);
  const m = new RegExp(`\`/${escapeRe(name)}\\s+([^\`]+)\``).exec(description);
  return m ? clip(m[1], HINT_MAX) : undefined;
}

export function argumentFlags(hint: string | undefined, text: string): SlashArg[] {
  const out = new Map<string, SlashArg>();
  const groups = hint ? choiceGroups(hint) : [];
  for (const m of hint?.matchAll(FLAG_IN_HINT) ?? []) {
    if (out.has(m[1])) continue;
    const at = m.index ?? 0;
    const group = groups.findIndex(([from, to]) => at > from && at < to);
    out.set(m[1], group >= 0 ? { flag: m[1], usage: m[1] + m[2], description: '', group } : { flag: m[1], usage: m[1] + m[2], description: '' });
  }
  if (!out.size) return [];
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  for (const line of body.split(/\r?\n/)) {
    const m = FLAG_LINE.exec(line);
    const arg = m && out.get(m[1]);
    if (!arg || arg.description) continue;
    arg.description = clip((m[2] ? `${capital(m[2])}. ${capital(m[3])}` : capital(m[3])).replace(/`/g, ''), ARG_DESC_MAX);
  }
  return [...out.values()];
}

function choiceGroups(hint: string): [number, number][] {
  const out: [number, number][] = [];
  let depth = 0;
  let from = -1;
  let choice = false;
  for (let i = 0; i < hint.length; i++) {
    const ch = hint[i];
    if (ch === '[') {
      if (depth++ === 0) {
        from = i;
        choice = false;
      }
    } else if (ch === ']' && depth > 0) {
      if (--depth === 0 && choice) out.push([from, i]);
    } else if (ch === '|' && depth === 1) choice = true;
  }
  return out;
}

function withArgs(c: SlashCommand, fm: Record<string, string>, bare: string, text: string): SlashCommand {
  const hint = argumentHint(fm, bare, fm.description ?? '');
  if (!hint) return c;
  const args = argumentFlags(hint, text);
  return args.length ? { ...c, hint, args } : { ...c, hint };
}

function firstLine(text: string): string {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  for (const line of body.split(/\r?\n/)) {
    const t = line.replace(/^#+\s*/, '').trim();
    if (t) return t;
  }
  return '';
}

async function isDir(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isDirectory() ?? false;
}

async function names(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [] as string[])).sort();
}

async function skillsIn(dir: string, prefix: string, source: SlashCommand['source'], origin: string | null): Promise<SlashCommand[]> {
  const out: SlashCommand[] = [];
  for (const entry of await names(dir)) {
    const text = await readFile(join(dir, entry, 'SKILL.md'), 'utf8').catch(() => null);
    if (text == null) continue;
    const fm = parseFrontmatter(text);
    if (fm['user-invocable'] === 'false') continue;
    const bare = fm.name || entry;
    out.push(withArgs({ name: prefix + bare, description: clip(fm.description || firstLine(text)), source, origin }, fm, bare, text));
  }
  return out;
}

async function commandsIn(dir: string, prefix: string, source: SlashCommand['source'], origin: string | null, sub = ''): Promise<SlashCommand[]> {
  const out: SlashCommand[] = [];
  for (const entry of await names(join(dir, sub))) {
    const rel = sub ? `${sub}/${entry}` : entry;
    if (entry.endsWith('.md')) {
      const text = await readFile(join(dir, rel), 'utf8').catch(() => null);
      if (text == null) continue;
      const fm = parseFrontmatter(text);
      const desc = fm.description || firstLine(text);
      const bare = entry.slice(0, -3);
      out.push(withArgs({ name: prefix + bare, description: clip(sub ? `(${sub}) ${desc}` : desc), source, origin }, fm, bare, text));
    } else if (!entry.startsWith('.') && (await isDir(join(dir, rel)))) {
      out.push(...(await commandsIn(dir, prefix, source, origin, rel)));
    }
  }
  return out;
}

async function hasEntries(root: string): Promise<boolean> {
  return (await isDir(join(root, 'skills'))) || (await isDir(join(root, 'commands')));
}

async function pluginRoot(installPath: string): Promise<string | null> {
  if (await hasEntries(installPath)) return installPath;
  if ((await names(installPath)).some((n) => !n.startsWith('.'))) return null;
  const parent = dirname(installPath);
  const siblings: { dir: string; mtime: number }[] = [];
  for (const name of await names(parent)) {
    const dir = join(parent, name);
    const st = await stat(dir).catch(() => null);
    if (st?.isDirectory() && (await hasEntries(dir))) siblings.push({ dir, mtime: st.mtimeMs });
  }
  return siblings.sort((a, b) => b.mtime - a.mtime)[0]?.dir ?? null;
}

async function enabledPlugins(home: string, dirs: string[]): Promise<Record<string, boolean>> {
  const files = [join(home, '.claude', 'settings.json'), ...dirs.flatMap((d) => [join(d, '.claude', 'settings.json'), join(d, '.claude', 'settings.local.json')])];
  const out: Record<string, boolean> = {};
  for (const file of files) {
    const raw = await readFile(file, 'utf8').catch(() => null);
    if (!raw) continue;
    try {
      const value = (JSON.parse(raw) as { enabledPlugins?: unknown } | null)?.enabledPlugins;
      if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (typeof v === 'boolean') out[k] = v;
    } catch {
      continue;
    }
  }
  return out;
}

async function pluginRoots(home: string, enabled: Record<string, boolean>): Promise<{ plugin: string; root: string }[]> {
  const raw = await readFile(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8').catch(() => null);
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  const plugins = (data as { plugins?: Record<string, unknown> } | null)?.plugins;
  if (!plugins || typeof plugins !== 'object') return [];
  const out: { plugin: string; root: string }[] = [];
  for (const [key, installs] of Object.entries(plugins)) {
    if (!Array.isArray(installs) || enabled[key] === false) continue;
    const path = installs.map((x) => (x as { installPath?: unknown })?.installPath).find((p): p is string => typeof p === 'string');
    const root = path ? await pluginRoot(path) : null;
    if (root) out.push({ plugin: key.split('@')[0], root });
  }
  return out;
}

async function collectSkills(groups: Promise<SlashCommand[]>[]): Promise<SlashCommand[]> {
  const skills = new Map<string, SlashCommand>();
  for (const skill of (await Promise.all(groups)).flat()) if (!skills.has(skill.name)) skills.set(skill.name, skill);
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listCodexSkills(home: string, dirs: (string | null | undefined)[], codexHome = join(home, '.codex')): Promise<SlashCommand[]> {
  const roots = [...new Set(dirs.filter((d): d is string => !!d))];
  return collectSkills([
    ...roots.map((dir) => skillsIn(join(dir, '.agents', 'skills'), '', 'skill', basename(dir))),
    skillsIn(join(home, '.agents', 'skills'), '', 'skill', null),
    skillsIn(join(codexHome, 'skills'), '', 'skill', null),
    skillsIn(join(codexHome, 'skills', '.system'), '', 'skill', null),
  ]);
}

export async function listAgentCommands(agent: string | undefined, home: string, dirs: (string | null | undefined)[], codexHome?: string): Promise<SlashCommand[]> {
  if (agent === 'codex') {
    const skills = await listCodexSkills(home, dirs, codexHome);
    const builtins: SlashCommand[] = [
      { name: 'compact', description: t('Сжать контекст диалога'), source: 'builtin', origin: null },
      { name: 'status', description: t('Показать статус сессии и лимиты'), source: 'builtin', origin: null },
      { name: 'review', description: t('Запустить ревью кода'), source: 'builtin', origin: null },
      { name: 'init', description: t('Создать AGENTS.md для проекта'), source: 'builtin', origin: null },
    ];
    return [...skills, ...builtins].sort((a, b) => a.name.localeCompare(b.name));
  }
  if (agent === 'kilo') {
    const roots = [...new Set(dirs.filter((d): d is string => !!d))];
    return collectSkills([
      ...roots.flatMap((dir) => ['.kilo', '.agents', '.claude'].map((folder) => skillsIn(join(dir, folder, 'skills'), '', 'skill', basename(dir)))),
      skillsIn(join(home, '.config', 'kilo', 'skills'), '', 'skill', null),
      skillsIn(join(home, '.agents', 'skills'), '', 'skill', null),
      skillsIn(join(home, '.claude', 'skills'), '', 'skill', null),
    ]);
  }
  return listSlashCommands(home, dirs);
}

export async function listSlashCommands(home: string, dirs: (string | null | undefined)[]): Promise<SlashCommand[]> {
  const found: SlashCommand[] = [];
  const projects = [...new Set(dirs.filter((d): d is string => !!d))];
  const user = join(home, '.claude');
  found.push(...(await skillsIn(join(user, 'skills'), '', 'skill', null)));
  found.push(...(await commandsIn(join(user, 'commands'), '', 'command', null)));
  for (const dir of projects) {
    const origin = basename(dir);
    found.push(...(await skillsIn(join(dir, '.claude', 'skills'), '', 'skill', origin)));
    found.push(...(await commandsIn(join(dir, '.claude', 'commands'), '', 'command', origin)));
  }
  for (const { plugin, root } of await pluginRoots(home, await enabledPlugins(home, projects))) {
    found.push(...(await skillsIn(join(root, 'skills'), `${plugin}:`, 'plugin', plugin)));
    found.push(...(await commandsIn(join(root, 'commands'), `${plugin}:`, 'plugin', plugin)));
  }
  for (const b of builtinCommands()) found.push({ ...b, source: 'builtin', origin: null });

  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const c of found) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    out.push(c);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
