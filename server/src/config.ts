import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectsAtStart } from '../../shared/home.js';
import { DEFAULT_LANG, isLang, type Lang } from '../../shared/i18n.js';
import type { TicketLinks } from '../../shared/tickets.js';
import type { LaunchModel } from '../../shared/types.js';
import type { HomeConfig } from './home.js';
import type { AgentDefaults, LaunchConfig } from './launch.js';
import { PIPELINE_COMMANDS, type PipelineConfig } from './pipeline.js';
import type { RemoteConfig } from './pwa.js';
import type { RemoteEntryConfig } from './remoteauth.js';
import { SUMMARY_MODELS } from './summarizer.js';
import { ALL_REASONS, type NtfyTarget, type PushConfig } from './push.js';
import { voiceConfig, type VoiceConfig } from './voice.js';
import type { YoutrackConfig } from './youtrack.js';

export interface Config {
  home: string;
  port: number;
  dbPath: string;
  webDist: string;
  repoRoot: string;
  version: string;
  agtermctl: string | null;
  agcBin: string;
  summarizer: SummarizerConfig;
  lang: Lang;
  launch: LaunchConfig;
  youtrack: YoutrackConfig;
  homeBoard: HomeConfig;
  pipeline: PipelineConfig;
  /** App name for `open -a`. Null: no editor in config.json and none found, folders and files open with plain `open`. */
  editor: string | null;
  tmpDir: string;
  remote: RemoteConfig;
  remoteEntry: RemoteEntryConfig | null;
  push: PushConfig;
  voice: VoiceConfig;
  openaiToken: string | null;
}

export const DEFAULT_PORT = 7788;

export interface SummarizerConfig {
  enabled: boolean;
  /** Model of `claude -p` for titles and summaries of Claude cards, subtask briefs and session names. */
  claudeModel: string;
  /** Model of `codex exec` for titles and summaries of Codex cards. */
  codexModel: string;
  /** After a card is renamed, type `/rename <slug>` into its Claude session. */
  renameSession: boolean;
}

const MODEL_ID = /^[\w.:/\[\]-]{1,100}$/;

/** `summarizer` of config.json: false turns it off, true or nothing keeps the defaults, an object sets the models and the session rename. */
export function summarizerConfig(file: Record<string, unknown>): SummarizerConfig {
  const raw = file.summarizer;
  const o = raw != null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const model = (value: unknown, fallback: string) => (typeof value === 'string' && MODEL_ID.test(value.trim()) ? value.trim() : fallback);
  return {
    enabled: raw !== false,
    claudeModel: model(o.claudeModel, SUMMARY_MODELS.claude),
    codexModel: model(o.codexModel, SUMMARY_MODELS.codex),
    renameSession: o.renameSession !== false,
  };
}

function readPackageName(path: string): string | null {
  try {
    return (JSON.parse(readFileSync(path, 'utf8')) as { name?: string }).name ?? null;
  } catch {
    return null;
  }
}

export function findRepoRoot(start = dirname(fileURLToPath(import.meta.url))): string {
  let dir = start;
  for (;;) {
    if (readPackageName(join(dir, 'package.json')) === 'agents-control') return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(start, '..', '..');
    dir = parent;
  }
}

