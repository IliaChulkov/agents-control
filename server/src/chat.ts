import { open } from 'node:fs/promises';
import type { ChatItem, ChatPage } from '../../shared/types.js';
import { badRequest, notFound } from './errors.js';
import { parseQuestions } from './sessions.js';
import { t } from '../../shared/i18n.js';
import { codexThreadId, openTranscript, plainRollout, rolloutLines } from './rollout.js';

const CHUNK = 1024 * 1024;
const CACHE_MAX = 16;
const FROM_MAX = 400;
const IMAGE_LINE_MAX = 40 * 1024 * 1024;

const SKIP_PREFIXES = [
  '<local-command-stdout>',
  '<local-command-stderr>',
  '<local-command-caveat>',
  '<bash-stdout>',
  '<bash-stderr>',
  '<task-notification>',
  '<user-prompt-submit-hook>',
  '<command-message>',
];

const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const PASTED_TAG_RE = /<\/?pasted_content(?:\s[^>]*)?>/g;
const compacted = (): string => t('Контекст сжат');
const SAID_RE = /the user said:\s*\n([\s\S]*)$/;

type Raw = Record<string, unknown>;

type DistOmit<T> = T extends unknown ? Omit<T, 'i'> : never;
type Draft = DistOmit<ChatItem>;

interface Special {
  name: 'AskUserQuestion' | 'ExitPlanMode';
  headers: Record<string, string>;
}

interface State {
  path: string;
  offset: number;
  archive?: string;
  log: ChatLog;
  queue: Promise<unknown>;
}

const cache = new Map<string, State>();
const CODEX_TOOLS: Record<string, () => string> = {
  CommandExecution: () => t('Терминал'),
  FileChange: () => t('Изменения файлов'),
  WebSearch: () => t('Поиск'),
  ImageView: () => t('Просмотр изображения'),
};

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

function obj(v: unknown): Raw {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {};
}

