import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { loadConfig } from './config.js';
import { HttpError } from './errors.js';
import { Transcriber, VOICE_MAX_BYTES, VOICE_OFF, VoiceRunError, cleanTranscript, findModel, pruneVoiceTmp, resolveVoice, voiceConfig, type VoiceConfig, type VoiceRunner } from './voice.js';

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function fakeVoice() {
  const root = tmp('agc-voice-test-');
  const bin = join(root, 'bin');
  const models = join(root, 'models');
  const work = join(root, 'work');
  mkdirSync(bin);
  mkdirSync(models);
  mkdirSync(work);
  writeFileSync(join(models, 'ggml-large-v3-turbo.bin'), 'model');
  script(
    join(bin, 'ffmpeg'),
    `echo "$@" > "${root}/ffmpeg-args"
in=""
while [ $# -gt 1 ]; do
  if [ "$1" = "-i" ]; then in="$2"; fi
  shift
done
if grep -q BROKEN "$in"; then echo "Invalid data found when processing input" >&2; exit 1; fi
cp "$in" "$1"`,
  );
  script(
    join(bin, 'whisper-cli'),
    `echo "$@" > "${root}/whisper-args"
of=""
f=""
while [ $# -gt 0 ]; do
  case "$1" in
    -of) of="$2"; shift ;;
    -f) f="$2"; shift ;;
  esac
  shift
done
if grep -q CRASH "$f"; then echo "failed to load model" >&2; exit 3; fi
cat "$f" > "$of.txt"`,
  );
  const frame = (code: number, text: string) => {
    const head = Buffer.alloc(5, code);
    head.writeUInt32LE(Buffer.byteLength(text), 1);
    return Buffer.concat([head, Buffer.from(text)]);
  };
  writeFileSync(join(root, 'tinyasr-ok'), Buffer.concat([frame(100, 'ready'), Buffer.from([50]), frame(100, 'ru\nОткрой pull request...')]));
  writeFileSync(join(root, 'tinyasr-error'), Buffer.concat([frame(100, 'ready'), frame(101, 'Language not installed')]));
  script(
    join(bin, 'osw-tinyasr'),
    `echo "$@" > "${root}/tinyasr-args"
cat > "${root}/tinyasr-stdin"
if grep -q CRASH "${root}/tinyasr-stdin"; then cat "${root}/tinyasr-error"; exit 1; fi
cat "${root}/tinyasr-ok"`,
  );
  const cfg: VoiceConfig = { ...VOICE_OFF, enabled: true, modelDirs: [models], binDirs: [bin] };
  return { root, bin, models, work, cfg, args: (name: string) => readFileSync(join(root, `${name}-args`), 'utf8') };
}

async function failure(p: Promise<unknown>): Promise<HttpError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpError) return e;
    throw e;
  }
  throw new Error('expected a failure');
}

describe('voice config', () => {
  it('defaults to auto language and OpenSuperWhisper models', () => {
    const cfg = voiceConfig({}, '/Users/me');
    expect(cfg).toMatchObject({ enabled: true, model: null, whisper: null, ffmpeg: null, language: 'auto', prompt: null });
    expect(cfg.modelDirs).toEqual(['/Users/me/Library/Application Support/ru.starmel.OpenSuperWhisper/whisper-models']);
    expect(cfg.binDirs).toEqual(['/opt/homebrew/bin', '/usr/local/bin']);
  });

  it('reads the voice block and expands ~', () => {
    const cfg = voiceConfig({ voice: { model: '~/models/ggml-small.bin', whisper: ' /bin/whisper ', ffmpeg: '/bin/ffmpeg', language: 'RU', prompt: ' ветка, тесты ' } }, '/Users/me');
    expect(cfg).toMatchObject({ model: '/Users/me/models/ggml-small.bin', whisper: '/bin/whisper', ffmpeg: '/bin/ffmpeg', language: 'ru', prompt: 'ветка, тесты' });
  });

  it('ignores a bad language and a non-object block, and can be turned off', () => {
    expect(voiceConfig({ voice: { language: 'russian!' } }).language).toBe('auto');
    expect(voiceConfig({ voice: ['x'] }).enabled).toBe(true);
    expect(voiceConfig({ voice: { enabled: false } }).enabled).toBe(false);
    // voice.modelDirs go first, the folder of the OpenSuperWhisper app stays as the last place to look.
    expect(voiceConfig({ voice: { modelDirs: ['~/models', ' /opt/whisper ', 7, ''] } }, '/Users/me').modelDirs).toEqual(['/Users/me/models', '/opt/whisper', '/Users/me/Library/Application Support/ru.starmel.OpenSuperWhisper/whisper-models']);
  });

  it('loadConfig reads voice from config.json', () => {
    const home = tmp('agc-cfg-');
    writeFileSync(join(home, 'config.json'), JSON.stringify({ voice: { language: 'en', model: '/m.bin' } }));
    expect(loadConfig({ AGC_HOME: home }).voice).toMatchObject({ language: 'en', model: '/m.bin' });
  });
});

