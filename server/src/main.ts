import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { CodexThreads } from './codex.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { AgtermWatcher, type AgtermSnapshot } from './agterm.js';
import { createApp, createServices } from './app.js';
import { loadConfig, saveLang, styleRules } from './config.js';
import { setLang, type Lang } from '../../shared/i18n.js';
import { caffeinateBin } from './awake.js';
import { openDb, pruneEvents } from './db.js';
import { execGit } from './git.js';
import { RemoteGate } from './remoteauth.js';
import { secureDataDir } from './modes.js';
import { EMPTY_GRACE_MS } from './sessions.js';
import { CliSummaryRunner } from './summarizer.js';
import { scriptRunner } from './prereview.js';
import { pruneVoiceTmp } from './voice.js';

function log(msg: string): void {
  process.stdout.write(`${new Date().toISOString()} ${msg}\n`);
}

const config = loadConfig();
setLang(config.lang);
mkdirSync(config.home, { recursive: true, mode: 0o700 });
mkdirSync(config.tmpDir, { recursive: true, mode: 0o700 });
const db = openDb(config.dbPath);
secureDataDir(config.home);
const pruned = pruneEvents(db);
if (pruned) log(`pruned ${pruned} old events`);

let onSnapshot: (s: AgtermSnapshot) => Promise<void> = async () => undefined;
let onLost: () => void = () => undefined;
const watcher = new AgtermWatcher({
  bin: config.agtermctl,
  codex: new CodexThreads(process.env.CODEX_HOME ?? join(homedir(), '.codex')),
  log,
  onSnapshot: (s) => onSnapshot(s),
  onLost: () => onLost(),
});

const services = createServices({
  db,
  agterm: watcher,
  git: execGit(),
  port: config.port,
  agcBin: config.agcBin,
  agtermctl: config.agtermctl,
  log,
  launch: config.launch,
  youtrack: config.youtrack,
  homeBoard: config.homeBoard,
  pipeline: config.pipeline,
  worktreeGit: execGit(120_000),
  editor: config.editor,
  uploadsDir: join(config.home, 'uploads'),
  shotsDir: join(config.home, 'shots'),
  push: config.push,
  awake: { bin: caffeinateBin(), stateFile: join(config.home, 'awake.json') },
  publicUrl: config.remote.url,
  machine: config.remote.name,
  voice: config.voice,
  openaiToken: config.openaiToken,
  tmpDir: config.tmpDir,
  styleRules: () => styleRules(config.home),
  prereview: { dir: join(config.home, 'prereview'), runner: scriptRunner(join(config.repoRoot, 'skills', 'ag-review', 'scripts', 'ag-review.sh'), { agtermctl: config.agtermctl }) },
  summarizer: {
    enabled: config.summarizer.enabled,
    runner: config.summarizer.enabled ? new CliSummaryRunner(config.tmpDir, undefined, undefined, { claude: config.summarizer.claudeModel, codex: config.summarizer.codexModel }) : null,
    settleMs: 4000,
    renameSession: config.summarizer.renameSession,
  },
});
onSnapshot = async (s) => {
  await services.sessions.syncAgterm(s);
  services.terminals.sync(s);
  void services.mailbox.sync(s);
};
let mailTimer: NodeJS.Timeout | undefined;
services.bus.on((event) => {
  if (event.type !== 'session.updated' || mailTimer) return;
  mailTimer = setTimeout(() => {
    mailTimer = undefined;
    const snapshot = watcher.current();
    if (snapshot) void services.mailbox.sync(snapshot);
  }, 1200);
  mailTimer.unref();
});
services.awake.resume();
onLost = () => services.sessions.refreshReachability();

const prunedVoice = pruneVoiceTmp(config.tmpDir);
if (prunedVoice) log(`removed ${prunedVoice} leftover voice temp dirs`);
const prunedUploads = services.uploads.prune();
if (prunedUploads) log(`pruned ${prunedUploads} old uploads`);
const prunedShots = services.shots.prune();
if (prunedShots) log(`pruned ${prunedShots} old screenshots`);
services.backlog.prune();

