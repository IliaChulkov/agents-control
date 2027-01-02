import { execFile } from 'node:child_process';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { HttpError, badRequest } from './errors.js';
import { expandHome } from './launch.js';

export const VOICE_MAX_BYTES = 25 * 1024 * 1024;
export const VOICE_MAX_SECONDS = 600;
export const VOICE_QUEUE_MAX = 4;
export const FFMPEG_TIMEOUT_MS = 30_000;
export const WHISPER_TIMEOUT_MS = 180_000;
export const BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];
/** Folders searched for a whisper model after `voice.modelDirs` of config.json: the model folder of the OpenSuperWhisper app, for installs that already keep models there. */
export const MODEL_DIRS = ['~/Library/Application Support/ru.starmel.OpenSuperWhisper/whisper-models'];
export const TINYASR_DIRS = ['/Applications/OpenSuperWhisper.app/Contents/Helpers'];
const MODEL_PREFERENCE = ['ggml-large-v3-turbo.bin', 'ggml-large-v3-turbo-q8_0.bin', 'ggml-large-v3-turbo-q5_0.bin', 'ggml-large-v3.bin'];

export interface VoiceConfig {
  enabled: boolean;
  model: string | null;
  whisper: string | null;
  tinyasr: string | null;
  ffmpeg: string | null;
  language: string;
  prompt: string | null;
  modelDirs: string[];
  binDirs: string[];
}

export interface VoicePaths {
  model: string;
  engine: string;
  ffmpeg: string;
}

export type VoiceRunner = (bin: string, args: string[], timeoutMs: number, signal?: AbortSignal, input?: Buffer) => Promise<{ stdout: string; stderr: string }>;

export const VOICE_OFF: VoiceConfig = { enabled: false, model: null, whisper: null, tinyasr: null, ffmpeg: null, language: 'auto', prompt: null, modelDirs: [], binDirs: [] };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function language(value: unknown): string {
  const t = text(value)?.toLowerCase();
  return t && /^(auto|[a-z]{2,3})$/.test(t) ? t : 'auto';
}

export function voiceConfig(file: Record<string, unknown>, home = homedir()): VoiceConfig {
  const raw = file.voice != null && typeof file.voice === 'object' && !Array.isArray(file.voice) ? (file.voice as Record<string, unknown>) : {};
  const path = (value: unknown) => {
    const t = text(value);
    return t ? expandHome(t, home) : null;
  };
  return {
    enabled: raw.enabled !== false,
    model: path(raw.model),
    whisper: path(raw.whisper),
    tinyasr: path(raw.tinyasr),
    ffmpeg: path(raw.ffmpeg),
    language: language(raw.language),
    prompt: text(raw.prompt),
    modelDirs: [...new Set([...(Array.isArray(raw.modelDirs) ? raw.modelDirs : []).map(path).filter((d): d is string => !!d), ...MODEL_DIRS.map((d) => expandHome(d, home))])],
    binDirs: BIN_DIRS,
  };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function findModel(dirs: string[]): string | null {
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of MODEL_PREFERENCE) if (names.includes(name) && isFile(join(dir, name))) return join(dir, name);
    const rest = names
      .filter((n) => /^ggml-.+\.bin$/.test(n) && !n.includes('silero') && isFile(join(dir, n)))
      .map((n) => ({ path: join(dir, n), size: statSync(join(dir, n)).size }))
      .sort((a, b) => b.size - a.size);
    if (rest.length) return rest[0].path;
  }
  return null;
}

export function findBin(explicit: string | null, name: string, dirs: string[]): string | null {
  if (explicit) return isAbsolute(explicit) && isFile(explicit) ? explicit : null;
  for (const dir of dirs) {
    const p = join(dir, name);
    if (isFile(p)) return p;
  }
  return null;
}

function isTinyasr(model: string | null): boolean {
  return !!model?.endsWith('.tzf');
}

export function resolveVoice(cfg: VoiceConfig): { paths: VoicePaths | null; missing: string[] } {
  if (!cfg.enabled) return { paths: null, missing: ['disabled'] };
  const model = cfg.model ? (isFile(cfg.model) ? cfg.model : null) : findModel(cfg.modelDirs);
  const tiny = isTinyasr(cfg.model);
  const engine = tiny ? findBin(cfg.tinyasr, 'osw-tinyasr', TINYASR_DIRS) : findBin(cfg.whisper, 'whisper-cli', cfg.binDirs);
  const ffmpeg = findBin(cfg.ffmpeg, 'ffmpeg', cfg.binDirs);
  const missing = [!model && 'model', !engine && (tiny ? 'osw-tinyasr' : 'whisper-cli'), !ffmpeg && 'ffmpeg'].filter((m): m is string => !!m);
  return { paths: model && engine && ffmpeg ? { model, engine, ffmpeg } : null, missing };
}

export class VoiceRunError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
  ) {
    super(message);
  }
}

export function tinyasrReply(stdout: string): string {
  const raw = Buffer.from(stdout, 'latin1');
  let reply = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i++] < 100) continue;
    if (i + 4 > raw.length) break;
    const end = i + 4 + raw.readUInt32LE(i);
    reply = raw.toString('utf8', i + 4, end);
    i = end;
  }
  return reply;
}

export const execVoice: VoiceRunner = (bin, args, timeoutMs, signal, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(bin, args, { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: input ? 'latin1' : 'utf8', signal }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout, stderr });
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      const last = String(stderr || (input && tinyasrReply(stdout)) || e.message).trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 300);
      reject(new VoiceRunError(last || 'failed', e.killed === true));
    });
    if (input) {
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    }
  });

