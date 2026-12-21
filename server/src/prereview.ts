import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DiffFile, DiffScope, PrereviewItem, PrereviewSeverity, PrereviewStatus } from '../../shared/types.js';
import type { Cards } from './cards.js';
import { REVIEW_MAX_COMMENTS, REVIEW_MAX_TEXT, type DiffTarget } from './diff.js';
import { HttpError, badRequest, conflict } from './errors.js';
import { t } from '../../shared/i18n.js';

export const PREREVIEW_TIMEOUT_S = 3600;
const SEVERITIES: PrereviewSeverity[] = ['HIGH', 'MEDIUM', 'LOW'];

export interface PrereviewStart {
  cwd: string;
  args: string[];
  json: string;
  name: string;
  env: Record<string, string>;
}

export type PrereviewOutcome = 'findings' | 'no-findings' | 'failed' | 'timeout';

export interface PrereviewRunner {
  start(input: PrereviewStart): Promise<{ dir: string }>;
  wait(dir: string): Promise<PrereviewOutcome>;
  close(dir: string): Promise<void>;
}

interface Stored extends PrereviewStatus {
  dir: string | null;
}

const IDLE: PrereviewStatus = { state: 'idle', scope: null, range: null, startedAt: null, finishedAt: null, error: null, count: 0, dropped: 0, items: [] };

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function posInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1;
}

function place(f: DiffFile, side: 'old' | 'new', line: number): { side: 'old' | 'new'; line: number } | null {
  for (const h of f.hunks) {
    for (const l of h.lines) {
      if (side === 'new' && l.type !== 'del' && l.new === line) return { side, line };
      if (side === 'old' && l.old === line && l.type === 'del') return { side, line };
      if (side === 'old' && l.old === line && l.type === 'ctx' && l.new != null) return { side: 'new', line: l.new };
    }
  }
  return null;
}

export function parsePrereview(raw: string, files: DiffFile[], idPrefix = Date.now().toString(36)): { items: PrereviewItem[]; dropped: number } {
  let list: unknown;
  try {
    list = JSON.parse(raw.trim());
  } catch {
    throw new Error(t('ревьюер ответил не JSON-массивом'));
  }
  if (!Array.isArray(list)) throw new Error(t('ревьюер ответил не JSON-массивом'));
  const byPath = new Map<string, DiffFile>();
  for (const f of files) {
    byPath.set(f.path, f);
    if (f.oldPath && !byPath.has(f.oldPath)) byPath.set(f.oldPath, f);
  }
  const items: PrereviewItem[] = [];
  let dropped = 0;
  for (const c of list) {
    if (items.length >= REVIEW_MAX_COMMENTS) {
      dropped++;
      continue;
    }
    const item = isObject(c) ? toItem(c, byPath, `${idPrefix}-${items.length}`) : null;
    if (item) items.push(item);
    else dropped++;
  }
  return { items, dropped };
}

function toItem(c: Record<string, unknown>, byPath: Map<string, DiffFile>, id: string): PrereviewItem | null {
  const raw = typeof c.path === 'string' ? c.path.trim().replace(/^[ab]\//, '') : '';
  const file = byPath.get(raw) ?? byPath.get(typeof c.path === 'string' ? c.path.trim() : '');
  if (!file) return null;
  let text = typeof c.text === 'string' ? c.text.replace(/\r\n?/g, '\n').trim() : '';
  if (!text || text.length > REVIEW_MAX_TEXT) return null;
  if (c.side != null && c.side !== 'old' && c.side !== 'new') return null;
  if (c.line != null && !posInt(c.line)) return null;
  const at = c.line == null ? null : place(file, c.side === 'old' ? 'old' : 'new', c.line as number);
  if (c.line != null && !at) text = t('Строка {line}: {text}', { line: c.line as number, text });
  const side = at?.side ?? 'new';
  const line = at?.line ?? null;
  const start = line != null && posInt(c.from) ? place(file, c.side === 'old' ? 'old' : 'new', c.from) : null;
  const from = start && line != null && start.side === side && start.line < line ? start.line : undefined;
  const sev = typeof c.severity === 'string' ? (c.severity.trim().toUpperCase() as PrereviewSeverity) : 'MEDIUM';
  const severity = SEVERITIES.includes(sev) ? sev : 'MEDIUM';
  return { id, path: file.path, line, ...(from != null ? { from } : {}), side, severity, text };
}

export function scopeArgs(t: DiffTarget): string[] {
  if (t.scope === 'commits' && t.newRev) return ['--range', t.against, t.newRev];
  if (t.scope === 'project') {
    if (!t.paths?.length) throw badRequest('no project files selected');
    return ['--raw', ...t.paths.flatMap((path) => ['--path', path])];
  }
  if (t.scope === 'branch') return ['--range', t.against];
  return ['--raw'];
}

function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9_.-]/g, '_');
}