describe('voice discovery', () => {
  it('prefers large-v3-turbo, then the largest ggml model', () => {
    const dir = tmp('agc-models-');
    expect(findModel([dir])).toBeNull();
    writeFileSync(join(dir, 'ggml-small.bin'), 'x'.repeat(10));
    writeFileSync(join(dir, 'ggml-medium.bin'), 'x'.repeat(100));
    writeFileSync(join(dir, 'ggml-silero-v5.bin'), 'x'.repeat(1000));
    writeFileSync(join(dir, 'notes.txt'), 'x'.repeat(5000));
    expect(findModel([dir])).toBe(join(dir, 'ggml-medium.bin'));
    writeFileSync(join(dir, 'ggml-large-v3-turbo.bin'), 'x');
    expect(findModel(['/nonexistent', dir])).toBe(join(dir, 'ggml-large-v3-turbo.bin'));
  });

  it('finds binaries in bin dirs and lists what is missing', () => {
    const f = fakeVoice();
    expect(resolveVoice(f.cfg).paths).toEqual({ model: join(f.models, 'ggml-large-v3-turbo.bin'), engine: join(f.bin, 'whisper-cli'), ffmpeg: join(f.bin, 'ffmpeg') });
    expect(resolveVoice({ ...f.cfg, binDirs: [] })).toEqual({ paths: null, missing: ['whisper-cli', 'ffmpeg'] });
    expect(resolveVoice({ ...f.cfg, modelDirs: [] }).missing).toEqual(['model']);
    expect(resolveVoice({ ...f.cfg, model: '/nonexistent/m.bin' }).missing).toEqual(['model']);
    expect(resolveVoice({ ...f.cfg, whisper: 'whisper-cli' }).missing).toEqual(['whisper-cli']);
    expect(resolveVoice({ ...f.cfg, enabled: false }).paths).toBeNull();
    expect(resolveVoice(VOICE_OFF).paths).toBeNull();
  });

  it('cleans whisper markers', () => {
    expect(cleanTranscript(' [BLANK_AUDIO]\n')).toBe('');
    expect(cleanTranscript(' Привет,\n проверь ветку. [MUSIC] ')).toBe('Привет, проверь ветку.');
  });
});

