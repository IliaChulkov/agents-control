import { open } from 'node:fs/promises';
import type { TranscriptEntry } from '../../shared/types.js';

const CHUNK = 256 * 1024;
const MAX_SCAN = 64 * 1024 * 1024;

const SKIP_PREFIXES = [
  '<command-name>',
  '<command-message>',
  '<command-args>',
  '<local-command-stdout>',
  '<local-command-stderr>',
  '<local-command-caveat>',
  '<system-reminder>',
  '<bash-input>',
  '<bash-stdout>',
  '<bash-stderr>',
  '<task-notification>',
  '<user-prompt-submit-hook>',
  '[Request interrupted by user',
];

const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

interface Block {
  type?: string;
  text?: unknown;
}

interface Line {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  timestamp?: string;
  message?: { role?: string; content?: unknown };
}

export function cleanTranscriptText(text: string): string | null {
  const stripped = text.replace(SYSTEM_REMINDER_RE, '').trim();
  if (!stripped) return null;
  if (SKIP_PREFIXES.some((p) => stripped.startsWith(p))) return null;
  return stripped;
}

export function entryFromLine(raw: string): TranscriptEntry | null {
  if (!raw || raw.charCodeAt(0) !== 123) return null;
  let line: Line;
  try {
    line = JSON.parse(raw) as Line;
  } catch {
    return null;
  }
  if (line.type !== 'user' && line.type !== 'assistant') return null;
  if (line.isMeta || line.isSidechain || line.isCompactSummary || line.isVisibleInTranscriptOnly) return null;
  const content = line.message?.content;
  const role = line.type;
  let text: string | null = null;
  if (typeof content === 'string') {
    text = cleanTranscriptText(content);
  } else if (Array.isArray(content)) {
    const blocks = content as Block[];
    if (role === 'user' && blocks.some((b) => b && b.type === 'tool_result')) return null;
    const parts = blocks
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => cleanTranscriptText(b.text as string))
      .filter((t): t is string => t != null);
    text = parts.length ? parts.join('\n\n') : null;
  }
  if (!text) return null;
  return { role, text, ts: typeof line.timestamp === 'string' ? line.timestamp : null };
}

async function scanBackwards<T>(path: string, parse: (raw: string) => T | null, limit: number): Promise<T[]> {
  const result: T[] = [];
  if (limit <= 0) return result;
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return result;
  }
  try {
    const { size } = await handle.stat();
    let pos = size;
    let scanned = 0;
    let carry: Buffer = Buffer.alloc(0);
    while (pos > 0 && scanned < MAX_SCAN) {
      const len = Math.min(CHUNK, pos);
      pos -= len;
      scanned += len;
      const buf = Buffer.alloc(len);
      await handle.read(buf, 0, len, pos);
      const data = carry.length ? Buffer.concat([buf, carry]) : buf;
      let end = data.length;
      for (let i = data.length - 1; i >= 0; i--) {
        if (data[i] !== 10) continue;
        const entry = parse(data.subarray(i + 1, end).toString('utf8').trim());
        end = i;
        if (entry !== null) {
          result.push(entry);
          if (result.length >= limit) return result.reverse();
        }
      }
      carry = Buffer.from(data.subarray(0, end));
      if (pos === 0 && carry.length) {
        const entry = parse(carry.toString('utf8').trim());
        if (entry !== null) result.push(entry);
      }
    }
    return result.slice(0, limit).reverse();
  } finally {
    await handle.close();
  }
}

export function readTranscript(path: string | null | undefined, limit = 40): Promise<TranscriptEntry[]> {
  if (!path) return Promise.resolve([]);
  return scanBackwards(path, entryFromLine, Math.max(1, Math.min(limit, 500)));
}