function positiveTokens(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function tag(text: string, name: string): string | null {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  return m ? m[1].trim() : null;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => obj(b))
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

function said(text: string): string | null {
  const m = SAID_RE.exec(text);
  const value = m?.[1].trim();
  return value || null;
}

function userText(raw: string, ts: string | null): Draft | null {
  // Claude Code wraps a paste in <pasted_content id="..">: the chat shows the pasted text itself.
  const text = raw.replace(SYSTEM_REMINDER_RE, '').replace(PASTED_TAG_RE, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return null;
  if (text.startsWith('[Request interrupted by user')) return { kind: 'note', text: t('Прервано'), ts };
  const command = tag(text, 'command-name');
  if (command) {
    const args = tag(text, 'command-args');
    return { kind: 'user', via: 'command', text: args ? `${command} ${args}` : command, ts };
  }
  const bash = tag(text, 'bash-input');
  if (bash != null) return bash ? { kind: 'user', via: 'bash', text: bash, ts } : null;
  if (SKIP_PREFIXES.some((p) => text.startsWith(p))) return null;
  return { kind: 'user', text, ts };
}

export class ChatLog {
  hasCodexRecords = false;
  readonly items: ChatItem[];
  private completedReply: { text: string; at: number } | null = null;
  private pendingReply: { text: string; at: number } | null = null;

  get codexReply() {
    return this.turn.active ? this.completedReply : this.pendingReply ?? this.completedReply;
  }

  readonly turn = {
    active: false, started: 0, stopped: 0, firstPrompt: '', prompt: '', promptAt: 0,
    contextTokens: null as number | null, contextWindow: null as number | null, contextModel: null as string | null,
    contextAt: 0, compactedAt: 0,
    answer: '', answerAt: 0, progress: '', progressAt: 0, stage: 'working' as 'working' | 'testing' | 'review' | 'planning',
  };
  private readonly compactSignals = new Set<string>();
  private readonly specials: Map<string, Special>;

  constructor(items: ChatItem[] = [], specials = new Map<string, Special>()) {
    this.items = items;
    this.specials = specials;
  }

  private recentUser(text: string): boolean {
    return this.items.slice(-4).some((it) => it.kind === 'user' && !it.via && it.text === text);
  }

  private queued(a: Record<string, unknown>, ts: string | null) {
    if (a.type !== 'queued_command' || a.commandMode !== 'prompt' || obj(a.origin).kind !== 'human') return;
    const prompt = Array.isArray(a.prompt)
      ? a.prompt
          .map(obj)
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text as string)
          .join('\n\n')
      : str(a.prompt);
    const item = prompt ? userText(prompt, ts) : null;
    if (item?.kind === 'user' && !item.via && !this.recentUser(item.text)) this.push(item);
  }

  private push(item: Draft) {
    const last = this.items[this.items.length - 1];
    if (item.kind === 'assistant' && last?.kind === 'assistant') {
      last.text = `${last.text}\n\n${item.text}`;
      return;
    }
    if (item.kind === 'note' && last?.kind === 'note' && last.text === item.text) return;
    if (item.kind === 'user' && item.via === 'command' && /^\/compact\b/.test(item.text) && last?.kind === 'note' && last.text === compacted()) {
      this.items[this.items.length - 1] = { ...item, i: last.i } as ChatItem;
      this.items.push({ ...last, i: last.i + 1 });
      return;
    }
    this.items.push({ ...item, i: this.items.length } as ChatItem);
  }

  private tool(name: string, ts: string | null) {
    const last = this.items[this.items.length - 1];
    if (last?.kind === 'tools') {
      const hit = last.tools.find((t) => t.name === name);
      if (hit) hit.count++;
      else last.tools.push({ name, count: 1 });
      return;
    }
    this.push({ kind: 'tools', ts, tools: [{ name, count: 1 }] });
  }

  private result(block: Raw, line: Raw, ts: string | null) {
    const id = str(block.tool_use_id);
    const special = id ? this.specials.get(id) : undefined;
    const text = resultText(block.content);
    const error = block.is_error === true;
    if (!special) {
      if (error && text.includes("doesn't want to proceed")) {
        const reply = said(text);
        this.push(reply ? { kind: 'user', text: reply, ts } : { kind: 'note', text: t('Действие отклонено'), ts });
      }
      return;
    }
    if (id) this.specials.delete(id);
    if (special.name === 'ExitPlanMode') {
      if (!error) this.push({ kind: 'note', text: t('План одобрен'), ts });
      else {
        const reply = said(text);
        this.push(reply ? { kind: 'user', text: reply, ts } : { kind: 'note', text: t('План отклонен'), ts });
      }
      return;
    }
    if (error) {
      const reply = said(text);
      if (reply && /clarify these questions/i.test(reply)) this.push({ kind: 'note', text: t('Вопрос ушел на уточнение в чат'), ts });
      else this.push(reply ? { kind: 'user', text: reply, ts } : { kind: 'note', text: t('Вопрос отклонен'), ts });
      return;
    }
    const answers = obj(obj(line.toolUseResult).answers);
    const values = Object.values(answers).filter((v): v is string => typeof v === 'string' && v.trim() !== '');
    let summary: string;
    if (values.length) {
      const keys = Object.keys(answers);
      const ordered = [...Object.keys(special.headers).filter((k) => k in answers), ...keys.filter((k) => !(k in special.headers))];
      summary = values.length > 1 ? ordered.map((k) => `${special.headers[k] || k}: ${answers[k]}`).join('\n') : values[0];
    } else {
      summary = [...text.matchAll(/"[^"]*"="([^"]*)"/g)].map((m) => m[1]).join('\n') || text.trim();
    }
    if (summary) this.push({ kind: 'user', via: 'answer', text: summary, ts });
  }

  private codex(line: Raw) {
    const p = obj(line.payload);
    const ts = str(line.timestamp);
    const at = ts ? Date.parse(ts) || 0 : 0;
    const item = obj(p.item);
    const compactItem = p.type === 'item_completed' && item.type === 'ContextCompaction';
    if (line.type === 'compacted' || p.type === 'context_compacted' || compactItem) {
      const signal = line.type === 'compacted' ? 'compacted' : compactItem ? 'ContextCompaction' : 'context_compacted';
      if (signal === 'compacted' || this.compactSignals.has(signal)) this.compactSignals.clear();
      this.compactSignals.add(signal);
      if (this.compactSignals.size > 1) return;
      this.turn.contextTokens = null;
      this.turn.contextAt = this.turn.compactedAt = at;
      this.items.push({ kind: 'note', text: compacted(), ts, i: this.items.length });
      return;
    }
    if (line.type === 'turn_context') {
      this.turn.contextModel = str(p.model) ?? this.turn.contextModel;
      if (obj(p.collaboration_mode).mode === 'plan') this.turn.stage = 'planning';
      return;
    }
    if (line.type !== 'event_msg') return;
    if (p.type === 'token_count') {
      const info = obj(p.info);
      const tokens = positiveTokens(obj(info.last_token_usage).total_tokens);
      if (tokens == null) return;
      this.turn.contextTokens = tokens;
      this.turn.contextAt = at;
      this.turn.contextWindow = positiveTokens(info.model_context_window) ?? this.turn.contextWindow;
      return;
    }
    if (p.type === 'task_started' || p.type === 'turn_started') {
      if (!this.turn.active && this.pendingReply) this.completedReply = this.pendingReply;
      this.pendingReply = null;
      this.compactSignals.clear();
      this.turn.contextWindow = positiveTokens(p.model_context_window) ?? this.turn.contextWindow;
      this.turn.active = true;
      this.turn.started = at;
      this.turn.progress = '';
      this.turn.progressAt = 0;
      this.turn.stage = p.collaboration_mode_kind === 'plan' ? 'planning' : 'working';
      return;
    }
    if (p.type === 'task_complete' || p.type === 'turn_complete' || p.type === 'turn_aborted') {
      const answer = p.type === 'turn_aborted' ? null : str(p.last_agent_message) ?? this.pendingReply?.text;
      if (answer) this.completedReply = { text: answer, at };
      this.pendingReply = null;
      this.turn.active = false;
      const { started, compactedAt, promptAt, answerAt } = this.turn;
      if (compactedAt >= started && started > Math.max(promptAt, answerAt) && !str(p.last_agent_message)) return;
      this.turn.stopped = at;
      if (answer) {
        this.turn.answer = answer;
        this.turn.answerAt = at;
      }
      return;
    }
    const blocks = Array.isArray(item.content) ? item.content.map(obj) : [];
    const text = blocks.filter((b) => b.type === 'text' || b.type === 'Text').map((b) => str(b.text)).filter(Boolean).join('\n\n');
    if (p.type === 'user_message' || (p.type === 'item_completed' && item.type === 'UserMessage')) {
      const prompt = (str(p.message) ?? text).trim();
      if (!prompt) return;
      if (!this.turn.active && this.pendingReply) this.completedReply = this.pendingReply;
      this.pendingReply = null;
      this.turn.firstPrompt ||= prompt;
      this.turn.prompt = prompt;
      this.turn.promptAt = at;
      if (/^\$ag-review\b/.test(prompt)) this.turn.stage = 'review';
      if (/^\$ag-test\b/.test(prompt)) this.turn.stage = 'testing';
      this.push({ kind: 'user', text: prompt, ts });
    } else if (p.type === 'agent_message' || (p.type === 'item_completed' && item.type === 'AgentMessage')) {
      const phase = p.phase ?? item.phase;
      if (phase && phase !== 'commentary' && phase !== 'final_answer') return;
      const message = str(p.message) ?? text;
      if (message) {
        this.pendingReply = phase === 'commentary' ? null : { text: message, at };
        if (phase === 'final_answer') this.completedReply = { text: message, at };
      }
      if (message && phase === 'commentary') {
        this.turn.progress = message;
        this.turn.progressAt = at;
      }
      if (message) this.items.push({ kind: 'assistant', text: message, ts, i: this.items.length });
    } else if (p.type === 'item_completed') {
      if (item.type === 'CommandExecution' && item.source === 'user_shell' && Array.isArray(item.command)) {
        const command = str(item.command[2])?.trim();
        if (command && item.command.length === 3 && (item.command[1] === '-lc' || item.command[1] === '-c')) {
          this.push({ kind: 'user', via: 'bash', text: command, ts });
          return;
        }
      }
      const name = ['McpToolCall', 'DynamicToolCall', 'CollabAgentToolCall'].includes(String(item.type)) ? str(item.tool) : CODEX_TOOLS[String(item.type)]?.();
      if (name) this.tool(name, ts);
    }
  }

  add(raw: string, offset: number) {
    if (!raw || raw.charCodeAt(0) !== 123) return;
    const codex = raw.includes('"type":"event_msg"') || raw.includes('"type":"turn_context"') || raw.includes('"type":"compacted"');
    if (!codex && !raw.includes('"type":"user"') && !raw.includes('"type":"assistant"') && !raw.includes('compact_boundary') && !raw.includes('"queued_command"')) return;
    let line: Raw;
    try {
      line = JSON.parse(raw) as Raw;
    } catch {
      return;
    }
    if (codex && (line.type === 'event_msg' || line.type === 'turn_context' || line.type === 'compacted')) {
      if (line.type === 'event_msg' && str(obj(line.payload).type)) this.hasCodexRecords = true;
      return this.codex(line);
    }
    const ts = str(line.timestamp);
    if (line.type === 'system' && line.subtype === 'compact_boundary') {
      this.push({ kind: 'note', text: compacted(), ts });
      return;
    }
    if (line.type === 'attachment') {
      this.queued(obj(line.attachment), ts);
      return;
    }
    if (line.type !== 'user' && line.type !== 'assistant') return;
    if (line.isSidechain || line.isMeta || line.isCompactSummary || line.isVisibleInTranscriptOnly) return;
    const content = obj(line.message).content;
    if (line.type === 'assistant') {
      if (!Array.isArray(content)) return;
      for (const b of content.map(obj)) {
        if (b.type === 'text') {
          const text = str(b.text)?.trim();
          if (text) this.push({ kind: 'assistant', text, ts });
        } else if (b.type === 'tool_use') {
          const name = str(b.name) ?? 'tool';
          const id = str(b.id);
          if (name === 'AskUserQuestion') {
            const questions = parseQuestions(b.input);
            if (id) this.specials.set(id, { name, headers: Object.fromEntries(questions.map((q) => [q.question, q.header ?? ''])) });
            if (questions.length) this.push({ kind: 'question', questions, ts });
          } else if (name === 'ExitPlanMode') {
            if (id) this.specials.set(id, { name, headers: {} });
            const plan = str(obj(b.input).plan);
            if (plan) this.push({ kind: 'plan', text: plan.trim(), ts });
          } else {
            this.tool(name, ts);
          }
        }
      }
      return;
    }
    if (typeof content === 'string') {
      const item = userText(content, ts);
      if (item && !(item.kind === 'user' && !item.via && this.recentUser(item.text))) this.push(item);
      return;
    }
    if (!Array.isArray(content)) return;
    const blocks = content.map(obj);
    if (blocks.some((b) => b.type === 'tool_result')) {
      for (const b of blocks) if (b.type === 'tool_result') this.result(b, line, ts);
      return;
    }
    const images = blocks.filter((b) => b.type === 'image').length;
    const texts = blocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n\n');
    const item = texts ? userText(texts, ts) : null;
    if (item && item.kind !== 'user') {
      this.push(item);
      return;
    }
    if (!item && !images) return;
    const text = item?.kind === 'user' ? item.text.replace(/\[Image #\d+\]\s*/g, '').trim() : '';
    this.push({ kind: 'user', text, ts, ...(item?.kind === 'user' && item.via ? { via: item.via } : {}), ...(images ? { images, line: offset } : {}) });
  }
}

function feed(log: ChatLog, data: Buffer, base: number): number {
  let start = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 10) continue;
    log.add(data.subarray(start, i).toString('utf8').trim(), base + start);
    start = i + 1;
  }
  return start;
}

async function sync(state: State): Promise<void> {
  const file = await openTranscript(state.path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && codexThreadId(state.path)) throw error;
    return null;
  });
  if (!file) {
    if (!codexThreadId(state.path)) return;
    state.log = new ChatLog();
    state.offset = 0;
    state.archive = undefined;
    return;
  }
  const { handle, compressed } = file;
  try {
    const { size, ino, mtimeMs, ctimeMs } = await handle.stat();
    if (compressed) {
      const key = [ino, size, mtimeMs, ctimeMs].join(':');
      if (state.archive === key) return;
      const log = new ChatLog();
      let offset = 0;
      for await (const line of rolloutLines(handle, true)) {
        log.add(line.trim(), offset);
        offset += Buffer.byteLength(line) + 1;
      }
      state.log = log;
      state.offset = offset;
      state.archive = key;
      return;
    }
    if (state.archive || size < state.offset) {
      state.archive = undefined;
      state.offset = 0;
      state.log = new ChatLog();
    }
    let carry: Buffer = Buffer.alloc(0);
    let base = state.offset;
    while (state.offset + carry.length < size) {
      const pos = state.offset + carry.length;
      const len = Math.min(CHUNK, size - pos);
      const buf = Buffer.alloc(len);
      const { bytesRead } = await handle.read(buf, 0, len, pos);
      if (!bytesRead) break;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const used = feed(state.log, data, base);
      state.offset = base + used;
      base = state.offset;
      carry = Buffer.from(data.subarray(used));
    }
  } finally {
    await handle.close();
  }
}