export interface PrereviewOptions {
  dir: string;
  runner: PrereviewRunner | null;
  log?: (msg: string) => void;
  now?: () => number;
}

export class Prereview {
  private readonly cache = new Map<string, Stored>();
  private readonly active = new Set<string>();
  private readonly now: () => number;

  constructor(
    private readonly cards: Cards,
    private readonly opts: PrereviewOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }

  private file(id: string): string {
    return join(this.opts.dir, `${safeName(id)}.json`);
  }

  private load(id: string): Stored | null {
    if (this.cache.has(id)) return this.cache.get(id) ?? null;
    let s: Stored | null = null;
    try {
      const raw = JSON.parse(readFileSync(this.file(id), 'utf8')) as Stored;
      if (raw && typeof raw === 'object' && Array.isArray(raw.items)) s = raw;
    } catch {
      s = null;
    }
    if (s) this.cache.set(id, s);
    return s;
  }

  private save(id: string, s: Stored | null) {
    if (!s) {
      this.cache.delete(id);
      rmSync(this.file(id), { force: true });
      return;
    }
    this.cache.set(id, s);
    try {
      mkdirSync(this.opts.dir, { recursive: true });
      writeFileSync(this.file(id), JSON.stringify(s));
    } catch (err) {
      this.opts.log?.(`prereview save failed: ${(err as Error).message}`);
    }
  }

  private view(s: Stored | null): PrereviewStatus {
    if (!s) return { ...IDLE };
    return { state: s.state, scope: s.scope, range: s.range, startedAt: s.startedAt, finishedAt: s.finishedAt, error: s.error, count: s.items.length, dropped: s.dropped, items: s.items };
  }

  status(id: string): PrereviewStatus {
    const card = this.cards.requireRow(id, true).id;
    const s = this.load(card);
    if (s?.state === 'running' && !this.active.has(card) && s.dir) {
      this.active.add(card);
      void this.finish(card, s);
    }
    return this.view(s);
  }

  async start(id: string, body: unknown): Promise<PrereviewStatus> {
    const row = this.cards.requireRow(id, true);
    const card = row.id;
    const q = isObject(body) ? body : {};
    for (const k of ['scope', 'from', 'to'] as const) if (q[k] != null && typeof q[k] !== 'string') throw badRequest(`${k} must be a string`);
    const runner = this.opts.runner;
    if (!runner) throw conflict('prereview is not available on this server');
    if (this.active.has(card) || this.load(card)?.state === 'running') throw conflict('prereview is already running for this card');
    this.active.add(card);
    try {
      const target = await this.cards.diffTarget(card, { scope: (q.scope as string | undefined) ?? null, from: (q.from as string | undefined) ?? null, to: (q.to as string | undefined) ?? null });
      mkdirSync(this.opts.dir, { recursive: true });
      const json = join(this.opts.dir, `${safeName(card)}.out.json`);
      rmSync(json, { force: true });
      const env: Record<string, string> = { AGC_PARENT_SESSION: card };
      if (row.agterm_session_id) env.AGTERM_SESSION_ID = row.agterm_session_id;
      const { dir } = await runner.start({ cwd: target.cwd, args: scopeArgs(target), json, name: `prereview-${card.slice(0, 8)}`, env }).catch((err: Error) => {
        throw err instanceof HttpError ? err : conflict(`reviewer did not start: ${err.message}`);
      });
      const s: Stored = { ...IDLE, state: 'running', scope: target.scope as DiffScope, range: target.range, startedAt: this.now(), dir };
      this.save(card, s);
      void this.finish(card, s);
      return this.view(s);
    } catch (err) {
      this.active.delete(card);
      throw err;
    }
  }