export async function completedClaudeAnswer(path: string, session: string) {
  const [last] = await scanBackwards(path, (raw) => {
    let line: Line & { sessionId?: string; message?: { stop_reason?: string } };
    try {
      line = JSON.parse(raw);
    } catch {
      return null;
    }
    if (line.isMeta || line.isSidechain || (line.type !== 'user' && line.type !== 'assistant')) return null;
    if (line.type !== 'assistant' || line.message?.stop_reason !== 'end_turn' || (line.sessionId && line.sessionId !== session)) return false;
    const entry = entryFromLine(raw);
    const at = Date.parse(entry?.ts ?? '');
    return entry && at ? { text: entry.text, at } : false;
  }, 1);
  return last || null;
}

export async function lastAssistantText(path: string | null | undefined): Promise<string | null> {
  if (!path) return null;
  const [entry] = await scanBackwards(path, (raw) => {
    const message = entryFromLine(raw);
    return message?.role === 'assistant' ? message : null;
  }, 1);
  return entry?.text ?? null;
}

export async function agentHasPendingWork(path: string | null): Promise<boolean> {
  if (!path) return false;
  const finished = new Set<string>();
  const [pending] = await scanBackwards(path, (raw) => {
    if (!raw.includes('backgroundTaskId') && !raw.includes('<task-notification>') && !raw.includes('SubagentHandback')) return null;
    let line: Line & { toolUseResult?: { backgroundTaskId?: string } };
    try {
      line = JSON.parse(raw);
    } catch {
      return null;
    }
    const content = line.message?.content;
    if (line.type === 'assistant' && Array.isArray(content) && content.some((b) => b?.type === 'tool_use' && b.name === 'SubagentHandback')) return false;
    if (line.type !== 'user') return null;
    if (typeof content === 'string') {
      for (const match of content.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
        const id = /<task-id>([^<]+)<\/task-id>/.exec(match[1])?.[1];
        if (id && /<status>(completed|failed|killed|stopped|cancelled)<\/status>/.test(match[1])) finished.add(id);
      }
    }
    const id = line.toolUseResult?.backgroundTaskId;
    return id && !finished.has(id) ? true : null;
  }, 1);
  return pending === true;
}

export async function firstUserText(path: string | null | undefined, maxScan = 8 * 1024 * 1024): Promise<string | null> {
  if (!path) return null;
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return null;
  }
  try {
    let pos = 0;
    let carry: Buffer = Buffer.alloc(0);
    while (pos < maxScan) {
      const buf = Buffer.alloc(CHUNK);
      const { bytesRead } = await handle.read(buf, 0, CHUNK, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      let start = 0;
      for (let i = 0; i < data.length; i++) {
        if (data[i] !== 10) continue;
        const entry = entryFromLine(data.subarray(start, i).toString('utf8').trim());
        start = i + 1;
        if (entry && entry.role === 'user') return entry.text;
      }
      carry = Buffer.from(data.subarray(start));
    }
    const last = entryFromLine(carry.toString('utf8').trim());
    return last && last.role === 'user' ? last.text : null;
  } finally {
    await handle.close();
  }
}

export interface ContextUsage {
  tokens: number | null;
  model: string | null;
  compacted: boolean;
}

interface UsageLine {
  type?: string;
  subtype?: string;
  isSidechain?: boolean;
  message?: { model?: string; usage?: Record<string, unknown> };
}

const USAGE_TAIL = 1024 * 1024;

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export async function contextUsage(path: string | null | undefined): Promise<ContextUsage | null> {
  if (!path) return null;
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return null;
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - USAGE_TAIL);
    const buf = Buffer.alloc(size - start);
    await handle.read(buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      const raw = lines[i].trim();
      if (!raw || raw.charCodeAt(0) !== 123) continue;
      if (!raw.includes('"usage"') && !raw.includes('compact_boundary')) continue;
      let line: UsageLine;
      try {
        line = JSON.parse(raw) as UsageLine;
      } catch {
        continue;
      }
      if (line.type === 'system' && line.subtype === 'compact_boundary') return { tokens: null, model: null, compacted: true };
      if (line.type !== 'assistant' || line.isSidechain) continue;
      const u = line.message?.usage;
      if (!u) continue;
      const tokens = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens);
      if (tokens <= 0) continue;
      return { tokens, model: typeof line.message?.model === 'string' ? line.message.model : null, compacted: false };
    }
    return null;
  } finally {
    await handle.close();
  }
}