export async function loadChatLog(path: string): Promise<ChatLog> {
  path = plainRollout(path);
  let state = cache.get(path);
  if (state) cache.delete(path);
  else state = { path, offset: 0, log: new ChatLog(), queue: Promise.resolve() };
  cache.set(path, state);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  const s = state;
  const job = s.queue.then(() => sync(s));
  s.queue = job.catch(() => undefined);
  await job;
  return s.log;
}

export function parseChat(text: string): ChatItem[] {
  const log = new ChatLog();
  feed(log, Buffer.from(text.endsWith('\n') ? text : `${text}\n`), 0);
  return log.items;
}

// Only the dialog combines threads. Keep the main rollout's cached indices, context and resume target intact.
async function combinedChat(main: ChatItem[], sides: string[]): Promise<ChatItem[]> {
  const logs = [main];
  for (const path of sides) {
    const log = await loadChatLog(path).catch(() => null);
    if (log) logs.push(log.items);
  }
  const events = logs.flatMap((items, thread) =>
    items.map((item) => ({ item, thread, at: Date.parse(item.ts ?? '') || 0 })),
  );
  events.sort((a, b) => a.at - b.at);
  const result: ChatItem[] = [];
  let prev = 0;
  for (const { item, thread } of events) {
    if (thread !== prev) {
      result.push({ i: result.length, kind: 'note', text: thread ? t('Дополнительный чат Codex') : t('Основной чат Codex'), ts: item.ts });
      prev = thread;
    }
    result.push({ ...item, i: result.length });
  }
  return result;
}

