import { readFile, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, isAbsolute, join, normalize, sep } from 'node:path';
import { Hono, type Context, type Next } from 'hono';
import { streamSSE } from 'hono/streaming';
import { HANDOFF_QUOTE_LIMIT, type StreamEvent } from '../../shared/types.js';
import type { Agterm } from './agterm.js';
import { Bus } from './bus.js';
import { Mailbox, agtermMail } from './mailbox.js';
import { hasWinc } from './config.js';
import { CARD_DEBOUNCE_MS, CardFeed, Cards, editorLabel, type DirOpener } from './cards.js';
import { Home, type HomeConfig } from './home.js';
import { Backlog } from './backlog.js';
import { Shots } from './shots.js';
import { Terminals } from './terminals.js';
import { Artifacts } from './artifacts.js';
import { ChildAsks } from './childask.js';
import { Launcher, expandHome, type FolderPicker, type LaunchConfig } from './launch.js';
import { Subtasks } from './subtasks.js';
import type { DB } from './db.js';
import { HttpError, badRequest, conflict, notFound } from './errors.js';
import { getLang, isLang, setLang, type Lang } from '../../shared/i18n.js';
import './i18n/en.js';
import type { GitRunner } from './git.js';
import { Projects } from './projects.js';
import { Sessions, type SessionRow } from './sessions.js';
import { Summarizer, type SummaryRunner } from './summarizer.js';
import { Naming } from './naming.js';
import { Tasks } from './tasks.js';
import { readTranscript } from './transcript.js';
import { readChat, readChatImage } from './chat.js';
import { codexSideChats } from './codex.js';
import { markOrigins } from './origins.js';
import { KiloChat } from './kilochat.js';
import { Votes } from './votes.js';
import { Youtrack, issuePrompt, type Fetcher, type YoutrackConfig } from './youtrack.js';
import { UPLOAD_MAX_BYTES, Uploads } from './uploads.js';
import { readLocalImage } from './localimage.js';
import { appFileOpener, resolveOpenTarget, type FileOpener } from './openfile.js';
import { listAgentCommands } from './slashcommands.js';
import { Dialogs } from './dialogs.js';
import { JournalService } from './journal.js';
import { Pipeline, type PipelineConfig } from './pipeline.js';
import { PwaAssets, brandIndex, iconColor, iconSvg, manifest, type RemoteConfig } from './pwa.js';
import { Push, type PushConfig } from './push.js';
import { AWAKE_MAX_MINUTES, Awake, type AwakeSpawn } from './awake.js';
import { Speech, type SpeechRunner } from './speech.js';
import { findBin, Transcriber, VOICE_MAX_BYTES, VOICE_OFF, type VoiceConfig, type VoiceRunner } from './voice.js';
import { bodyLimit } from 'hono/body-limit';
import { PrCache, ghPrLookup, type PrLookup } from './pr.js';
import { Prereview, type PrereviewRunner } from './prereview.js';

export interface ServicesOptions {
  db: DB;
  agterm: Agterm;
  git: GitRunner;
  port: number;
  agcBin: string;
  agtermctl?: string | null;
  log?: (msg: string) => void;
  cardDebounceMs?: number;
  home?: string;
  codexHome?: string;
  kiloDb?: string;
  launch?: LaunchConfig;
  youtrack?: YoutrackConfig;
  ytFetch?: Fetcher;
  /** Finds the PR of a card branch; gh by default. */
  prLookup?: PrLookup;
  homeBoard?: HomeConfig;
  pipeline?: PipelineConfig;
  pipelineDelayMs?: number;
  worktreeGit?: GitRunner;
  picker?: FolderPicker;
  opener?: DirOpener;
  fileOpener?: FileOpener;
  /** `open` on the Mac for artifacts, tests pass a fake. */
  artifactOpener?: (args: string[]) => Promise<void>;
  editor?: string | null;
  autocloseDelayMs?: number;
  uploadsDir?: string;
  shotsDir?: string;
  terminalSettleMs?: number;
  childAskTimeoutMs?: number;
  voice?: VoiceConfig;
  voiceRunner?: VoiceRunner;
  openaiToken?: string | null;
  speechRunner?: SpeechRunner;
  tmpDir?: string;
  summarizer?: { enabled: boolean; runner: SummaryRunner | null; minIntervalMs?: number; periodicMs?: number; concurrency?: number; settleMs?: number; renameSession?: boolean };
  push?: PushConfig;
  publicUrl?: string | null;
  machine?: string | null;
  pushFetch?: ConstructorParameters<typeof Push>[0]['fetch'];
  awake?: { bin: string | null; stateFile?: string | null; spawn?: AwakeSpawn; now?: () => number };
  prereview?: { dir: string; runner: PrereviewRunner | null };
  /** True when the optional style rules are installed: subtask prompts then ask for UI screenshots and the writing style. */
  styleRules?: () => boolean;
}

export interface Services {
  db: DB;
  bus: Bus;
  agterm: Agterm;
  projects: Projects;
  sessions: Sessions;
  mailbox: Mailbox;
  votes: Votes;
  tasks: Tasks;
  feed: CardFeed;
  cards: Cards;
  dialogs: Dialogs;
  pipeline: Pipeline;
  journal: JournalService;
  launcher: Launcher;
  subtasks: Subtasks;
  summarizer: Summarizer;
  naming: Naming;
  uploads: Uploads;
  kiloChat: KiloChat;
  youtrack: Youtrack;
  home: Home;
  fileOpener: FileOpener;
  push: Push;
  awake: Awake;
  transcriber: Transcriber;
  speech: Speech;
  backlog: Backlog;
  shots: Shots;
  terminals: Terminals;
  artifacts: Artifacts;
  childAsks: ChildAsks;
  prereview: Prereview;
}

