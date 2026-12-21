import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { loadChatLog, type ChatLog } from './chat.js';
import { agentArgv, type AgtermPane } from './agterm.js';

const exec = promisify(execFile);
const UUID = /([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\.jsonl$/i;
const SHARED_LAUNCH_WINDOW_MS = 60_000;
const CODEX_SUBCOMMANDS = new Set([
  'agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'mcp-server', 'plugin', 'app-server', 'remote-control',
  'app', 'completion', 'update', 'doctor', 'sandbox', 'debug', 'resume', 'queue', 'archive', 'delete', 'migrate-rollouts',
  'migrate-nfs-db', 'unarchive', 'fork', 'exec-server', 'features', 'help', 'apply', 'a', 'cloud',
]);

export function codexThreadId(path: string): string | null {
  const file = basename(path);
  return file.startsWith('rollout-') ? UUID.exec(file)?.[1] ?? null : null;
}

export interface CodexThread {
  path: string;
  name: string | null;
  turn: ChatLog['turn'];
}

interface RolloutMetadata {
  source?: string;
  thread_source?: string;
  forked_from_id?: string;
  originator?: string;
  cwd?: string;
  timestamp?: string;
}

/** Side chats share the terminal, but each has a separate rollout, possibly on a different day. */
export async function codexSideChats(root: string, path: string): Promise<string[]> {
  const parent = codexThreadId(path);
  if (!parent) return [];
  return (await verifiedSideChats(root, 'attached_thread_parent_id', parent)).map((row) => row.rollout_path);
}

export async function codexSideChatParent(root: string, thread: string): Promise<string | null> {
  const rows = await verifiedSideChats(root, 'id', thread);
  return rows.length === 1 ? rows[0].attached_thread_parent_id : null;
}

async function verifiedSideChats(root: string, column: 'attached_thread_parent_id' | 'id', value: string) {
  const files = await readdir(root).catch(() => []);
  const index = files.filter((f) => /^state_\d+\.sqlite$/.test(f)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  if (!index) return [];

  let db: Database.Database | undefined;
  let rows: { id: string; rollout_path: string; attached_thread_parent_id: string }[];
  try {
    db = new Database(join(root, index), { readonly: true, fileMustExist: true, timeout: 50 });
    rows = db.prepare(`SELECT id, rollout_path, attached_thread_parent_id FROM threads
      WHERE ${column} = ? AND thread_source = 'tui_side_chat' ORDER BY id`).all(value) as typeof rows;
  } catch {
    // Older Codex versions may have no side chat index.
    return [];
  } finally {
    db?.close();
  }
  const verified: typeof rows = [];
  for (const row of rows) {
    const { id, rollout_path: file, attached_thread_parent_id: parent } = row;
    if (!parent) continue;
    if (typeof file !== 'string' || id === parent || codexThreadId(file) !== id) continue;
    if (!['sessions', 'archived_sessions'].some((dir) => resolve(file).startsWith(resolve(root, dir) + sep))) continue;
    const meta = await rolloutMetadata(file);
    if (meta?.thread_source === 'tui_side_chat' && meta.forked_from_id === parent) verified.push(row);
  }
  return verified;
}

async function rolloutMetadata(path: string): Promise<RolloutMetadata | null> {
  const input = createReadStream(path, { encoding: 'utf8' });
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const record = JSON.parse(line);
      return record.type === 'session_meta' ? record.payload ?? null : null;
    }
  } catch {
    return null;
  } finally {
    input.destroy();
  }
  return null;
}

export function matchCodexProcesses(panes: AgtermPane[], files: string, processes: string, commands: string, root: string) {
  const paths = new Map<string, Set<string>>();
  let pid = '';
  for (const line of files.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1);
    if (!line.startsWith('n' + join(root, 'sessions') + '/') || !codexThreadId(line)) continue;
    const set = paths.get(pid) ?? new Set<string>();
    set.add(line.slice(1));
    paths.set(pid, set);
  }
  const argvByPid = new Map<string, string>();
  for (const line of commands.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) argvByPid.set(m[1], m[2].trimEnd());
  }
  const matches = new Map<AgtermPane, Set<string>>();
  const foreground = new Map<string, AgtermPane>();
  for (const line of processes.split('\n')) {
    const process = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/.exec(line);
    if (!process || process[2] !== process[3]) continue;
    const argv = argvByPid.get(process[1]);
    if (!argv || !process[4].startsWith(argv + ' ')) continue;
    const env = process[4].slice(argv.length + 1).split(/\s+/);
    const inTab = panes.filter((p) => env.includes('AGTERM_SESSION_ID=' + p.sessionId));
    if (!inTab.length) continue;
    const exact = inTab.filter((p) => p.argv.join(' ').replace(/[\x00-\x1f]/g, (c) => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0')) === argv);
    const pane = exact.length === 1 ? exact[0] : inTab.find((p) => env.includes('AGTERM_PANE=' + p.pane));
    if (!pane) continue;
    foreground.set(process[1], pane);
    const open = paths.get(process[1]);
    if (!open?.size) continue;
    const set = matches.get(pane) ?? new Set<string>();
    for (const path of open) set.add(path);
    matches.set(pane, set);
  }
  const shared = new Set<string>();
  for (const [pid, open] of paths) {
    if (argvByPid.get(pid)?.match(/(?:^|\/)codex app-server(?: |$)/)) {
      for (const path of open) shared.add(path);
    }
  }
  for (const pane of panes) {
    const [bin, command, id] = agentArgv(pane.argv);
    if (matches.has(pane) || !bin || basename(bin) !== 'codex' || command !== 'resume' || !id) continue;
    const candidates = [...shared].filter((path) => codexThreadId(path) === id);
    if (candidates.length === 1) matches.set(pane, new Set(candidates));
  }
  return { matches, foreground, shared };
}

function launchPrompt(pane: AgtermPane): string | null {
  const argv = agentArgv(pane.argv);
  if (argv[1] === 'resume') return null;
  if (argv.at(-2) === '--') return argv.at(-1)?.trim() || null;
  if (argv.length !== 2 || argv[1].startsWith('-') || CODEX_SUBCOMMANDS.has(argv[1])) return null;
  return argv[1].trim() || null;
}

export async function matchSharedCodexLaunches(
  foreground: ReadonlyMap<string, AgtermPane>,
  shared: ReadonlySet<string>,
  matches: Map<AgtermPane, Set<string>>,
  started: ReadonlyMap<string, number>,
): Promise<void> {
  const launches = [...foreground].flatMap(([pid, pane]) => {
    const prompt = launchPrompt(pane);
    const at = started.get(pid);
    if (matches.has(pane) || at == null || !prompt) return [];
    return [{ pane, prompt, at }];
  });
  if (!launches.length) return;

  const used = new Set([...matches.values()].flatMap((files) => [...files]));
  const candidates = new Map<AgtermPane, Set<string>>();
  const claims = new Map<string, Set<AgtermPane>>();
  for (const path of shared) {
    if (used.has(path)) continue;
    const meta = await rolloutMetadata(path);
    if (meta?.originator !== 'codex-tui' || meta.thread_source === 'tui_side_chat' || !meta.timestamp) continue;
    const created = Date.parse(meta.timestamp);
    const possible = launches.filter(({ pane, at }) => pane.cwd === meta.cwd && created >= at && created <= at + SHARED_LAUNCH_WINDOW_MS);
    if (!possible.length) continue;
    const log = await loadChatLog(path).catch(() => null);
    if (!log) continue;
    for (const { pane, prompt } of possible) {
      if (log.turn.firstPrompt !== prompt) continue;
      const files = candidates.get(pane) ?? new Set<string>();
      files.add(path);
      candidates.set(pane, files);
      const owners = claims.get(path) ?? new Set<AgtermPane>();
      owners.add(pane);
      claims.set(path, owners);
    }
  }
  const remaining = new Set(candidates.keys());
  for (const start of remaining) {
    const panes = new Set([start]);
    const files = new Set<string>();
    for (const pane of panes) {
      remaining.delete(pane);
      for (const path of candidates.get(pane)!) {
        if (files.has(path)) continue;
        files.add(path);
        for (const owner of claims.get(path)!) panes.add(owner);
      }
    }
    if (panes.size !== files.size) continue;

    const resolved = new Map<AgtermPane, string>();
    while (files.size) {
      const path = [...files].find((file) => claims.get(file)?.size === 1);
      if (!path) break;
      const [pane] = claims.get(path)!;
      resolved.set(pane, path);
      files.delete(path);
      for (const file of candidates.get(pane)!) claims.get(file)!.delete(pane);
    }
    if (files.size) continue;
    for (const [pane, path] of resolved) matches.set(pane, new Set([path]));
  }
}

export class CodexThreads {
  private titles = new Map<string, string>();
  private modified = -1;

  constructor(private readonly root: string) {}

  sideChats(path: string): Promise<string[]> {
    return codexSideChats(this.root, path);
  }

  async find(panes: AgtermPane[]): Promise<Map<AgtermPane, CodexThread>> {
    const result = new Map<AgtermPane, CodexThread>();
    if (!panes.length) return result;
    const options = { timeout: 3000, maxBuffer: 8 * 1024 * 1024 };
    const { stdout } = await exec('/usr/sbin/lsof', ['-nP', '-w', '-a', '-c', '/^codex$/', '-Fpn'], options);
    const pids = [...stdout.matchAll(/^p(\d+)$/gm)].map((m) => m[1]);
    if (!pids.length) return result;
    const target = ['-p', pids.join(','), '-o'];
    const [ps, commands] = await Promise.all([
      exec('/bin/ps', ['eww', ...target, 'pid=,pgid=,tpgid=,command='], options),
      exec('/bin/ps', ['-ww', ...target, 'pid=,command='], options),
    ]);
    const { matches: paths, foreground, shared } = matchCodexProcesses(panes, stdout, ps.stdout, commands.stdout, this.root);
    if (shared.size && [...foreground.values()].some((pane) => !paths.has(pane) && launchPrompt(pane))) {
      const starts = await exec('/bin/ps', ['-ww', '-p', [...foreground.keys()].join(','), '-o', 'pid=,lstart='], {
        ...options,
        env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
      }).catch(() => null);
      const started = new Map<string, number>();
      for (const line of starts?.stdout.split('\n') ?? []) {
        const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
        if (m) started.set(m[1], Date.parse(m[2] + ' UTC'));
      }
      await matchSharedCodexLaunches(foreground, shared, paths, started);
    }
    const index = join(this.root, 'session_index.jsonl');
    const modified = (await stat(index).catch(() => null))?.mtimeMs;
    if (modified != null && modified !== this.modified) {
      const titles = new Map<string, string>();
      for (const line of (await readFile(index, 'utf8')).split('\n')) {
        if (!line) continue;
        try {
          const entry = JSON.parse(line);
          if (typeof entry.id === 'string' && typeof entry.thread_name === 'string') titles.set(entry.id, entry.thread_name);
        } catch {
          continue;
        }
      }
      this.titles = titles;
      this.modified = modified;
    }
    for (const [pane, candidates] of paths) {
      const files = [...candidates];
      let path = files[0];
      if (files.length > 1) {
        const metadata = await Promise.all(files.map(rolloutMetadata));
        const parents = files.filter((_, i) => metadata[i]?.source === 'cli' && metadata[i]?.thread_source !== 'tui_side_chat');
        if (parents.length !== 1) continue;
        path = parents[0];
      }
      const log = await loadChatLog(path);
      result.set(pane, { path, name: this.titles.get(codexThreadId(path)!) ?? null, turn: { ...log.turn } });
    }
    return result;
  }
}
