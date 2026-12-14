import type { SlashArg, SlashCommand } from './types.js';

export interface SlashToken {
  start: number;
  end: number;
  word: string;
  query: string;
}

export function skillPrefix(agent?: string): '/' | '$' {
  return agent === 'codex' ? '$' : '/';
}

const SLASH_BEFORE = /[\s("'`[]/;
const SLASH_WORD = /[\w:.-]/;

export function slashToken(text: string, caret: number, prefix = '/'): SlashToken | null {
  let from = caret;
  while (from > 0 && SLASH_WORD.test(text[from - 1])) from--;
  if (from < 1 || text[from - 1] !== prefix) return null;
  const start = from - 1;
  if (start > 0 && !SLASH_BEFORE.test(text[start - 1])) return null;
  let end = from;
  while (end < text.length && SLASH_WORD.test(text[end])) end++;
  if (end < text.length && !/\s/.test(text[end])) return null;
  return { start, end, word: text.slice(from, end), query: text.slice(from, caret) };
}

export function slashTyping(text: string): boolean {
  return /(?<=^|[\s("'`[])\/[\w:.-]+[ \t]/.test(text);
}

function subsequence(name: string, q: string): boolean {
  let at = 0;
  for (const ch of name) if (ch === q[at] && ++at === q.length) return true;
  return q.length === 0;
}

function score(c: SlashCommand, q: string): number {
  const name = c.name.toLowerCase();
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.split(/[:-]/).some((part) => part.startsWith(q))) return 2;
  if (name.includes(q)) return 3;
  if (c.description.toLowerCase().includes(q)) return 4;
  if (subsequence(name, q)) return 5;
  return -1;
}

export function filterCommands(list: SlashCommand[], query: string): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list
    .map((c) => ({ c, s: score(c, q) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.c.name.localeCompare(b.c.name))
    .map((x) => x.c);
}

export function applyCommand(text: string, token: SlashToken, name: string): { text: string; caret: number } {
  const head = `${text.slice(0, token.start)}${text[token.start]}${name}`;
  const rest = text.slice(token.end);
  if (/^\s/.test(rest)) return { text: head + rest, caret: head.length + 1 };
  return { text: `${head} ${rest}`, caret: head.length + 1 };
}

export interface ArgToken {
  command: SlashCommand;
  start: number;
  end: number;
  word: string;
  query: string;
  empty: boolean;
  used: string[];
}

const flagOf = (word: string) => word.replace(/=.*$/, '');

export function argToken(text: string, caret: number, commands: SlashCommand[]): ArgToken | null {
  if (caret <= 0) return null;
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1;
  const re = /(?<=^|[\s("'`[])\/([\w:.-]+)[ \t]/g;
  const head = text.slice(lineStart, caret);
  let command: SlashCommand | undefined;
  let from = 0;
  for (let m = re.exec(head); m; m = re.exec(head)) {
    const found = commands.find((c) => c.name === m[1]);
    if (!found?.hint) continue;
    command = found;
    from = lineStart + m.index + 1 + m[1].length;
  }
  if (!command || caret <= from) return null;
  const nl = text.indexOf('\n', caret);
  const lineEnd = nl < 0 ? text.length : nl;
  let start = caret;
  while (start > from && !/\s/.test(text[start - 1])) start--;
  let end = caret;
  while (end < lineEnd && !/\s/.test(text[end])) end++;
  const others = `${text.slice(from, start)} ${text.slice(end, lineEnd)}`.split(/\s+/).filter((w) => w.startsWith('--'));
  return { command, start, end, word: text.slice(start, end), query: text.slice(start, caret), empty: !text.slice(from, lineEnd).trim(), used: others.map(flagOf) };
}

export function filterArgs(token: ArgToken): SlashArg[] {
  const args = token.command.args ?? [];
  if (token.word && !token.word.startsWith('-')) return [];
  const q = flagOf(token.query).toLowerCase();
  const bare = q.replace(/^-+/, '');
  const loose = bare.length >= 2;
  const taken = new Set(args.filter((a) => token.used.includes(a.flag) && a.group != null).map((a) => a.group));
  return args
    .filter((a) => !token.used.includes(a.flag) && (a.group == null || !taken.has(a.group)))
    .map((a) => ({ a, s: a.flag.startsWith(q) ? 0 : loose && a.flag.includes(bare) ? 1 : loose && a.description.toLowerCase().includes(bare) ? 2 : -1 }))
    .filter((x) => x.s >= 0)
    .sort((x, y) => x.s - y.s)
    .map((x) => x.a);
}

export function applyArg(text: string, token: ArgToken, flag: string): { text: string; caret: number } {
  const head = text.slice(0, token.start) + flag;
  const rest = text.slice(token.end);
  if (/^\s/.test(rest)) return { text: head + rest, caret: head.length + 1 };
  return { text: `${head} ${rest}`, caret: head.length + 1 };
}