export function createServices(opts: ServicesOptions): Services {
  const bus = new Bus();
  const baseUrl = `http://127.0.0.1:${opts.port}`;
  const feed = new CardFeed(bus, opts.cardDebounceMs ?? CARD_DEBOUNCE_MS);
  const projects = new Projects(opts.db, opts.git);
  const sessions = new Sessions(opts.db, bus, projects, opts.agterm, feed);
  const votes = new Votes(opts.db, bus, sessions, { baseUrl, agcBin: opts.agcBin, log: opts.log });
  const tasks = new Tasks(opts.db, bus, projects, sessions, opts.git, { baseUrl });
  tasks.onAutoclose = (agtermSessionId) => {
    const timer = setTimeout(() => {
      const open = opts.db.prepare(`SELECT 1 FROM tasks WHERE agterm_session_id = ? AND autoclose = 1 AND state != 'done' LIMIT 1`).get(agtermSessionId);
      if (open) return;
      void Promise.resolve(opts.agterm.closeSession?.(agtermSessionId)).catch((err: Error) => opts.log?.(`[agterm] autoclose failed: ${err.message}`));
    }, opts.autocloseDelayMs ?? 8000);
    timer.unref();
  };
  sessions.onChildEnded = (id) => {
    childAsks.childEnded(id);
    const timer = setTimeout(async () => {
      await opts.agterm.refresh?.().catch(() => undefined);
      const row = sessions.row(id);
      if (!row?.agterm_session_id || row.status !== 'ended' || !sessions.ownsTab(row)) return;
      if (opts.agterm.paneForeground?.(row.agterm_session_id, row.agterm_pane)) return;
      const res = await sessions.closeTab(row);
      if (!res.closed) opts.log?.(`[agterm] child autoclose failed: ${res.error}`);
      sessions.broadcast(id);
    }, opts.autocloseDelayMs ?? 8000);
    timer.unref();
  };
  const uploads = new Uploads(opts.uploadsDir ?? join(tmpdir(), 'agc-uploads'), () => new Set(
    opts.db.prepare('SELECT DISTINCT value FROM message_queue, json_each(message_queue.images)').pluck().all() as string[],
  ));
  const kiloChat = new KiloChat(opts.db, opts.kiloDb ?? join(opts.home ?? homedir(), '.local', 'share', 'kilo', 'kilo.db'), opts.launch?.kilo?.enabled === true);
  const dialogs = new Dialogs(opts.db, sessions, opts.agterm);
  const youtrack = new Youtrack({ config: opts.youtrack, fetch: opts.ytFetch, home: opts.home });
  const prs = new PrCache(opts.prLookup ?? ghPrLookup());
  const cards = new Cards({ db: opts.db, sessions, tasks, votes, feed, git: opts.git, uploads, opener: opts.opener, editor: opts.editor, kiloChat: kiloChat.enabled, dialogs, prs, ytBase: () => youtrack.baseUrl() });
  const summarizer = new Summarizer({
    db: opts.db,
    sessions,
    runner: opts.summarizer?.runner ?? null,
    enabled: opts.summarizer?.enabled ?? false,
    log: opts.log,
    minIntervalMs: opts.summarizer?.minIntervalMs,
    periodicMs: opts.summarizer?.periodicMs,
    concurrency: opts.summarizer?.concurrency,
    settleMs: opts.summarizer?.settleMs,
    renameSession: opts.summarizer?.renameSession,
  });
  sessions.onTrigger = (id) => summarizer.trigger(id);
  const naming = new Naming({ cards, sessions, summarizer, log: opts.log });
  const home = new Home(opts.db, bus, opts.home ?? homedir(), opts.homeBoard);
  const launcher = new Launcher({
    db: opts.db, agterm: opts.agterm, home: opts.home, codexHome: opts.codexHome, config: opts.launch, picker: opts.picker, uploads, git: opts.worktreeGit ?? opts.git,
    columns: () => home.columns(),
    router: opts.summarizer?.enabled ? opts.summarizer.runner : null,
  });
  const mailbox = new Mailbox(opts.db, sessions, cards, launcher.codexHome, opts.agtermctl ? agtermMail(opts.agtermctl) : undefined, opts.log);
  const subtasks = new Subtasks({ db: opts.db, cards, tasks, launcher, summarizer, uploads, styleRules: opts.styleRules });
  home.youtrack = youtrack.enabled;
  cards.home = home;
  const backlog = new Backlog(opts.db, bus, sessions, projects, launcher.homeDir);
  const shots = new Shots(opts.db, sessions, opts.shotsDir ?? join(tmpdir(), 'agc-shots'), launcher.homeDir, launcher.codexHome);
  cards.shots = shots;
  const terminals = new Terminals(opts.db, sessions, opts.agterm, { settleMs: opts.terminalSettleMs, log: opts.log });
  cards.terminals = terminals;
  const artifacts = new Artifacts(opts.db, sessions, launcher.homeDir, home, opts.artifactOpener);
  cards.artifacts = artifacts;
  const childAsks = new ChildAsks(opts.db, sessions, { agcBin: opts.agcBin, timeoutMs: opts.childAskTimeoutMs, log: opts.log });
  cards.childAsks = childAsks;
  const push = new Push({ config: opts.push ?? { ntfy: null, reasons: [], delayMs: 0, idleMs: 0, skillState: null, muted: null, flag: null }, baseUrl: opts.publicUrl ?? baseUrl, machine: opts.machine ?? null, fetch: opts.pushFetch, log: opts.log });
  feed.onCard = (card) => {
    if (home.claim(card)) sessions.broadcast(card.id);
    push.onCard(card);
    terminals.onCard(card);
  };
  feed.onRemoved = (id) => {
    push.onRemoved(id);
    terminals.onRemoved(id);
  };
  const pipeline = new Pipeline(opts.db, sessions, home, opts.pipeline, opts.pipelineDelayMs);
  if (opts.pipeline) home.checks = { ...opts.pipeline };
  cards.pipeline = pipeline;
  const journal = new JournalService(opts.db, opts.git, cards);
  const speech = new Speech(opts.openaiToken?.trim() || null, opts.voice && opts.openaiToken ? findBin(opts.voice.ffmpeg, 'ffmpeg', opts.voice.binDirs) : null, opts.speechRunner);
  const transcriber = new Transcriber(opts.voice ?? VOICE_OFF, { tmpDir: opts.tmpDir, run: opts.voiceRunner, log: opts.log });
  const awake = new Awake({ bin: opts.awake?.bin ?? null, stateFile: opts.awake?.stateFile, spawn: opts.awake?.spawn, now: opts.awake?.now, onExpiring: (minutes) => void push.awakeExpiring(minutes), log: opts.log });
  const prereview = new Prereview(cards, { dir: opts.prereview?.dir ?? join(opts.tmpDir ?? tmpdir(), 'agc-prereview'), runner: opts.prereview?.runner ?? null, log: opts.log });
  return { mailbox, speech, prereview, childAsks, shots, artifacts, terminals, backlog, transcriber, db: opts.db, bus, agterm: opts.agterm, projects, sessions, votes, tasks, feed, cards, dialogs, pipeline, journal, summarizer, naming, launcher, subtasks, uploads, kiloChat, youtrack, home, fileOpener: opts.fileOpener ?? appFileOpener, push, awake };
}