export interface TouchedFile {
  file: string;
  /** Time of the last touch, ms; 0 when the line has no timestamp. */
  at: number;
  /** Edit, Write, MultiEdit or NotebookEdit; else only Read. */
  edited: boolean;
}

const TOUCH_TOOLS: Record<string, boolean> = { Edit: true, Write: true, MultiEdit: true, NotebookEdit: true, Read: false };

const touchCache = new Map<string, { ino: number; size: number; mtimeMs: number; offset: number; complete: Map<string, TouchedFile>; files: TouchedFile[] }>();

/** Absolute files the agent wrote or read with its file tools, the last touch of each, the newest first. */
export async function touchedFiles(path: string | null | undefined, maxScan = MAX_SCAN): Promise<TouchedFile[]> {
  if (!path) return [];
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return [];
  }
  let seen: Map<string, TouchedFile>;
  const take = (raw: string) => {
    if (!raw.includes('"tool_use"') || (!raw.includes('"file_path"') && !raw.includes('"notebook_path"'))) return;
    let line: { type?: string; isSidechain?: boolean; timestamp?: string; message?: { content?: unknown } };
    try {
      line = JSON.parse(raw);
    } catch {
      return;
    }
    if (line.type !== 'assistant' || line.isSidechain || !Array.isArray(line.message?.content)) return;
    const at = typeof line.timestamp === 'string' ? Date.parse(line.timestamp) || 0 : 0;
    for (const b of line.message.content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
      if (!b || b.type !== 'tool_use' || typeof b.name !== 'string' || !(b.name in TOUCH_TOOLS)) continue;
      const file = b.input?.file_path ?? b.input?.notebook_path;
      if (typeof file !== 'string' || !file.startsWith('/')) continue;
      const prev = seen.get(file);
      seen.delete(file);
      seen.set(file, { file, at: Math.max(at, prev?.at ?? 0), edited: TOUCH_TOOLS[b.name] || !!prev?.edited });
    }
  };
  try {
    const { ino, size, mtimeMs } = await handle.stat();
    const cached = maxScan === Infinity ? touchCache.get(path) : undefined;
    if (cached && cached.ino === ino && cached.size === size && cached.mtimeMs === mtimeMs) {
      touchCache.delete(path);
      touchCache.set(path, cached);
      return cached.files.map((file) => ({ ...file }));
    }
    const previous = cached && cached.ino === ino && cached.size < size ? cached : null;
    seen = new Map(previous?.complete);
    let pos = previous?.offset ?? 0;
    let offset = pos;
    let carry: Buffer[] = [];
    const end = Math.min(maxScan, size);
    while (pos < end) {
      const buf = Buffer.alloc(Math.min(CHUNK, end - pos));
      const { bytesRead } = await handle.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      const data = buf.subarray(0, bytesRead);
      let start = 0;
      for (let i = data.indexOf(10); i >= 0; i = data.indexOf(10, start)) {
        if (pos + i - offset <= MAX_SCAN) {
          const line = data.subarray(start, i);
          take((carry.length ? Buffer.concat([...carry, line]) : line).toString('utf8'));
        }
        carry = [];
        start = i + 1;
        offset = pos + start;
      }
      pos += bytesRead;
      if (pos - offset > MAX_SCAN) carry = [];
      else if (start < bytesRead) carry.push(data.subarray(start));
    }
    const complete = seen;
    if (carry.length) {
      seen = new Map(complete);
      take(Buffer.concat(carry).toString('utf8'));
    }
    const files = [...seen.values()].reverse();
    if (maxScan === Infinity && pos === size) {
      touchCache.delete(path);
      if (touchCache.size >= 32) touchCache.delete(touchCache.keys().next().value!);
      touchCache.set(path, { ino, size, mtimeMs, offset, complete, files });
      return files.map((file) => ({ ...file }));
    }
    return files;
  } finally {
    await handle.close();
  }
}