const EXT: [RegExp, string][] = [
  [/webm/, 'webm'],
  [/ogg|opus/, 'ogg'],
  [/mp4|m4a|aac/, 'm4a'],
  [/mpeg|mp3/, 'mp3'],
  [/wav/, 'wav'],
];

function extOf(mime: string | null | undefined): string {
  const m = (mime ?? '').toLowerCase();
  return EXT.find(([re]) => re.test(m))?.[1] ?? 'bin';
}

export function cleanTranscript(raw: string): string {
  return raw
    .replace(/\[(BLANK_AUDIO|MUSIC|SOUND|NOISE|silence)\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function pruneVoiceTmp(dir: string): number {
  let n = 0;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith('agc-voice-')) continue;
      rmSync(join(dir, name), { recursive: true, force: true });
      n++;
    }
  } catch {
    return n;
  }
  return n;
}

export class Transcriber {
  private chain: Promise<unknown> = Promise.resolve();
  private pending = 0;

  constructor(
    private readonly cfg: VoiceConfig,
    private readonly opts: { tmpDir?: string; run?: VoiceRunner; log?: (msg: string) => void; queueMax?: number } = {},
  ) {}

  get language(): string {
    return this.cfg.language;
  }

  get available(): boolean {
    return resolveVoice(this.cfg).paths != null;
  }

  get queued(): number {
    return this.pending;
  }

  transcribe(data: Buffer, mime?: string | null, signal?: AbortSignal): Promise<{ text: string; ms: number }> {
    if (!data.length) return Promise.reject(badRequest('audio is empty'));
    if (data.length > VOICE_MAX_BYTES) return Promise.reject(new HttpError(413, `audio is larger than ${VOICE_MAX_BYTES / 1024 / 1024} MB`));
    const { paths, missing } = resolveVoice(this.cfg);
    if (!paths) return Promise.reject(new HttpError(503, `voice input is not available: no ${missing.join(', ')}`));
    if (this.pending >= (this.opts.queueMax ?? VOICE_QUEUE_MAX)) return Promise.reject(new HttpError(503, 'transcriber is busy, try again later'));
    this.pending++;
    const job = this.chain.then(() => {
      if (signal?.aborted) throw badRequest('request aborted');
      return this.run(paths, data, mime, signal);
    });
    this.chain = job.catch(() => undefined);
    return job.finally(() => {
      this.pending--;
    });
  }

  private async run(paths: VoicePaths, data: Buffer, mime: string | null | undefined, signal?: AbortSignal): Promise<{ text: string; ms: number }> {
    const run = this.opts.run ?? execVoice;
    const started = Date.now();
    const dir = await mkdtemp(join(this.opts.tmpDir ?? tmpdir(), 'agc-voice-'));
    try {
      const input = join(dir, `input.${extOf(mime)}`);
      const tiny = isTinyasr(paths.model);
      const audio = join(dir, tiny ? 'audio.f32' : 'audio.wav');
      await writeFile(input, data, { mode: 0o600 });
      try {
        await run(paths.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-t', String(VOICE_MAX_SECONDS), '-ar', '16000', '-ac', '1', ...(tiny ? ['-c:a', 'pcm_f32le', '-f', 'f32le'] : ['-c:a', 'pcm_s16le']), audio], FFMPEG_TIMEOUT_MS, signal);
      } catch (e) {
        if (signal?.aborted) throw badRequest('request aborted');
        if (e instanceof VoiceRunError && e.timedOut) throw new HttpError(504, 'audio conversion timed out');
        throw badRequest(`could not decode audio: ${(e as Error).message}`);
      }
      let raw: string;
      try {
        raw = tiny ? await this.tinyasr(run, paths, audio, signal) : await this.whisper(run, paths, audio, join(dir, 'out'), signal);
      } catch (e) {
        if (signal?.aborted) throw badRequest('request aborted');
        if (e instanceof VoiceRunError && e.timedOut) throw new HttpError(504, 'transcription timed out');
        throw new HttpError(502, `${tiny ? 'tinyasr' : 'whisper'} failed: ${(e as Error).message}`);
      }
      const ms = Date.now() - started;
      this.opts.log?.(`[voice] ${data.length} bytes transcribed in ${ms} ms by ${basename(paths.model)}`);
      return { text: cleanTranscript(raw), ms };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async whisper(run: VoiceRunner, paths: VoicePaths, wav: string, out: string, signal?: AbortSignal): Promise<string> {
    const args = ['-m', paths.model, '-f', wav, '-l', this.cfg.language, '-nt', '-np', '-otxt', '-of', out];
    if (this.cfg.prompt) args.push('--prompt', this.cfg.prompt);
    const { stdout } = await run(paths.engine, args, WHISPER_TIMEOUT_MS, signal);
    return readFile(`${out}.txt`, 'utf8').catch(() => stdout);
  }

  private async tinyasr(run: VoiceRunner, paths: VoicePaths, pcm: string, signal?: AbortSignal): Promise<string> {
    const samples = await readFile(pcm);
    const prompt = Buffer.from(this.cfg.prompt ?? '');
    const count = Math.floor(samples.length / 4);
    const header = Buffer.from(`${this.cfg.language} ${count} 4 0 ${prompt.length}\n`);
    const pack = basename(paths.model);
    const args = [dirname(paths.model), '4', `${pack}:${pack.replace('.tzf', '').replaceAll('-', ',')}`];
    const { stdout } = await run(paths.engine, args, WHISPER_TIMEOUT_MS, signal, Buffer.concat([header, prompt, samples.subarray(0, count * 4)]));
    const reply = tinyasrReply(stdout);
    return reply.slice(reply.indexOf('\n') + 1).trim().replace(/\.{3}$/, '.');
  }
}