export interface AppOptions {
  version: string;
  /** Called after `PUT /api/lang`: saves the choice and relinks skills and rules. */
  onLang?: (lang: Lang) => void;
  dataDir: string;
  webDist: string;
  heartbeatMs?: number;
  log?: (msg: string) => void;
  originPorts?: number[];
  remote?: RemoteConfig;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Routes that take a file as the body, not JSON: a pasted picture and a voice recording. */
const RAW_BODY_PATHS = new Set(['/api/uploads', '/api/transcribe']);

/**
 * A write with a body must say it is JSON. A page of another site can post only text/plain, a form or a typeless blob without a preflight,
 * so this keeps such a request from being parsed as a command.
 */
export function isJsonWrite(contentType: string | undefined, contentLength: string | undefined, transferEncoding: string | undefined): boolean {
  if (contentType != null) return contentType.split(';')[0].trim().toLowerCase() === 'application/json';
  return !(Number(contentLength ?? 0) > 0 || transferEncoding != null);
}

/** The board is never shown inside a frame of another page: no clickjacking. A response with its own policy keeps it and gets the frame rule added. */
function denyFraming(headers: Headers): void {
  const csp = headers.get('content-security-policy');
  if (!csp) headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  else if (!/frame-ancestors/i.test(csp)) headers.set('Content-Security-Policy', `${csp.replace(/;\s*$/, '')}; frame-ancestors 'none'`);
  headers.set('X-Frame-Options', 'DENY');
}

export function isLocalAuthority(value: string, ports?: number[], scheme = 'http:'): boolean {
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : `${scheme}//${value}`);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) return false;
  return ports == null || ports.includes(Number(url.port || 80));
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

async function body(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function threadId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw badRequest('id must be a positive whole number');
  return n;
}