function readVersion(repoRoot: string): string {
  try {
    const json = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version?: string };
    return json.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function readConfigFile(home: string): Record<string, unknown> {
  try {
    const json = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as unknown;
    return json != null && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * `"rules": { "style": true }` of config.json: the user installed the optional style rules, so prompts typed by the service
 * may ask for the same style. Read on each call: the installer changes the key while the service runs. Off without the key.
 */
export function styleRules(home: string): boolean {
  const rules = readConfigFile(home).rules;
  return rules != null && typeof rules === 'object' && (rules as { style?: unknown }).style === true;
}

/** `AGC_LANG` wins over `lang` of config.json. An install without either speaks English. */
export function configLang(file: Record<string, unknown>, env: NodeJS.ProcessEnv = {}): Lang {
  if (isLang(env.AGC_LANG)) return env.AGC_LANG;
  return isLang(file.lang) ? file.lang : DEFAULT_LANG;
}

/** Saves `lang` in config.json and keeps every other key. */
export function saveLang(home: string, lang: Lang): void {
  const path = join(home, 'config.json');
  let file: Record<string, unknown> = {};
  if (existsSync(path)) {
    const json = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (json == null || typeof json !== 'object' || Array.isArray(json)) throw new Error(`${path} is not a JSON object`);
    file = json as Record<string, unknown>;
  }
  mkdirSync(home, { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...file, lang }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

function configPort(file: Record<string, unknown>): number | null {
  const port = Number(file.port);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((d): d is string => typeof d === 'string' && d.trim() !== '').map((d) => d.trim()) : [];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function models(value: unknown): LaunchModel[] {
  if (!Array.isArray(value)) return [];
  const out: LaunchModel[] = [];
  for (const m of value) {
    const o = m != null && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : null;
    const id = o ? text(o.id) : text(m);
    if (id && !out.some((x) => x.id === id)) out.push({ id, label: (o && text(o.label)) || id });
  }
  return out;
}

function agentDefaults(value: unknown): AgentDefaults {
  const o = value != null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { model: text(o.model), effort: text(o.effort), models: models(o.models) };
}

export function launchConfig(file: Record<string, unknown>): LaunchConfig {
  const raw = file.launch != null && typeof file.launch === 'object' && !Array.isArray(file.launch) ? (file.launch as Record<string, unknown>) : {};
  const agent = text(raw.agent);
  return {
    cwd: text(raw.cwd),
    masterCwd: raw.masterCwd === false ? false : text(raw.masterCwd),
    dirs: [...strings(raw.dirs), ...strings(file.launchDirs)],
    pickRoots: strings(raw.pickRoots),
    agent: agent === 'claude' || agent === 'codex' || agent === 'kilo' ? agent : null,
    claude: agentDefaults(raw.claude),
    codex: agentDefaults(raw.codex),
    kilo: { ...agentDefaults(raw.kilo), enabled: raw.kilo != null && typeof raw.kilo === 'object' && (raw.kilo as Record<string, unknown>).enabled === true },
  };
}

export function youtrackConfig(file: Record<string, unknown>): YoutrackConfig {
  const raw = file.youtrack != null && typeof file.youtrack === 'object' && !Array.isArray(file.youtrack) ? (file.youtrack as Record<string, unknown>) : {};
  return { envFile: text(raw.envFile), query: text(raw.query), agile: text(raw.agile), cwd: text(raw.cwd) };
}

export function homeConfig(file: Record<string, unknown>): HomeConfig {
  const raw = file.home != null && typeof file.home === 'object' && !Array.isArray(file.home) ? (file.home as Record<string, unknown>) : {};
  const columns: HomeConfig['columns'] = [];
  for (const c of Array.isArray(raw.columns) ? raw.columns : []) {
    const o = c != null && typeof c === 'object' && !Array.isArray(c) ? (c as Record<string, unknown>) : null;
    const name = o ? text(o.name) : text(c);
    const paths = o && Array.isArray(o.paths) ? o.paths.filter((p): p is string => typeof p === 'string') : [];
    if (name) columns.push({ name, cwd: (o && text(o.cwd)) || null, ...(o?.fallback === true ? { fallback: true } : {}), ...(paths.length ? { paths } : {}) });
  }
  const kbColumns = Array.isArray(raw.kbColumns) ? raw.kbColumns.map(text).filter((c): c is string => !!c) : [];
  const kbPrompt = kbConfig(file);
  return { start: projectsAtStart(raw.start), title: text(raw.title), columns, tickets: ticketsConfig(file), ...(kbColumns.length ? { kbColumns } : {}), ...(kbPrompt ? { kbPrompt } : {}) };
}

const KB_PROMPT_MAX = 8000;

/** `kb.prompt` of config.json: the text the "update the knowledge base" button sends. Null: the feature is off. */
export function kbConfig(file: Record<string, unknown>): string | null {
  const raw = file.kb != null && typeof file.kb === 'object' && !Array.isArray(file.kb) ? (file.kb as Record<string, unknown>) : {};
  return text(raw.prompt)?.slice(0, KB_PROMPT_MAX) ?? null;
}

export function ticketsConfig(file: Record<string, unknown>): TicketLinks {
  const raw = file.tickets != null && typeof file.tickets === 'object' && !Array.isArray(file.tickets) ? (file.tickets as Record<string, unknown>) : {};
  const out: TicketLinks = {};
  for (const [key, value] of Object.entries(raw)) {
    const t = text(value);
    if (!t || !(key === '#' || /^[A-Z][A-Z0-9]{0,19}$/.test(key)) || !/\{(id|n)\}/.test(t)) continue;
    try {
      const url = new URL(t.replaceAll('{id}', 'X-1').replaceAll('{n}', '1'));
      if (url.protocol === 'http:' || url.protocol === 'https:') out[key] = t;
    } catch {
      continue;
    }
  }
  return out;
}

function slash(value: unknown): string | null {
  const t = text(value);
  return t && /^\/[^\n\r]{1,200}$/.test(t) ? t : null;
}

export function pipelineConfig(file: Record<string, unknown>): PipelineConfig {
  const raw = file.pipeline != null && typeof file.pipeline === 'object' && !Array.isArray(file.pipeline) ? (file.pipeline as Record<string, unknown>) : {};
  return { review: slash(raw.review) ?? PIPELINE_COMMANDS.review, test: slash(raw.test) ?? PIPELINE_COMMANDS.test };
}

function object(value: unknown): Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function httpUrl(value: unknown): string | null {
  const t = text(value);
  if (!t) return null;
  try {
    const url = new URL(t);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin + url.pathname.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

export function remoteConfig(file: Record<string, unknown>): RemoteConfig {
  const raw = object(file.remote);
  const color = text(raw.color);
  return { url: httpUrl(raw.url), name: text(raw.name)?.slice(0, 24) ?? null, color: color && /^#[0-9a-f]{6}$/i.test(color) ? color : null };
}

export function remoteEntryConfig(file: Record<string, unknown>, home: string, port: number): RemoteEntryConfig | null {
  const raw = object(file.remote);
  if (!httpUrl(raw.url)?.startsWith('https://')) return null;
  let password: string;
  try {
    password = readFileSync(join(home, 'remote', 'password'), 'utf8').trim();
  } catch {
    return null;
  }
  if (password.length < 12) return null;
  const entry = Number(raw.entryPort);
  const user = text(raw.user);
  return { port: Number.isInteger(entry) && entry > 0 && entry < 65536 && entry !== port ? entry : port + 1, user: user && /^[\w.-]{1,32}$/.test(user) ? user : 'agc', password };
}

function ntfyTarget(value: unknown): NtfyTarget | null {
  const o = object(value);
  const server = httpUrl(o.server);
  const topic = text(o.topic);
  return server && topic && /^[\w-]{1,64}$/.test(topic) ? { server, topic, token: text(o.token) } : null;
}

export function pushConfig(file: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): PushConfig {
  const raw = object(file.push);
  let ntfy: NtfyTarget | null = null;
  let skillState: string | null = null;
  let muted: string | null = null;
  let flag: string | null = null;
  if (raw.ntfy === true) {
    const dir = env.CLAUDE_NTFY_DIR || join(homedir(), '.config', 'claude-ntfy');
    try {
      ntfy = ntfyTarget(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')));
      skillState = join(dir, 'state.json');
      muted = join(dir, 'muted.json');
      flag = join(dir, 'enabled');
    } catch {
      ntfy = null;
    }
  } else ntfy = ntfyTarget(raw.ntfy);
  const reasons = strings(raw.reasons).filter((r): r is PushConfig['reasons'][number] => (ALL_REASONS as string[]).includes(r));
  const delay = Number(raw.delaySec);
  const idle = Number(raw.idleSec);
  return {
    ntfy,
    skillState: ntfy ? skillState : null,
    muted: ntfy ? muted : null,
    flag: ntfy ? flag : null,
    reasons: Array.isArray(raw.reasons) ? reasons : ALL_REASONS,
    delayMs: Number.isFinite(delay) && delay >= 0 ? Math.min(delay, 3600) * 1000 : 20_000,
    idleMs: Number.isFinite(idle) && idle >= 0 ? Math.min(idle, 86_400) * 1000 : 120_000,
  };
}

export function findAgtermctl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.AGC_AGTERMCTL) return env.AGC_AGTERMCTL;
  for (const p of ['/opt/homebrew/bin/agtermctl', '/usr/local/bin/agtermctl', '/Applications/agterm.app/Contents/MacOS/agtermctl']) {
    if (existsSync(p)) return p;
  }
  return null;
}

/** Editors looked for when config.json has no `editor`, in this order: the JetBrains IDEs, then the other editors. */
export const EDITOR_APPS = [
  'IntelliJ IDEA Ultimate',
  'IntelliJ IDEA',
  'IntelliJ IDEA CE',
  'WebStorm',
  'PyCharm',
  'PyCharm CE',
  'GoLand',
  'PhpStorm',
  'RubyMine',
  'CLion',
  'Rider',
  'RustRover',
  'Fleet',
  'Visual Studio Code',
  'Cursor',
  'Zed',
  'Sublime Text',
];

const APP_DIRS = ['/Applications', join(homedir(), 'Applications')];

export function hasWinc(dirs: string[] = APP_DIRS, exists: (path: string) => boolean = existsSync): boolean {
  return dirs.some((dir) => exists(join(dir, 'winc.app')) || exists(join(dir, 'Winc.app')));
}

/** The first installed app of EDITOR_APPS in /Applications or ~/Applications, null when there is none. */
export function findEditor(dirs: string[] = APP_DIRS, exists: (path: string) => boolean = existsSync): string | null {
  for (const app of EDITOR_APPS) {
    if (dirs.some((dir) => exists(join(dir, `${app}.app`)))) return app;
  }
  return null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const defaultHome = join(homedir(), '.agents-control');
  const home = resolve(env.AGC_HOME || defaultHome);
  const envPort = Number(env.AGC_PORT);
  const file = readConfigFile(home);
  const port = Number.isInteger(envPort) && envPort > 0 && envPort < 65536 ? envPort : (configPort(file) ?? DEFAULT_PORT);
  const repoRoot = findRepoRoot();
  return {
    home,
    port,
    dbPath: join(home, 'agents.db'),
    webDist: join(repoRoot, 'web', 'dist'),
    repoRoot,
    version: readVersion(repoRoot),
    agtermctl: findAgtermctl(env),
    agcBin: home === defaultHome ? '~/.agents-control/bin/agc' : join(home, 'bin', 'agc'),
    summarizer: summarizerConfig(file),
    lang: configLang(file, env),
    launch: launchConfig(file),
    youtrack: youtrackConfig(file),
    homeBoard: homeConfig(file),
    pipeline: pipelineConfig(file),
    editor: text(file.editor) ?? findEditor(),
    tmpDir: join(home, 'tmp'),
    remote: remoteConfig(file),
    remoteEntry: remoteEntryConfig(file, home, port),
    push: pushConfig(file, env),
    voice: voiceConfig(file),
    openaiToken: text(object(file.openai).token),
  };
}