export async function readChat(path: string | null | undefined, query: { before?: number; from?: number; limit?: number }, sides: string[] = []): Promise<ChatPage> {
  if (!path) return { items: [], total: 0 };
  const log = await loadChatLog(path);
  const items = sides.length ? await combinedChat(log.items, sides) : log.items;
  const total = items.length;
  if (query.from != null) {
    const from = Math.max(0, Math.max(query.from, total - FROM_MAX));
    return { items: items.slice(from).map((x) => structuredClone(x)), total };
  }
  const limit = Math.max(1, Math.min(query.limit ?? 60, 300));
  const end = Math.min(total, Math.max(0, query.before ?? total));
  return { items: items.slice(Math.max(0, end - limit), end).map((x) => structuredClone(x)), total };
}

export async function readChatImage(path: string | null | undefined, lineOffset: number, n: number): Promise<{ data: Buffer; mime: string }> {
  if (!path) throw notFound('no transcript');
  if (!Number.isInteger(lineOffset) || lineOffset < 0 || !Number.isInteger(n) || n < 0) throw badRequest('bad image ref');
  const handle = await open(path, 'r').catch(() => null);
  if (!handle) throw notFound('no transcript');
  try {
    const { size } = await handle.stat();
    if (lineOffset >= size) throw notFound('image not found');
    if (lineOffset > 0) {
      const prev = Buffer.alloc(1);
      await handle.read(prev, 0, 1, lineOffset - 1);
      if (prev[0] !== 10) throw badRequest('bad image ref');
    }
    const parts: Buffer[] = [];
    let pos = lineOffset;
    let total = 0;
    for (;;) {
      const len = Math.min(CHUNK, size - pos);
      if (len <= 0) break;
      const buf = Buffer.alloc(len);
      const { bytesRead } = await handle.read(buf, 0, len, pos);
      if (!bytesRead) break;
      const nl = buf.subarray(0, bytesRead).indexOf(10);
      parts.push(buf.subarray(0, nl < 0 ? bytesRead : nl));
      total += nl < 0 ? bytesRead : nl;
      if (nl >= 0) break;
      if (total > IMAGE_LINE_MAX) throw badRequest('line is too long');
      pos += bytesRead;
    }
    let line: Raw;
    try {
      line = JSON.parse(Buffer.concat(parts).toString('utf8')) as Raw;
    } catch {
      throw badRequest('bad image ref');
    }
    const content = obj(line.message).content;
    const images = line.type === 'user' && Array.isArray(content) ? content.map(obj).filter((b) => b.type === 'image') : [];
    const source = obj(images[n]?.source);
    const mime = str(source.media_type);
    const data = str(source.data);
    if (source.type !== 'base64' || !mime || !data || !/^image\/(png|jpeg|gif|webp)$/.test(mime)) throw notFound('image not found');
    return { data: Buffer.from(data, 'base64'), mime };
  } finally {
    await handle.close();
  }
}
