import { FakeAgterm } from '../src/agterm.js';
import { createApp, createServices, type ServicesOptions } from '../src/app.js';
import { openDb } from '../src/db.js';
import type { GitRunner } from '../src/git.js';
import type { DirOpener } from '../src/cards.js';
import type { FileOpener } from '../src/openfile.js';
import type { HomeConfig } from '../src/home.js';
import type { FolderPicker, LaunchConfig } from '../src/launch.js';
import type { PipelineConfig } from '../src/pipeline.js';
import type { SummaryRunner } from '../src/summarizer.js';
import type { Fetcher, YoutrackConfig } from '../src/youtrack.js';
import type { VoiceConfig, VoiceRunner } from '../src/voice.js';
import { noPr, type PrLookup } from '../src/pr.js';

export const noGit: GitRunner = async () => ({ code: 128, stdout: '' });

export interface SetupOptions {
  git?: GitRunner;
  webDist?: string;
  cardDebounceMs?: number;
  summarizer?: { runner: SummaryRunner; minIntervalMs?: number; periodicMs?: number; concurrency?: number; renameSession?: boolean };
  home?: string;
  codexHome?: string;
  kiloDb?: string;
  launch?: LaunchConfig;
  youtrack?: YoutrackConfig;
  ytFetch?: Fetcher;
  prLookup?: PrLookup;
  homeBoard?: HomeConfig;
  picker?: FolderPicker;
  opener?: DirOpener;
  fileOpener?: FileOpener;
  artifactOpener?: (args: string[]) => Promise<void>;
  editor?: string | null;
  uploadsDir?: string;
  pipeline?: PipelineConfig;
  pipelineDelayMs?: number;
  voice?: VoiceConfig;
  voiceRunner?: VoiceRunner;
  openaiToken?: string;
  speechRunner?: ServicesOptions['speechRunner'];
  tmpDir?: string;
  awake?: ServicesOptions['awake'];
  prereview?: ServicesOptions['prereview'];
  styleRules?: boolean;
}

export function setup(opts: SetupOptions = {}) {
  const db = openDb(':memory:');
  const agterm = new FakeAgterm();
  const services = createServices({
    db,
    agterm,
    git: opts.git ?? noGit,
    port: 7799,
    agcBin: '~/.agents-control/bin/agc',
    cardDebounceMs: opts.cardDebounceMs ?? 5,
    terminalSettleMs: 5,
    home: opts.home,
    codexHome: opts.codexHome,
    kiloDb: opts.kiloDb ?? '/nonexistent/kilo.db',
    launch: opts.launch,
    youtrack: opts.youtrack,
    ytFetch: opts.ytFetch,
    prLookup: opts.prLookup ?? noPr,
    homeBoard: opts.homeBoard,
    picker: opts.picker,
    opener: opts.opener,
    fileOpener: opts.fileOpener,
    artifactOpener: opts.artifactOpener,
    editor: opts.editor,
    uploadsDir: opts.uploadsDir,
    pipeline: opts.pipeline,
    pipelineDelayMs: opts.pipelineDelayMs ?? 0,
    autocloseDelayMs: 0,
    voice: opts.voice,
    voiceRunner: opts.voiceRunner,
    openaiToken: opts.openaiToken,
    speechRunner: opts.speechRunner,
    awake: opts.awake,
    styleRules: () => opts.styleRules === true,
    tmpDir: opts.tmpDir,
    prereview: opts.prereview,
    summarizer: opts.summarizer ? { enabled: true, ...opts.summarizer } : { enabled: false, runner: null },
  });
  const app = createApp(services, { version: 'test', dataDir: '/tmp/agc-test', webDist: opts.webDist ?? '/nonexistent/web/dist', heartbeatMs: 50 });
  const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async <T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T }> => {
    const res = await req(method, path, body, headers);
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  };
  return { db, agterm, services, app, req, json };
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