  private async finish(card: string, s: Stored): Promise<void> {
    const runner = this.opts.runner;
    const dir = s.dir;
    let next: Stored;
    try {
      if (!runner || !dir) throw new Error(t('ревьюер не запущен'));
      const outcome = await runner.wait(dir);
      if (outcome === 'failed') throw new Error(t('ревьюер завершился с ошибкой, лог во вкладке ревьюера'));
      if (outcome === 'timeout') throw new Error(t('ревьюер не уложился во время'));
      let items: PrereviewItem[] = [];
      let dropped = 0;
      const json = join(this.opts.dir, `${safeName(card)}.out.json`);
      let raw = '';
      try {
        raw = readFileSync(json, 'utf8');
      } catch {
        raw = '';
      }
      if (outcome === 'findings' || raw.trim()) {
        const diff = await this.cards.diff(card, { scope: s.scope, from: s.range?.from ?? null, to: s.range?.to ?? null });
        ({ items, dropped } = parsePrereview(raw, diff.files));
      }
      rmSync(json, { force: true });
      next = { ...s, state: 'done', finishedAt: this.now(), items, dropped, error: null, dir: null };
    } catch (err) {
      next = { ...s, state: 'error', finishedAt: this.now(), error: (err as Error).message || t('ревью не удалось'), dir: null };
    }
    this.save(card, next);
    this.active.delete(card);
    if (runner && dir && next.state === 'done') await runner.close(dir).catch((err: Error) => this.opts.log?.(`prereview close failed: ${err.message}`));
  }

  resolve(id: string, body: unknown): PrereviewStatus {
    const card = this.cards.requireRow(id, true).id;
    const ids = isObject(body) ? body.ids : null;
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw badRequest('ids must be a list of strings');
    const s = this.load(card);
    if (!s || s.state === 'running') return this.view(s);
    const drop = new Set(ids as string[]);
    const items = s.items.filter((it) => !drop.has(it.id));
    const next = items.length ? { ...s, items } : null;
    this.save(card, next);
    return this.view(next);
  }
}

function run(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('bash', args, { cwd: opts.cwd, env: opts.env, timeout: opts.timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr).trim().split('\n').filter(Boolean).pop()?.replace(/^error: /, '');
        reject(new Error(msg || err.message));
      } else resolve(String(stdout));
    });
  });
}

const OUTCOMES = new Set<PrereviewOutcome>(['findings', 'no-findings', 'failed', 'timeout']);

export function scriptRunner(script: string, opts: { agtermctl?: string | null; timeoutS?: number } = {}): PrereviewRunner {
  const timeoutS = opts.timeoutS ?? PREREVIEW_TIMEOUT_S;
  const baseEnv = (): NodeJS.ProcessEnv => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('AGTERM_') || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE' || k === 'AGC_PARENT_SESSION' || k === 'AGC_ROLE' || k === 'AGC_TASK') delete env[k];
    if (opts.agtermctl && !env.AGTERMCTL) env.AGTERMCTL = opts.agtermctl;
    const local = join(homedir(), '.local', 'bin', 'claude');
    if (!env.CLAUDE_BIN && existsSync(local)) env.CLAUDE_BIN = local;
    return env;
  };
  return {
    async start(input) {
      const out = await run([script, 'start', '--claude', ...input.args, '--repo', input.cwd, '--name', input.name, '--json', input.json], { cwd: input.cwd, env: { ...baseEnv(), ...input.env }, timeoutMs: 60_000 });
      const dir = /^dir\t(.+)$/m.exec(out)?.[1]?.trim();
      if (!dir) throw conflict('ag-review.sh did not start a reviewer');
      return { dir };
    },
    async wait(dir) {
      const out = await run([script, 'wait', dir, String(timeoutS)], { env: baseEnv(), timeoutMs: (timeoutS + 120) * 1000 });
      const st = /^agent\t\S+\t(\S+)/m.exec(out)?.[1] as PrereviewOutcome | undefined;
      return st && OUTCOMES.has(st) ? st : 'failed';
    },
    async close(dir) {
      await run([script, 'close', dir], { env: baseEnv(), timeoutMs: 30_000 });
    },
  };
}