function asObject(value: unknown): Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function optStr(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function createApp(services: Services, opts: AppOptions): Hono {
  const { sessions, votes, tasks, projects, bus, agterm, cards, dialogs, pipeline, journal, launcher, subtasks, uploads, youtrack, home, fileOpener, transcriber, backlog, shots, artifacts, childAsks, terminals } = services;
  const app = new Hono();
  const log = opts.log ?? (() => undefined);

  const remoteUrl = opts.remote?.url ? new URL(opts.remote.url) : null;
  app.use('*', async (c, next) => {
    await next();
    denyFraming(c.res.headers);
  });
  app.use('/api/*', async (c, next) => {
    const host = c.req.header('host');
    if (host && !isLocalAuthority(host) && host !== remoteUrl?.host) return c.json({ error: 'forbidden host' }, 403);
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin != null && !isLocalAuthority(origin, opts.originPorts) && origin !== remoteUrl?.origin) return c.json({ error: 'cross-origin request rejected' }, 403);
      if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'cross-origin request rejected' }, 403);
      if (!RAW_BODY_PATHS.has(c.req.path) && !isJsonWrite(c.req.header('content-type'), c.req.header('content-length'), c.req.header('transfer-encoding'))) {
        return c.json({ error: 'Content-Type must be application/json' }, 415);
      }
    }
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    log(`error ${c.req.method} ${c.req.path}: ${(err as Error).stack ?? err}`);
    return c.json({ error: (err as Error).message || 'internal error' }, 500);
  });

  app.get('/api/health', (c) => {
    // Through the remote entry the process id and the data folder of this Mac are nobody's business.
    const viaRemote = remoteUrl != null && c.req.header('host') === remoteUrl.host;
    return c.json({ ok: true, version: opts.version, agterm: agterm.running, ...(viaRemote ? {} : { pid: process.pid, dataDir: opts.dataDir }), editor: editorLabel(cards.editor), winc: hasWinc(), voice: transcriber.available, speech: services.speech.available, magicTitle: services.summarizer.enabled });
  });

  app.get('/api/lang', (c) => c.json({ lang: getLang() }));
  app.put('/api/lang', async (c) => {
    const next = asObject(await body(c)).lang;
    if (!isLang(next)) throw badRequest('lang must be ru or en');
    opts.onLang?.(next);
    setLang(next);
    return c.json({ lang: next });
  });

  app.post('/api/hooks/:event', async (c) => {
    const event = c.req.param('event');
    try {
      const payload = asObject(await body(c));
      if (event === 'StatusLine') {
        sessions.updateClaudeWindow(payload);
        return c.body(null, 204);
      }
      await sessions.handleHook(event, payload, {
        agtermSessionId: optStr(c.req.header('x-agterm-session')),
        agtermPane: optStr(c.req.header('x-agterm-pane')),
        agtermPaneId: optStr(c.req.header('x-agterm-pane-id')),
        parentSessionId: optStr(c.req.header('x-agc-parent')),
        role: optStr(c.req.header('x-agc-role')),
        taskExtId: optStr(c.req.header('x-agc-task')),
        issueId: optStr(c.req.header('x-agc-issue')),
      });
      artifacts.onHook(event, payload);
      pipeline.onHook(event, payload);
      await tasks.agentHook(event, payload);
    } catch (err) {
      log(`hook ${event} failed: ${(err as Error).message}`);
    }
    return c.body(null, 204);
  });

  app.get('/api/sessions', (c) => c.json(sessions.list(c.req.query('ended') === '1')));
  app.get('/api/sessions/:id', (c) => c.json(sessions.require(c.req.param('id'))));
  app.get('/api/sessions/:id/transcript', async (c) => {
    const row = sessions.row(c.req.param('id'));
    if (!row) throw notFound('session not found');
    const limit = Number(c.req.query('limit') ?? 40);
    return c.json(await readTranscript(row.transcript_path, Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 40));
  });
  const chatSides = (row: SessionRow) =>
    row.agent === 'codex' && row.transcript_path ? codexSideChats(launcher.codexHome, row.transcript_path) : [];
  const sessionChat = async (row: SessionRow, query: Parameters<typeof readChat>[1]) => {
    if (row.agent === 'kilo' && services.kiloChat.enabled) return services.kiloChat.read(row, query);
    return readChat(row.transcript_path, query, await chatSides(row));
  };
  app.get('/api/sessions/:id/chat', async (c) => {
    const row = sessions.row(c.req.param('id'));
    if (!row) throw notFound('session not found');
    const num = (v: string | undefined) => (v != null && /^\d+$/.test(v) ? Number(v) : undefined);
    const query = { before: num(c.req.query('before')), from: num(c.req.query('from')), limit: num(c.req.query('limit')) };
    return c.json(markOrigins(services.db, row.id, await sessionChat(row, query)));
  });
  app.get('/api/sessions/:id/chat-image', async (c) => {
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'cross-origin request rejected' }, 403);
    const row = sessions.row(c.req.param('id'));
    if (!row) throw notFound('session not found');
    const { data, mime } = await readChatImage(row.transcript_path, Number(c.req.query('line')), Number(c.req.query('n') ?? 0));
    return c.body(new Uint8Array(data), 200, {
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
  });
  app.get('/api/sessions/:id/commands', async (c) => {
    const row = cards.requireRow(c.req.param('id'), true);
    return c.json(await listAgentCommands(row.agent, launcher.homeDir, [row.cwd, row.project_path], launcher.codexHome));
  });
  app.get('/api/commands', async (c) => {
    const raw = c.req.query('cwd')?.trim();
    if (!raw) throw badRequest('cwd is required');
    const cwd = expandHome(raw, launcher.homeDir);
    if (!isAbsolute(cwd)) throw badRequest('cwd must be absolute');
    const dir = (await stat(cwd).catch(() => null))?.isDirectory() ? cwd : null;
    return c.json(await listAgentCommands(c.req.query('agent'), launcher.homeDir, dir ? [dir, await projects.root(dir)] : [], launcher.codexHome));
  });
  app.post('/api/sessions/:id/open-file', async (c) => {
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'cross-origin request rejected' }, 403);
    const row = cards.requireRow(c.req.param('id'), true);
    const input = asObject(await body(c));
    const roots = input.root === 'worktree' ? [await cards.worktreeRoot(row)] : [row.cwd, row.project_path];
    const target = await resolveOpenTarget(input.path, input.line, roots, launcher.homeDir);
    try {
      await fileOpener(cards.editor, target.path, target.line);
      return c.json({ opened: true, path: target.path, line: target.line, error: null });
    } catch (err) {
      return c.json({ opened: false, path: target.path, line: target.line, error: (err as Error).message || 'open failed' });
    }
  });
  app.post('/api/sessions/:id/seen', (c) => c.json(sessions.markSeen(c.req.param('id'))));
  app.post('/api/sessions/:id/message', async (c) => c.json(await sessions.sendMessage(c.req.param('id'), asObject(await body(c)).text)));
  app.delete('/api/sessions/:id', (c) => {
    sessions.remove(c.req.param('id'));
    return c.body(null, 204);
  });
  app.post('/api/agterm-children', async (c) => {
    const b = asObject(await body(c));
    const agtermSessionId = optStr(b.agtermSessionId);
    const parentSessionId = optStr(b.parentSessionId);
    if (!agtermSessionId || !parentSessionId) throw badRequest('agtermSessionId and parentSessionId are required');
    const paneRaw = (optStr(b.agtermPane) ?? 'left').toLowerCase();
    const pane = ['right', 'split', 'bottom'].includes(paneRaw) ? 'right' : 'left';
    sessions.registerAgtermChild({
      agtermSessionId,
      pane,
      parentSessionId,
      role: optStr(b.role)?.toLowerCase() ?? null,
      taskExtId: optStr(b.taskExtId) ?? null,
    });
    return c.body(null, 204);
  });
  app.post('/api/resolve-session', async (c) => {
    const b = asObject(await body(c));
    return c.json(
      await sessions.resolve({
        claudeSessionId: optStr(b.claudeSessionId),
        agtermSessionId: optStr(b.agtermSessionId),
        agtermPane: optStr(b.agtermPane),
        cwd: optStr(b.cwd),
      }),
    );
  });

  app.post('/api/votes', async (c) => c.json(await votes.create(await body(c))));
  app.get('/api/votes', (c) => {
    const status = c.req.query('status') || null;
    const projectRaw = c.req.query('projectId');
    const projectId = projectRaw ? Number(projectRaw) : null;
    if (projectId != null && !Number.isInteger(projectId)) throw badRequest('projectId must be a number');
    return c.json(votes.list(status, projectId));
  });
  app.get('/api/votes/:id', (c) => c.json(votes.require(c.req.param('id'))));
  app.post('/api/votes/:id/answer', async (c) => c.json(await votes.answer(c.req.param('id'), await body(c))));
  app.post('/api/votes/:id/close', (c) => c.json(votes.close(c.req.param('id'))));
  app.put('/api/votes/:id', async (c) => c.json(votes.update(c.req.param('id'), await body(c))));
  app.delete('/api/votes/:id', (c) => {
    votes.remove(c.req.param('id'));
    return c.body(null, 204);
  });
  app.post('/api/votes/:id/tasks', async (c) => c.json(cards.voteTasks(c.req.param('id'), await body(c))));
  app.get('/api/votes/:id/wait', async (c) => {
    const timeout = Number(c.req.query('timeout') ?? 600);
    const vote = await votes.wait(c.req.param('id'), Number.isFinite(timeout) ? timeout : 600, c.req.raw.signal);
    return vote ? c.json(vote) : c.body(null, 204);
  });

  app.get('/api/backlog', (c) => c.json(backlog.list()));
  app.post('/api/backlog', async (c) => c.json(await backlog.create(await body(c))));
  app.patch('/api/backlog/:id', async (c) => c.json(await backlog.update(c.req.param('id'), await body(c))));
  app.delete('/api/backlog/:id', (c) => {
    backlog.remove(c.req.param('id'));
    return c.body(null, 204);
  });

  app.put('/api/tasks/import', async (c) => c.json(await tasks.importStatus(await body(c))));
  app.patch('/api/tasks', async (c) => c.json(await tasks.patch(await body(c))));
  app.delete('/api/tasks', (c) => {
    const projectId = Number(c.req.query('projectId'));
    const extId = c.req.query('extId');
    if (!Number.isInteger(projectId) || !extId) throw badRequest('projectId and extId are required');
    tasks.remove(projectId, extId, c.req.query('cardId') || null);
    return c.body(null, 204);
  });

  app.get('/api/cards', async (c) => c.json(await cards.list(c.req.query('all') === '1')));
  app.patch('/api/cards/self', async (c) => c.json(await cards.patchSelf(await body(c))));
  app.get('/api/cards/:id', async (c) => c.json(await cards.detail(c.req.param('id'))));
  app.post('/api/cards/:id/seen', async (c) => {
    const { votes } = asObject(await body(c));
    return c.json(cards.seen(c.req.param('id'), votes == null ? undefined : asObject(votes)));
  });
  app.get('/api/launch/options', (c) => c.json(launcher.options()));
  app.post('/api/launch/pick', async (c) => c.json(await launcher.pick(await body(c))));
  app.post('/api/launch', async (c) => {
    const b = await body(c);
    const columnId = asObject(b).columnId;
    const column = columnId == null ? null : home.requireColumn(columnId);
    const result = await launcher.launch(b);
    if (column && !result.routedFrom) home.expect(column.id, result.agtermSessionId, result.agent);
    return c.json(result);
  });
  app.post('/api/launch/templates', async (c) => c.json(launcher.saveTemplate(await body(c))));
  app.delete('/api/launch/templates/:id', (c) => c.json(launcher.removeTemplate(c.req.param('id'))));
  app.get('/api/journal', async (c) => c.json(await journal.range(c.req.query('from'), c.req.query('to'))));
  app.get('/api/home', (c) => c.json(home.state()));
  app.put('/api/home/artifacts', async (c) => c.json(home.setArtifactsEnabled(asObject(await body(c)).enabled)));
  // With YouTrack configured, Card.issueId depends on the home column of the card (a column named YouTrack), so the cards that entered or left such a column are re-sent.
  const ytCards = () => home.cardsIn((col) => home.isYtColumn(col));
  const relink = <T>(change: () => T): T => {
    const before = ytCards();
    const result = change();
    const after = ytCards();
    for (const id of new Set([...before, ...after])) if (before.has(id) !== after.has(id)) sessions.broadcast(id);
    return result;
  };
  app.post('/api/home/columns', async (c) => {
    const b = await body(c);
    return c.json(relink(() => home.create(b)));
  });
  app.patch('/api/home/columns/:id', async (c) => {
    const b = await body(c);
    return c.json(relink(() => home.update(c.req.param('id'), b)));
  });
  app.delete('/api/home/columns/:id', (c) => c.json(relink(() => home.remove(c.req.param('id')))));
  app.post('/api/cards/:id/column', async (c) => {
    const id = c.req.param('id');
    cards.requireRow(id);
    const b = await body(c);
    return c.json(relink(() => home.bind(id, b)));
  });
  app.get('/api/cards/:id/diff', async (c) => c.json(await cards.diff(c.req.param('id'), { scope: c.req.query('scope') ?? null, from: c.req.query('from') ?? null, to: c.req.query('to') ?? null, since: c.req.query('since') ?? null })));
  app.get('/api/cards/:id/commits', async (c) => c.json(await cards.diffCommits(c.req.param('id'))));
  app.get('/api/cards/:id/file', async (c) => {
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'cross-origin request rejected' }, 403);
    const { data, mime } = await cards.diffFile(c.req.param('id'), { path: c.req.query('path'), oldPath: c.req.query('oldPath'), rev: c.req.query('rev'), scope: c.req.query('scope'), from: c.req.query('from'), to: c.req.query('to'), since: c.req.query('since') });
    return c.body(new Uint8Array(data), 200, {
      'Content-Type': mime,
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    });
  });
  app.post('/api/cards/:id/review', async (c) => c.json(await cards.review(c.req.param('id'), await body(c))));
  app.get('/api/cards/:id/reviews', async (c) => c.json(await cards.reviewState(c.req.param('id'), c.req.query('scope') === 'project')));
  app.post('/api/cards/:id/reviews/question', async (c) => c.json(await cards.reviewQuestion(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/reviews/rounds/:n/close', (c) => c.json({ round: cards.reviewCloseRound(c.req.param('id'), threadId(c.req.param('n'))) }));
  app.post('/api/cards/:id/reviews/threads/:tid/reply', async (c) => c.json(await cards.reviewUserReply(c.req.param('id'), threadId(c.req.param('tid')), await body(c))));
  app.post('/api/cards/:id/reviews/threads/:tid/close', async (c) => c.json(cards.reviewClose(c.req.param('id'), threadId(c.req.param('tid')), await body(c))));
  app.post('/api/review/reply', async (c) => c.json(cards.reviewAgentReply(await body(c))));
  app.get('/api/cards/:id/prereview', (c) => c.json(services.prereview.status(c.req.param('id'))));
  app.post('/api/cards/:id/prereview', async (c) => c.json(await services.prereview.start(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/prereview/resolve', async (c) => c.json(services.prereview.resolve(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/stop', async (c) => c.json(await cards.stop(c.req.param('id'))));
  app.get('/api/cards/:id/screen', async (c) => c.json(await cards.screen(c.req.param('id'))));
  const localOnly = async (c: Context, next: Next) => {
    const host = c.req.header('host');
    if (host && !isLocalAuthority(host)) return c.json({ error: 'terminal is available only on this mac' }, 403);
    await next();
  };
  app.post('/api/mailbox', localOnly, async (c) => {
    const input = asObject(await body(c));
    if (input.task !== undefined) await services.agterm.refresh?.();
    const peers = await services.mailbox.query(input);
    return c.json({ masterCwd: launcher.masterDir(), peers });
  });
  app.use('/api/cards/:id/terminal', localOnly);
  app.use('/api/cards/:id/terminal/*', localOnly);
  app.post('/api/cards/:id/terminal', async (c) => c.json(await terminals.open(c.req.param('id'))));
  app.delete('/api/cards/:id/terminal', async (c) => {
    await terminals.close(c.req.param('id'));
    return c.body(null, 204);
  });
  app.get('/api/cards/:id/terminal/screen', async (c) => c.json(await terminals.screen(c.req.param('id'))));
  app.post('/api/cards/:id/terminal/run', async (c) => {
    await terminals.run(c.req.param('id'), await body(c));
    return c.body(null, 204);
  });
  app.post('/api/cards/:id/terminal/interrupt', async (c) => {
    await terminals.interrupt(c.req.param('id'));
    return c.body(null, 204);
  });
  app.post('/api/cards/:id/terminal/focus', async (c) => {
    await terminals.focus(c.req.param('id'));
    return c.body(null, 204);
  });
  app.post('/api/cards/:id/focus', async (c) => c.json(await cards.focusTab(c.req.param('id'))));
  app.post('/api/cards/:id/open', async (c) => c.json(await cards.openDir(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/close', async (c) => c.json(await cards.closeTab(c.req.param('id'))));
  app.post('/api/cards/:id/remote-control', async (c) => c.json(await cards.remoteControl(c.req.param('id'))));
  app.post('/api/cards/:id/release-note', async (c) => c.json(await cards.releaseNote(c.req.param('id'))));
  app.post('/api/cards/:id/compact', async (c) => c.json(await cards.compact(c.req.param('id'))));
  app.post('/api/cards/:id/brief', async (c) => {
    const fresh = asObject(await body(c)).fresh === true;
    return c.json(await subtasks.brief(c.req.param('id'), fresh));
  });
  app.post('/api/cards/:id/subtasks', async (c) => c.json(await subtasks.create(c.req.param('id'), await body(c))));
  app.post('/api/uploads', async (c) => {
    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > UPLOAD_MAX_BYTES) throw badRequest(`image is larger than ${UPLOAD_MAX_BYTES / 1024 / 1024} MB`);
    return c.json(await uploads.save(Buffer.from(await c.req.arrayBuffer())));
  });
  const pushState = () => ({ available: services.push.enabled, on: services.push.on, switchable: services.push.switchable });
  app.get('/api/push', (c) => c.json(pushState()));
  app.put('/api/push', async (c) => {
    const b = (await body(c)) as { on?: unknown } | null;
    if (typeof b?.on !== 'boolean') throw badRequest('on must be a boolean');
    if (!services.push.switchable) throw badRequest('push is not switchable with an explicit ntfy target: remove the "push" block from config.json to turn it off');
    services.push.setOn(b.on);
    return c.json(pushState());
  });
  app.get('/api/awake', (c) => c.json(services.awake.state()));
  app.put('/api/awake', async (c) => {
    const b = (await body(c)) as { on?: unknown; minutes?: unknown } | null;
    if (typeof b?.on !== 'boolean') throw badRequest('on must be a boolean');
    if (!services.awake.available) throw badRequest('keeping the Mac awake needs /usr/bin/caffeinate');
    if (!b.on) return c.json(services.awake.stop());
    const minutes = b.minutes ?? null;
    if (minutes !== null && (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > AWAKE_MAX_MINUTES)) throw badRequest(`minutes must be an integer from 1 to ${AWAKE_MAX_MINUTES} or null`);
    return c.json(services.awake.start(minutes));
  });
  app.post('/api/push/test', async (c) => {
    if (!services.push.enabled) throw badRequest('push is off: add "push": { "ntfy": { "server": "...", "topic": "..." } } to config.json');
    if (!(await services.push.test())) throw new HttpError(502, 'ntfy did not accept the message');
    return c.json({ ok: true });
  });
  app.post(
    '/api/speech',
    bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: 'speech text too long' }, 413) }),
    async (c) => {
      const { data, mime } = await services.speech.generate(asObject(await body(c)).text, c.req.raw.signal);
      return c.body(new Uint8Array(data), 200, { 'Content-Type': mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    },
  );
  app.post(
    '/api/transcribe',
    bodyLimit({ maxSize: VOICE_MAX_BYTES, onError: (c) => c.json({ error: `audio is larger than ${VOICE_MAX_BYTES / 1024 / 1024} MB` }, 413) }),
    async (c) => c.json(await transcriber.transcribe(Buffer.from(await c.req.arrayBuffer()), c.req.header('content-type'), c.req.raw.signal)),
  );
  app.get('/api/uploads/:id', async (c) => {
    const { data, mime } = await uploads.read(c.req.param('id'));
    return c.body(new Uint8Array(data), 200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  });
  app.post('/api/child-questions', async (c) => c.json(await childAsks.ask(await body(c))));
  app.post('/api/child-questions/reply', async (c) => c.json(await childAsks.reply(await body(c))));
  app.post('/api/child-questions/escalate', async (c) => c.json(childAsks.escalate(await body(c))));
  app.post('/api/child-questions/:id/answer', async (c) => c.json(await childAsks.answer(c.req.param('id'), await body(c))));
  app.post('/api/shots', async (c) => c.json(await shots.add(await body(c))));
  app.get('/api/shots/:id', async (c) => {
    const { data, mime } = await shots.read(c.req.param('id'));
    return c.body(new Uint8Array(data), 200, {
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    });
  });
  app.delete('/api/shots/:id', (c) => {
    shots.remove(c.req.param('id'));
    return c.body(null, 204);
  });
  app.post('/api/artifacts', async (c) => c.json(await artifacts.add(await body(c))));
  app.get('/api/artifacts/:id/f/*', async (c) => {
    const id = c.req.param('id');
    const prefix = `/api/artifacts/${id}/f/`;
    const rel = decodeURIComponent(c.req.path.slice(c.req.path.indexOf(prefix) + prefix.length));
    const { data, mime, name } = await artifacts.read(id, rel);
    const headers: Record<string, string> = { 'Content-Type': mime, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
    // A page runs its scripts in a sandbox with its own origin: it can't call the board API as the user.
    if (mime.startsWith('text/html') || mime.startsWith('image/svg')) headers['Content-Security-Policy'] = 'sandbox allow-scripts allow-popups allow-forms allow-modals allow-downloads';
    if (c.req.query('download') === '1' || mime === 'application/octet-stream') headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
    return c.body(new Uint8Array(data), 200, headers);
  });
  app.post('/api/artifacts/:id/open', async (c) => {
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'cross-origin request rejected' }, 403);
    await artifacts.open(c.req.param('id'), asObject(await body(c)).reveal === true);
    return c.json({ ok: true });
  });
  app.delete('/api/artifacts/:id', (c) => {
    artifacts.remove(c.req.param('id'));
    return c.body(null, 204);
  });
  app.get('/api/local-image', async (c) => {
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'cross-origin request rejected' }, 403);
    const { data, mime } = await readLocalImage(c.req.query('path'), services.launcher.homeDir);
    return c.body(new Uint8Array(data), 200, {
      'Content-Type': mime,
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
    });
  });
  app.post('/api/cards/:id/dialog', async (c) => c.json(await dialogs.choose(cards.requireRow(c.req.param('id'), true), await body(c))));
  app.post('/api/cards/:id/answer', async (c) => c.json(await cards.answer(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/queue/:item', async (c) => {
    const id = c.req.param('id');
    await cards.queue.update(id, Number(c.req.param('item')), asObject(await body(c)));
    return c.json(cards.queue.list(id));
  });
  app.post('/api/cards/:id/message', async (c) => c.json(await cards.message(c.req.param('id'), await body(c))));
  app.get('/api/cards/:id/handoff-targets', (c) => c.json(cards.handoffTargets(c.req.param('id'))));
  app.post('/api/cards/:id/handoff-draft', async (c) => {
    const row = cards.requireRow(c.req.param('id'), true);
    const raw = await c.req.text();
    let input: unknown;
    try {
      input = raw === '' ? {} : JSON.parse(raw);
    } catch {
      throw badRequest('invalid JSON');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('expected an object');
    const { quote = '' } = asObject(input);
    if (typeof quote !== 'string' || quote.length > HANDOFF_QUOTE_LIMIT || (quote && !quote.trim())) throw badRequest('invalid quote');
    const chat = !quote && row.agent === 'kilo' ? await sessionChat(row, { limit: 300 }) : null;
    const sides = quote ? [] : await chatSides(row);
    return c.json(await services.summarizer.handoffDraft(row, c.req.raw.signal, { quote, chat: chat?.items, sides }));
  });
  app.post('/api/cards/:id/handoff', async (c) => c.json(await cards.handoff(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/suggestion', async (c) => {
    const { stoppedAt } = asObject(await body(c));
    const suggestion = await services.summarizer.suggestReply(cards.requireRow(c.req.param('id'), true), stoppedAt, c.req.raw.signal);
    return c.json({ suggestion });
  });
  app.post('/api/cards/:id/action', async (c) => c.json(await cards.action(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/commit', async (c) => c.json(await cards.commit(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/kb', async (c) => c.json(await cards.kb(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/resume', async (c) => c.json(await cards.resume(c.req.param('id'))));
  app.post('/api/cards/:id/title', async (c) => c.json(cards.rename(c.req.param('id'), await body(c))));
  app.post('/api/cards/:id/magic-title', async (c) => c.json(await services.naming.magic(c.req.param('id'))));
  app.post('/api/cards/:id/hide', async (c) => c.json(cards.hide(c.req.param('id'), await body(c))));
  app.delete('/api/cards/:id', async (c) => c.json(await cards.remove(c.req.param('id'))));
  app.post('/api/cards/:id/pin', async (c) => c.json(cards.pin(c.req.param('id'), await body(c))));

  app.get('/api/yt/board', async (c) => c.json(await youtrack.board(c.req.query('refresh') === '1')));
  app.get('/api/yt/issues/:id', async (c) => c.json(await youtrack.issue(c.req.param('id'))));
  app.post('/api/yt/issues/:id/move', async (c) => c.json(await youtrack.move(c.req.param('id'), asObject(await body(c)).column)));
  app.post('/api/yt/issues/:id/launch', async (c) => {
    const cwd = youtrack.launchCwd;
    if (!cwd) throw conflict('youtrack.cwd is not set in config.json');
    const issue = await youtrack.issue(c.req.param('id'));
    const { defaults } = launcher.options();
    return c.json(await launcher.start({ cwd, agent: defaults.agent, model: defaults.model, effort: defaults.effort, name: `${issue.id} ${issue.summary}`.slice(0, 40), prompt: issuePrompt(issue) }, { env: { AGC_ISSUE: issue.id } }));
  });

  app.get('/api/projects', (c) => c.json(projects.list()));
  app.get('/api/projects/:id/board', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id)) throw notFound('project not found');
    return c.json(await tasks.board(id));
  });

  app.get('/api/stream', (c) =>
    streamSSE(c, async (stream) => {
      const queue: StreamEvent[] = [];
      let wake: (() => void) | null = null;
      let closed = false;
      const off = bus.on((event) => {
        queue.push(event);
        wake?.();
      });
      const heartbeat = setInterval(() => {
        stream.write('event: ping\ndata:\n\n').catch(() => undefined);
      }, opts.heartbeatMs ?? 20_000);
      stream.onAbort(() => {
        closed = true;
        wake?.();
      });
      try {
        await stream.writeSSE({ data: JSON.stringify({ type: 'hello', serverTime: Date.now() } satisfies StreamEvent) });
        while (!closed && !stream.aborted) {
          if (!queue.length) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            wake = null;
            continue;
          }
          const event = queue.shift() as StreamEvent;
          await stream.writeSSE({ data: JSON.stringify(event) });
        }
      } finally {
        off();
        clearInterval(heartbeat);
      }
    }),
  );

  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  const remote = opts.remote ?? { url: null, name: null, color: null };
  const pwa = new PwaAssets(remote);
  app.get('/manifest.webmanifest', (c) => c.body(JSON.stringify(manifest(remote)), 200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' }));
  app.get('/icon.svg', (c) => c.body(iconSvg(iconColor(remote)), 200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' }));
  for (const name of PwaAssets.PNG_NAMES) {
    app.get(`/${name}`, (c) => c.body(new Uint8Array(pwa.png(name)), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' }));
  }

  app.get('*', async (c) => {
    const root = normalize(opts.webDist);
    const index = join(root, 'index.html');
    if (!(await isFile(index))) {
      return c.text('agents-control: frontend is not built, run `npm run build -w web`', 200);
    }
    let rel: string;
    try {
      rel = decodeURIComponent(c.req.path);
    } catch {
      rel = '/';
    }
    const target = normalize(join(root, rel));
    let file = index;
    if (target.startsWith(root + sep) && (await isFile(target))) file = target;
    else if (extname(rel) && !rel.endsWith('.html')) return c.text('not found', 404);
    const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
    if (file === index) return c.body(brandIndex(await readFile(file, 'utf8'), remote), 200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    const cache = rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    return c.body(await readFile(file), 200, { 'Content-Type': type, 'Cache-Control': cache });
  });

  return app;
}