describe('transcriber', () => {
  it('converts with ffmpeg, runs whisper and removes temp files', async () => {
    const f = fakeVoice();
    const t = new Transcriber({ ...f.cfg, language: 'ru', prompt: 'agc' }, { tmpDir: f.work });
    expect(t.available).toBe(true);
    const res = await t.transcribe(Buffer.from(' Привет, проверь ветку [BLANK_AUDIO]\n'), 'audio/webm;codecs=opus');
    expect(res.text).toBe('Привет, проверь ветку');
    expect(f.args('ffmpeg')).toMatch(/-i \S+\/input\.webm .*-ar 16000 -ac 1 .*\/audio\.wav\n?$/);
    expect(f.args('whisper')).toContain(`-m ${join(f.models, 'ggml-large-v3-turbo.bin')}`);
    expect(f.args('whisper')).toContain('-l ru -nt -np -otxt');
    expect(f.args('whisper')).toContain('--prompt agc');
    expect(readdirSync(f.work)).toEqual([]);
    await t.transcribe(Buffer.from('x'), 'audio/mp4');
    expect(f.args('ffmpeg')).toContain('input.m4a');
  });

  it('runs a .tzf model through the tinyasr helper', async () => {
    const f = fakeVoice();
    const model = join(f.models, 'en-ru-uk.tzf');
    const cfg = { ...f.cfg, model, tinyasr: join(f.bin, 'osw-tinyasr'), language: 'ru', prompt: 'ветка' };
    expect(resolveVoice(cfg).missing).toEqual(['model']);
    writeFileSync(model, 'model');
    expect(resolveVoice({ ...cfg, tinyasr: '/nonexistent/osw-tinyasr' }).missing).toEqual(['osw-tinyasr']);
    const t = new Transcriber(cfg, { tmpDir: f.work });
    expect((await t.transcribe(Buffer.from('12345678'), 'audio/webm')).text).toBe('Открой pull request.');
    expect(f.args('ffmpeg')).toMatch(/-ar 16000 -ac 1 -c:a pcm_f32le -f f32le .*\/audio\.f32\n?$/);
    expect(f.args('tinyasr')).toBe(`${f.models} 4 en-ru-uk.tzf:en,ru,uk\n`);
    expect(readFileSync(join(f.root, 'tinyasr-stdin'), 'utf8')).toBe('ru 2 4 0 10\nветка12345678');
    const crash = await failure(t.transcribe(Buffer.from('CRASH...')));
    expect(crash.status).toBe(502);
    expect(crash.message).toBe('tinyasr failed: Language not installed');
    expect(readdirSync(f.work)).toEqual([]);
  });

  it('maps failures to http errors and still cleans up', async () => {
    const f = fakeVoice();
    const t = new Transcriber(f.cfg, { tmpDir: f.work });
    expect((await failure(t.transcribe(Buffer.alloc(0)))).status).toBe(400);
    expect((await failure(t.transcribe(Buffer.alloc(VOICE_MAX_BYTES + 1)))).status).toBe(413);
    const broken = await failure(t.transcribe(Buffer.from('BROKEN'), 'audio/webm'));
    expect(broken.status).toBe(400);
    expect(broken.message).toContain('Invalid data found');
    const crash = await failure(t.transcribe(Buffer.from('CRASH'), 'audio/webm'));
    expect(crash.status).toBe(502);
    expect(crash.message).toContain('failed to load model');
    expect(readdirSync(f.work)).toEqual([]);
    const off = await failure(new Transcriber({ ...f.cfg, binDirs: [] }).transcribe(Buffer.from('x')));
    expect(off.status).toBe(503);
    expect(off.message).toContain('whisper-cli');
  });

  it('reports timeouts as 504', async () => {
    const f = fakeVoice();
    const run: VoiceRunner = async (bin) => {
      if (bin.endsWith('whisper-cli')) throw new VoiceRunError('killed', true);
      return { stdout: '', stderr: '' };
    };
    const err = await failure(new Transcriber(f.cfg, { tmpDir: f.work, run }).transcribe(Buffer.from('x')));
    expect(err.status).toBe(504);
    expect(readdirSync(f.work)).toEqual([]);
  });

  it('runs one job at a time and rejects when the queue is full', async () => {
    const f = fakeVoice();
    let active = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const run: VoiceRunner = async (bin, args) => {
      if (!bin.endsWith('whisper-cli')) return { stdout: '', stderr: '' };
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((r) => gates.push(r));
      active--;
      return { stdout: `job ${args.includes('-nt') ? 'ok' : 'bad'}`, stderr: '' };
    };
    const t = new Transcriber(f.cfg, { tmpDir: f.work, run, queueMax: 2 });
    const a = t.transcribe(Buffer.from('a'));
    const b = t.transcribe(Buffer.from('b'));
    expect(t.queued).toBe(2);
    expect((await failure(t.transcribe(Buffer.from('c')))).status).toBe(503);
    while (gates.length < 1) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    expect(gates.length).toBe(1);
    gates.shift()!();
    expect((await a).text).toBe('job ok');
    while (gates.length < 1) await new Promise((r) => setTimeout(r, 5));
    gates.shift()!();
    await b;
    expect(peak).toBe(1);
    expect(t.queued).toBe(0);
  });

  it('a failed job does not block the next one', async () => {
    const f = fakeVoice();
    const t = new Transcriber(f.cfg, { tmpDir: f.work });
    const [bad, good] = await Promise.allSettled([t.transcribe(Buffer.from('CRASH')), t.transcribe(Buffer.from('ok'))]);
    expect(bad.status).toBe('rejected');
    expect(good).toMatchObject({ status: 'fulfilled', value: { text: 'ok' } });
  });
});

describe('transcribe api', () => {
  it('health reports voice and the route returns text', async () => {
    const f = fakeVoice();
    const t = setup({ voice: f.cfg, tmpDir: f.work });
    expect((await t.json('GET', '/api/health')).body.voice).toBe(true);
    const res = await t.app.request('/api/transcribe', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: 'запусти тесты' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ text: 'запусти тесты' });
  });

  it('returns 503 without whisper, 400 on empty and 413 on a big body', async () => {
    const off = setup();
    expect((await off.app.request('/api/transcribe', { method: 'POST', body: 'x' })).status).toBe(503);
    const f = fakeVoice();
    const t = setup({ voice: f.cfg, tmpDir: f.work });
    expect((await t.app.request('/api/transcribe', { method: 'POST', body: '' })).status).toBe(400);
    const big = await t.app.request('/api/transcribe', { method: 'POST', headers: { 'content-length': String(VOICE_MAX_BYTES + 1) }, body: 'x' });
    expect(big.status).toBe(413);
  });
});

describe('voice temp cleanup', () => {
  it('removes leftover agc-voice dirs and keeps other files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-voice-prune-'));
    mkdirSync(join(dir, 'agc-voice-abc'));
    writeFileSync(join(dir, 'agc-voice-abc', 'input.webm'), 'x');
    writeFileSync(join(dir, 'keep.txt'), 'x');
    expect(pruneVoiceTmp(dir)).toBe(1);
    expect(readdirSync(dir)).toEqual(['keep.txt']);
    expect(pruneVoiceTmp(join(dir, 'missing'))).toBe(0);
  });
});