const pruneEmpty = () => {
  try {
    const gone = services.sessions.pruneEmpty();
    if (gone.length) log(`removed ${gone.length} empty sessions`);
  } catch (err) {
    log(`empty session prune failed: ${(err as Error).message}`);
  }
};
pruneEmpty();
setInterval(pruneEmpty, EMPTY_GRACE_MS).unref();

/** Language switch from the interface: config.json first, then skills and rules of the new language. */
function onLang(lang: Lang): void {
  saveLang(config.home, lang);
  const child = spawn(process.execPath, [join(config.repoRoot, 'install', 'install.mjs'), '--links-only'], { stdio: 'ignore', env: { ...process.env, AGC_HOME: config.home } });
  child.on('error', (err) => log(`relink after language switch failed: ${err.message}`));
  child.on('exit', (code) => log(code === 0 ? `language is ${lang}, skills and rules relinked` : `relink after language switch exited with ${code}`));
}

// The Vite dev server is another origin. It may write to the API only when the service is started for development: AGC_WEB_PORT=5178.
const webPort = Number(process.env.AGC_WEB_PORT) || null;
const app = createApp(services, { onLang, version: config.version, dataDir: config.home, webDist: config.webDist, log, originPorts: webPort ? [config.port, webPort] : [config.port], remote: config.remote });

const pruneTimer = setInterval(() => {
  try {
    const n = pruneEvents(db);
    if (n) log(`pruned ${n} old events`);
    const u = services.uploads.prune();
    if (u) log(`pruned ${u} old uploads`);
    const sh = services.shots.prune();
    if (sh) log(`pruned ${sh} old screenshots`);
    services.backlog.prune();
  } catch (err) {
    log(`prune failed: ${(err as Error).message}`);
  }
}, 24 * 3600 * 1000);
pruneTimer.unref();

const queueTimer = setInterval(() => {
  void services.cards.queue.tick().catch((e: Error) => log(`message queue failed: ${e.message}`));
}, 1000);
queueTimer.unref();

const childAskTimer = setInterval(() => {
  try {
    services.childAsks.tick();
  } catch (err) {
    log(`child questions tick failed: ${(err as Error).message}`);
  }
}, 60 * 1000);
childAskTimer.unref();

const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: config.port }, (info) => {
  log(`agents-control ${config.version} listening on http://127.0.0.1:${info.port} (data ${config.home}, agtermctl ${config.agtermctl ?? 'not found'}, summarizer ${config.summarizer.enabled ? 'on' : 'off'}, push ${config.push.ntfy ? 'ntfy' : 'off'}, voice ${services.transcriber.available ? 'on' : 'off'})`);
  void services.sessions.recoverQueueStops().catch((e: Error) => log(`message queue recovery failed: ${e.message}`)).finally(() => {
    if (!stopping) watcher.start();
  });
  services.summarizer.start();
  services.dialogs.start();
  services.pipeline.start();
});

const entry = config.remoteEntry;
const gate = entry && config.remote.url ? new RemoteGate({ url: config.remote.url, user: entry.user, password: entry.password, name: config.remote.name, log }) : null;
const remoteServer =
  entry && gate
    ? serve({ fetch: (req, env) => gate.handle(req, (r) => app.fetch(r, env)), hostname: '127.0.0.1', port: entry.port }, (info) => {
        log(`remote entry for ${config.remote.url} listening on http://127.0.0.1:${info.port}`);
      })
    : null;
remoteServer?.on('error', (err) => log(`remote entry error: ${err.message}`));

server.on('error', (err) => {
  log(`server error: ${err.message}`);
  process.exit(1);
});

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log(`${signal} received, shutting down`);
  watcher.stop();
  services.summarizer.stop();
  services.dialogs.stop();
  services.pipeline.stop();
  services.feed.stop();
  services.push.stop();
  services.awake.shutdown();
  clearInterval(queueTimer);
  clearInterval(pruneTimer);
  const force = setTimeout(() => {
    db.close();
    process.exit(0);
  }, 2000);
  force.unref();
  remoteServer?.close();
  (remoteServer as unknown as { closeAllConnections?: () => void } | null)?.closeAllConnections?.();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  const s = server as unknown as { closeAllConnections?: () => void };
  s.closeAllConnections?.();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
