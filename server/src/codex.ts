import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { loadChatLog, type ChatLog } from './chat.js';
import { agentArgv, type AgtermPane } from './agterm.js';

const exec = promisify(execFile);
const UUID = /([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\.jsonl$/i;

export function codexThreadId(path: string): string | null {
  const file = basename(path);
  return file.startsWith('rollout-') ? UUID.exec(file)?.[1] ?? null : null;
}

export interface CodexThread {
  path: string;
  name: string | null;
  turn: ChatLog['turn'];
}

async function primaryRollout(path: string): Promise<boolean> {
  const input = createReadStream(path, { encoding: 'utf8' });
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const record = JSON.parse(line);
      return record.type === 'session_meta' && record.payload?.source === 'cli';
    }
  } catch {
    return false;
  } finally {
    input.destroy();
  }
  return false;
}

export function matchCodexProcesses(panes: AgtermPane[], files: string, processes: string, commands: string, root: string): Map<AgtermPane, Set<string>> {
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
  for (const line of processes.split('\n')) {
    const process = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/.exec(line);
    if (!process || process[2] !== process[3]) continue;
    const open = paths.get(process[1]);
    if (!open?.size) continue;
    const argv = argvByPid.get(process[1]);
    if (!argv || !process[4].startsWith(argv + ' ')) continue;
    const env = process[4].slice(argv.length + 1).split(/\s+/);
    const inTab = panes.filter((p) => env.includes('AGTERM_SESSION_ID=' + p.sessionId));
    if (!inTab.length) continue;
    const exact = inTab.filter((p) => p.argv.join(' ').replace(/[\x00-\x1f]/g, (c) => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0')) === argv);
    const pane = exact.length === 1 ? exact[0] : inTab.find((p) => env.includes('AGTERM_PANE=' + p.pane));
    if (!pane) continue;
    const set = matches.get(pane) ?? new Set<string>();
    for (const path of open) set.add(path);
    matches.set(pane, set);
  }
  for (const pane of panes) {
    const [bin, command, id] = agentArgv(pane.argv);
    if (matches.has(pane) || !bin || basename(bin) !== 'codex' || command !== 'resume' || !id) continue;
    const candidates = new Set<string>();
    for (const [pid, open] of paths) {
      if (!argvByPid.get(pid)?.match(/(?:^|\/)codex app-server(?: |$)/)) continue;
      for (const path of open) if (codexThreadId(path) === id) candidates.add(path);
    }
    if (candidates.size === 1) matches.set(pane, candidates);
  }
  return matches;
}

export class CodexThreads {
  private titles = new Map<string, string>();
  private modified = -1;

  constructor(private readonly root: string) {}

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
    const paths = matchCodexProcesses(panes, stdout, ps.stdout, commands.stdout, this.root);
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
        const primary = await Promise.all(files.map(primaryRollout));
        const parents = files.filter((_, i) => primary[i]);
        if (parents.length !== 1) continue;
        path = parents[0];
      }
      const log = await loadChatLog(path);
      result.set(pane, { path, name: this.titles.get(codexThreadId(path)!) ?? null, turn: { ...log.turn } });
    }
    return result;
  }
}
