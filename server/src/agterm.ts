import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadChatLog } from './chat.js';
import type { CodexThread, CodexThreads } from './codex.js';
import { createInterface } from 'node:readline';
import { t } from '../../shared/i18n.js';

export const KNOWN_AGENTS = ['claude', 'codex', 'kimi', 'opencode', 'pi', 'gemini', 'cursor-agent', 'aider', 'crush', 'goose', 'kilo', 'kilocode'];
const HOSTS = ['node', 'bun', 'deno', 'python3', 'python'];
const SHELLS = ['zsh', 'bash', 'sh'];

export type AgtermStatus = 'idle' | 'active' | 'blocked' | 'completed';
export type PaneName = 'left' | 'right';

export interface AgtermTab {
  id: string;
  name: string;
  cwd: string;
  foreground?: Partial<Record<PaneName, string | null>>;
  windowId?: string;
  idleShell?: boolean;
  repurposed?: boolean;
  lastSelectedAt?: number;
}

export interface AgtermPane {
  sessionId: string;
  paneId?: string;
  pendingMessages?: number;
  remote?: boolean;
  pane: PaneName;
  tabName: string;
  cwd: string;
  argv: string[];
  thread?: CodexThread;
  agent: string;
  status: AgtermStatus;
  statusAt?: number;
}

export interface AgtermSnapshot {
  scanStartedAt: number;
  partial?: boolean;
  closedTabs?: ReadonlySet<string>;
  tabs: Map<string, AgtermTab>;
  panes: AgtermPane[];
}

const KEY_GAP_MS = 350;
/**
 * Longer text goes as one bracketed paste. Typed text reaches Claude Code in pieces, and it takes a long piece for a paste:
 * the prompt then breaks in the middle of a word, the first bytes stay typed and the rest is wrapped in <pasted_content>.
 */
export const TYPE_MAX = 400;
const CODEX_PASTE_DELAY_MS = 350;
const CODEX_RECEIPT_MS = 8000;
const CODEX_RETRY_MS = 1500;

interface SendOptions {
  bracketedPaste?: boolean;
  codexTranscript?: () => string | null;
  paneId?: string;
  beforeInput?: (phase: 'paste' | 'submit') => Promise<void>;
}

export interface Agterm {
  readonly running: boolean;
  current?(): AgtermSnapshot | null;
  hasTab(agtermSessionId: string): boolean;
  tabName(agtermSessionId: string): string | null;
  send(agtermSessionId: string, pane: string | null, text: string, options?: SendOptions): Promise<void>;
  interrupt(agtermSessionId: string, pane: string | null): Promise<void>;
  keys?(agtermSessionId: string, pane: string | null, steps: string[]): Promise<void>;
  /** The visible screen, or with `lines` the last lines of the buffer whatever the tab is scrolled to. */
  screen?(agtermSessionId: string, pane: string | null, lines?: number): Promise<string>;
  cursor?(agtermSessionId: string, pane: string | null): Promise<number>;
  createSession?(input: { cwd: string; command?: string; name: string; after?: string | null }): Promise<string>;
  closeSession?(agtermSessionId: string): Promise<void>;
  closeIdleSession?(id: string, since: number): Promise<boolean>;
  focusSession?(agtermSessionId: string, pane: string | null): Promise<void>;
  markSeen?(agtermSessionId: string): Promise<void>;
  paneForeground?(agtermSessionId: string, pane: string | null): string | null;
  /** An agent, not a shell prompt or another program, takes what is typed into the pane. */
  agentInForeground?(agtermSessionId: string, pane: string | null): boolean;
  refresh?(): Promise<void>;
}

function foregroundName(argv: unknown): string | null {
  if (!Array.isArray(argv) || !argv.length || typeof argv[0] !== 'string') return null;
  return detectAgent(argv) ?? stripName(argv[0]);
}

export function normalizePane(pane: string | null | undefined): string | null {
  if (!pane) return null;
  const p = pane.trim().toLowerCase();
  if (p === 'left' || p === 'primary' || p === 'top' || p === 'main') return 'left';
  if (p === 'right' || p === 'split' || p === 'bottom') return 'right';
  return p || null;
}

function stripName(arg: string): string {
  let base = basename(arg);
  if (base.startsWith('-')) base = base.slice(1);
  if (base.startsWith('(') && base.endsWith(')')) base = base.slice(1, -1);
  return base;
}

function shellAgent(argv: string[]): string[] | null {
  const flag = argv.findIndex((a, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(a));
  const script = flag > 0 ? argv[flag + 1] : undefined;
  if (typeof script !== 'string') return null;
  for (const segment of script.split(/;|&&|\|\|/)) {
    const words = segment.trim().split(/\s+/).filter((w) => !/^\w+=/.test(w));
    if (words[0] === 'exec') words.shift();
    if (!words[0] || words[0] === 'export') continue;
    const args = words.map((word) => word.replace(/^["']|["']$/g, ''));
    const base = stripName(args[0]);
    if (KNOWN_AGENTS.includes(base)) return [base, ...args.slice(1)];
  }
  return null;
}

export function agentArgv(argv: string[]): string[] {
  return argv.length && HOSTS.includes(stripName(argv[0])) ? argv.slice(1) : argv;
}

export function interactivePane(pane: AgtermPane): boolean {
  const argv = agentArgv(pane.argv);
  const args = SHELLS.includes(stripName(argv[0] ?? '')) ? shellAgent(argv) ?? [] : argv;
  const flags = args.slice(1, args.includes('--') ? args.indexOf('--') : undefined);
  if (pane.agent === 'claude') return !flags.some((arg) => arg === '-p' || arg === '--print');
  if (pane.agent === 'codex') return !flags.some((arg) => ['exec', 'e', 'review'].includes(arg));
  return true;
}

export function detectAgent(argv: unknown): string | null {
  if (!Array.isArray(argv) || argv.length === 0 || typeof argv[0] !== 'string') return null;
  if (SHELLS.includes(stripName(argv[0]))) return shellAgent(argv as string[])?.[0] ?? null;
  const [bin] = agentArgv(argv);
  const name = typeof bin === 'string' ? stripName(bin) : null;
  return name && KNOWN_AGENTS.includes(name) ? name : null;
}

/** The name `paneForeground` gives: an agent, or null for a shell at its prompt, or the name of any other program. */
export function isAgentName(foreground: string | null): boolean {
  return foreground != null && KNOWN_AGENTS.includes(foreground);
}

function normalizeStatus(value: unknown): AgtermStatus {
  return value === 'active' || value === 'blocked' || value === 'completed' ? value : 'idle';
}

interface TreeSession {
  id?: string;
  name?: string;
  cwd?: string;
  splitCwd?: string;
  foreground?: unknown;
  foregroundShell?: string;
  active?: boolean;
  lastSelectedAt?: number;
  realized?: boolean;
  flagged?: boolean;
  remoteHost?: string;
  scratch?: boolean;
  overlay?: boolean;
  ask?: unknown;
  surfaces?: { kind?: string; paneID?: string; originPaneID?: string; remote?: boolean; pendingMessages?: number }[];
  splitForeground?: unknown;
  hasSplit?: boolean;
  status?: unknown;
  statusPane?: unknown;
  statusChangedAt?: number;
}

export function parseTrees(trees: unknown[], windows: (string | null)[] = [], scanStartedAt = Date.now()): AgtermSnapshot {
  const tabs = new Map<string, AgtermTab>();
  const panes: AgtermPane[] = [];
  let partial = false;
  for (const [index, raw] of trees.entries()) {
    const response = raw as { ok?: boolean; result?: { tree?: { workspaces?: { sessions?: TreeSession[] }[] } } };
    const workspaces = response?.result?.tree?.workspaces;
    if (response?.ok === false || !Array.isArray(workspaces)) {
      partial = true;
      continue;
    }
    for (const ws of workspaces) {
      if (!Array.isArray(ws?.sessions)) {
        partial = true;
        continue;
      }
      for (const s of ws.sessions) {
        if (typeof s?.id !== 'string' || !s.id) {
          partial = true;
          continue;
        }
        const name = s.name ?? '';
        const cwd = s.cwd ?? '';
        const foreground: Partial<Record<PaneName, string | null>> = { left: foregroundName(s.foreground) };
        if (s.hasSplit) foreground.right = foregroundName(s.splitForeground);
        const single = s.surfaces?.length === 1 && s.surfaces[0].kind === 'left' && !s.hasSplit && !s.scratch && !s.overlay;
        const shell = s.realized === true && !s.foreground && !!s.foregroundShell;
        const repurposed = !!(s.remoteHost || s.flagged || s.hasSplit || s.scratch || (shell && s.active) ||
          (s.foreground && !isAgentName(foreground.left ?? null)));
        const idleShell = shell && single && !repurposed && s.active === false && !s.ask && s.status !== 'active' && s.status !== 'blocked';
        tabs.set(s.id, { id: s.id, name, cwd, foreground, windowId: windows[index] ?? undefined, idleShell, repurposed, lastSelectedAt: s.lastSelectedAt == null ? undefined : s.lastSelectedAt * 1000 });
        const status = normalizeStatus(s.status);
        const statusPane = typeof s.statusPane === 'string' ? s.statusPane : 'left';
        const sides: [PaneName, unknown, string][] = [['left', s.foreground, cwd]];
        if (s.hasSplit) sides.push(['right', s.splitForeground, s.splitCwd ?? cwd]);
        for (const [pane, argv, paneCwd] of sides) {
          const agent = detectAgent(argv);
          if (!agent) continue;
          const surface = s.surfaces?.find((item) => item.kind === pane);
          panes.push({
            sessionId: s.id,
            ...(surface?.paneID ? { paneId: surface.paneID, pendingMessages: surface.pendingMessages ?? 0 } : {}),
            ...(s.remoteHost || surface?.originPaneID || surface?.remote ? { remote: true } : {}),
            pane,
            tabName: name,
            cwd: paneCwd,
            argv: argv as string[],
            agent,
            status: statusPane === pane ? status : 'idle',
            ...(statusPane === pane && typeof s.statusChangedAt === 'number' ? { statusAt: Math.floor(s.statusChangedAt * 1000) } : {}),
          });
        }
      }
    }
  }
  return { tabs, panes, scanStartedAt, partial };
}

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(bin: string, args: string[], input?: string, timeoutMs = 5000): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
    if (input != null) {
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    }
  });
}

export { run as runAgterm };

export interface WatcherOptions {
  bin: string | null;
  onSnapshot: (snapshot: AgtermSnapshot) => void | Promise<void>;
  onLost?: () => void;
  log?: (msg: string) => void;
  debounceMs?: number;
  pollMs?: number;
  codex?: CodexThreads;
}

export class AgtermWatcher implements Agterm {
  private snapshot: AgtermSnapshot | null = null;
  private readonly closedTabs = new Map<string, number>();
  private child: ChildProcess | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private poll: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private backoff = 1000;
  private stopped = true;
  private refreshing: Promise<void> | null = null;
  private typing = new Map<string, Promise<unknown>>();

  private serial<T>(key: string, job: () => Promise<T>): Promise<T> {
    const prev = this.typing.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    this.typing.set(key, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.typing.get(key) === next) this.typing.delete(key);
      });
    return next;
  }
  private refreshAgain = false;
  private lastError: string | null = null;

  constructor(private readonly opts: WatcherOptions) {}

  get running(): boolean {
    return this.snapshot != null;
  }

  hasTab(agtermSessionId: string): boolean {
    return this.snapshot?.tabs.has(agtermSessionId) ?? false;
  }

  paneForeground(agtermSessionId: string, pane: string | null): string | null {
    const side: PaneName = normalizePane(pane) === 'right' ? 'right' : 'left';
    return this.snapshot?.tabs.get(agtermSessionId)?.foreground?.[side] ?? null;
  }

  agentInForeground(agtermSessionId: string, pane: string | null): boolean {
    return isAgentName(this.paneForeground(agtermSessionId, pane));
  }

  tabName(agtermSessionId: string): string | null {
    return this.snapshot?.tabs.get(agtermSessionId)?.name ?? null;
  }

  current(): AgtermSnapshot | null {
    return this.snapshot;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    if (!this.opts.bin) {
      this.log('agtermctl not found, agterm integration disabled');
      return;
    }
    this.spawnEvents();
    void this.refresh();
    this.poll = setInterval(() => void this.refresh(), this.opts.pollMs ?? 15_000);
    this.poll.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.debounce) clearTimeout(this.debounce);
    if (this.poll) clearInterval(this.poll);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.debounce = this.poll = this.restartTimer = null;
    if (this.child) {
      this.child.removeAllListeners('exit');
      this.child.kill('SIGTERM');
      this.child = null;
    }
  }

  scheduleRefresh(): void {
    if (this.stopped) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.refresh();
    }, this.opts.debounceMs ?? 300);
  }

  refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null;
      if (this.refreshAgain && !this.stopped) {
        this.refreshAgain = false;
        void this.refresh();
      }
    });
    return this.refreshing;
  }

  async send(agtermSessionId: string, pane: string | null, text: string, options?: SendOptions): Promise<void> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const paneArg = normalizePane(pane) ?? 'left';
    const paneId = options?.paneId ?? (options?.codexTranscript && this.snapshot?.panes.find((p) => p.sessionId === agtermSessionId && p.pane === paneArg)?.paneId);
    const base = ['session', 'type', '--target', agtermSessionId, ...(paneId ? ['--pane-id', paneId] : ['--pane', paneArg])];
    await this.serial(`${agtermSessionId}:${paneArg}`, async () => {
      const transcript = options?.codexTranscript;
      const originalPath = transcript?.();
      const offsets = new Map<string, number>();
      const transcripts = async (path: string) => [path, ...(await this.opts.codex?.sideChats(path) ?? [])];
      let files = originalPath ? await transcripts(originalPath) : [];
      const readLog = (file: string) => file === files[0] ? loadChatLog(file) : loadChatLog(file).catch(() => null);
      for (const file of files) offsets.set(file, (await readLog(file))?.items.length ?? 0);
      const beforeInput = async (phase: 'paste' | 'submit') => {
        await options?.beforeInput?.(phase);
        if (!transcript) return;
        const window = this.snapshot?.tabs.get(agtermSessionId)?.windowId;
        const result = await run(bin, ['tree', '--json', ...(window ? ['--window', window] : [])]);
        const live = result.code === 0 && parseTrees([JSON.parse(result.stdout)]).panes.find((p) =>
          p.sessionId === agtermSessionId && (paneId ? p.paneId === paneId : p.pane === paneArg));
        if (!live || live.agent !== 'codex' || !interactivePane(live) || (originalPath && transcript() !== originalPath)) {
          throw new Error(t('В этой вкладке агент не запущен, сообщение не отправлено. Возобнови сессию или открой вкладку.'));
        }
      };
      const prompt = text.replace(/\r\n?/g, '\n').trim();
      const shellCommand = prompt.startsWith('!') ? prompt.slice(1).trim() : null;
      const bareSkill = !!transcript && /^\$[\w.:-]+$/.test(prompt);
      const hasDraft = async () => {
        if (prompt.includes('\n')) return false;
        const screen = await this.screen(agtermSessionId, paneArg).catch(() => '');
        return screen.split('\n').findLast((line) => line.startsWith('› '))?.slice(2).trim() === prompt;
      };
      const sendEnter = async () => {
        await beforeInput('submit');
        const result = await run(bin, [...base, '\r'], undefined, 10_000);
        if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `agtermctl exited with ${result.code}`);
      };
      const draft = transcript && (await hasDraft());
      if (!draft || bareSkill) {
        const value = bareSkill ? (draft ? ' ' : prompt + ' ') : text;
        const input = options?.bracketedPaste || value.includes('\n') || value.length > TYPE_MAX ? `\x1b[200~${value}\x1b[201~` : value;
        await beforeInput('paste');
        const typed = await run(bin, [...base, '--stdin'], input, 10_000);
        if (typed.code !== 0) throw new Error(typed.stderr.trim() || typed.stdout.trim() || `agtermctl exited with ${typed.code}`);
        await delay(transcript ? CODEX_PASTE_DELAY_MS : 150);
      }
      const submittedAt = Date.now();
      await sendEnter();
      if (!transcript) return;

      if (!originalPath) void this.refresh();
      const received = async (refreshSides = false) => {
        const path = transcript();
        if (!path) return false;
        if (refreshSides || path !== files[0]) files = await transcripts(path);
        for (const file of files) {
          const log = await readLog(file);
          if (log && log.items.slice(offsets.get(file) ?? 0).some((item) =>
            item.kind === 'user' && Date.parse(item.ts ?? '') >= submittedAt &&
            item.text === (item.via === 'bash' ? shellCommand : prompt),
          )) return true;
        }
        return false;
      };
      let checkedDraft = false;
      while (Date.now() - submittedAt < CODEX_RECEIPT_MS) {
        if (await received()) return;
        if (!checkedDraft && Date.now() - submittedAt >= CODEX_RETRY_MS) {
          checkedDraft = true;
          if (!transcript()) void this.refresh();
          // A side chat may have appeared in the Codex index after the first paste.
          if (await received(true)) return;
          // A visible, matching draft can be submitted without pasting the prompt again.
          if (await hasDraft() && !(await received())) await sendEnter();
        }
        await delay(200);
      }
      if (!(await received(true))) throw new Error(t('Codex не подтвердил получение. Проверь вкладку перед повтором.'));
    });
  }

  async keys(agtermSessionId: string, pane: string | null, steps: string[]): Promise<void> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const paneArg = normalizePane(pane) ?? 'left';
    const base = ['session', 'type', '--target', agtermSessionId, '--pane', paneArg];
    await this.serial(`${agtermSessionId}:${paneArg}`, async () => {
      for (const [i, step] of steps.entries()) {
        if (i > 0) await new Promise((r) => setTimeout(r, KEY_GAP_MS));
        const res = /^[\w\r\x1b[\]]{1,4}$/.test(step) ? await run(bin, [...base, step], undefined, 10_000) : await run(bin, [...base, '--stdin'], step, 10_000);
        if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.trim() || `agtermctl exited with ${res.code}`);
      }
    });
  }

  async screen(agtermSessionId: string, pane: string | null, lines?: number): Promise<string> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const tail = lines ? ['--lines', String(lines)] : [];
    const res = await run(bin, ['session', 'text', '--target', agtermSessionId, '--pane', normalizePane(pane) ?? 'left', ...tail], undefined, 10_000);
    if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.trim() || `agtermctl exited with ${res.code}`);
    return res.stdout;
  }

  async cursor(agtermSessionId: string, pane: string | null): Promise<number> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const res = await run(bin, ['surface', 'cursor', '--target', `surface:${agtermSessionId}:${normalizePane(pane) ?? 'left'}`], undefined, 10_000);
    const column = Number(res.stdout.trim());
    if (res.code !== 0 || !res.stdout.trim() || !Number.isInteger(column)) throw new Error(res.stderr.trim() || res.stdout.trim() || `agtermctl exited with ${res.code}`);
    return column;
  }

  async interrupt(agtermSessionId: string, pane: string | null): Promise<void> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const paneArg = normalizePane(pane) ?? 'left';
    const res = await this.serial(`${agtermSessionId}:${paneArg}`, () => run(bin, ['session', 'type', '--target', agtermSessionId, '--pane', paneArg, '\x1b'], undefined, 10_000));
    if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.trim() || `agtermctl exited with ${res.code}`);
  }

  async createSession(input: { cwd: string; command?: string; name: string; after?: string | null }): Promise<string> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const args = ['session', 'new', '--cwd', input.cwd, ...(input.command ? ['--command', input.command] : []), '--name', input.name, '--no-select', '--json'];
    if (input.after) args.push('--after', input.after);
    let res = await run(bin, args, undefined, 10_000);
    if (res.code !== 0 && input.after) res = await run(bin, args.slice(0, -2), undefined, 10_000);
    if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.trim() || `agtermctl exited with ${res.code}`);
    let id: unknown = null;
    try {
      id = (JSON.parse(res.stdout) as { result?: { id?: unknown } }).result?.id;
    } catch {
      id = null;
    }
    if (typeof id !== 'string' || !id) throw new Error(`unexpected agtermctl output: ${res.stdout.trim().slice(0, 200)}`);
    void this.refresh();
    return id;
  }

  async focusSession(agtermSessionId: string, pane: string | null): Promise<void> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const selected = await run(bin, ['session', 'select', '--target', agtermSessionId], undefined, 10_000);
    if (selected.code !== 0) throw new Error(selected.stderr.trim() || selected.stdout.trim() || `agtermctl exited with ${selected.code}`);
    const paneArg = normalizePane(pane);
    if (paneArg) await run(bin, ['session', 'focus', '--target', agtermSessionId, '--pane', paneArg], undefined, 10_000);
    await run('open', ['-a', 'agterm'], undefined, 10_000);
  }

  async markSeen(agtermSessionId: string): Promise<void> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const res = await run(bin, ['session', 'seen', '--target', agtermSessionId], undefined, 10_000);
    if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.trim() || `agtermctl exited with ${res.code}`);
  }

  async closeSession(agtermSessionId: string): Promise<void> {
    const bin = this.opts.bin;
    if (!bin) throw new Error('agtermctl not found');
    const res = await run(bin, ['session', 'close', '--target', agtermSessionId], undefined, 10_000);
    if (res.code !== 0) throw new Error(res.stderr.trim() || res.stdout.trim() || `agtermctl exited with ${res.code}`);
    void this.refresh();
  }

  async closeIdleSession(id: string, since: number): Promise<boolean> {
    const bin = this.opts.bin;
    const windowId = this.snapshot?.tabs.get(id)?.windowId;
    if (!bin || !windowId || this.stopped) return false;
    try {
      const tree = await run(bin, ['tree', '--json', '--window', windowId]);
      if (tree.code !== 0 || this.stopped) return false;
      const tab = parseTrees([JSON.parse(tree.stdout)]).tabs.get(id);
      if (!tab?.idleShell || (tab.lastSelectedAt ?? 0) >= since) return false;
      const result = await run(bin, ['session', 'close', '--target', id, '--window', windowId, '--undoable']);
      if (result.code !== 0) throw new Error(result.stderr.trim() || 'close failed');
      this.log(`closed idle agent tab ${id}`);
      this.scheduleRefresh();
      return true;
    } catch (err) {
      this.log(`idle tab ${id}: ${(err as Error).message}`);
      return false;
    }
  }

  private log(msg: string): void {
    this.opts.log?.(`[agterm] ${msg}`);
  }

  private async doRefresh(): Promise<void> {
    const bin = this.opts.bin;
    if (!bin || this.stopped) return;
    const scanStartedAt = Date.now();
    const closed = new Map(this.closedTabs);
    const trees: unknown[] = [];
    const windows: (string | null)[] = [];
    const list = await run(bin, ['window', 'list', '--json']);
    let windowIds: string[] = [];
    if (list.code === 0) {
      try {
        const parsed = JSON.parse(list.stdout) as { result?: { windows?: { id?: string }[] } };
        const ids = parsed.result?.windows?.map((w) => w.id);
        if (ids?.every((id): id is string => typeof id === 'string' && !!id)) windowIds = ids;
      } catch {
        windowIds = [];
      }
    }
    const targets: (string | null)[] = windowIds.length ? windowIds : [null];
    const results = await Promise.all(targets.map((id) => run(bin, id ? ['tree', '--json', '--window', id] : ['tree', '--json'])));
    for (const [index, r] of results.entries()) {
      if (r.code !== 0) continue;
      try {
        const parsed = JSON.parse(r.stdout) as { ok?: boolean };
        if (parsed.ok !== false) {
          trees.push(parsed);
          windows.push(targets[index]);
        }
      } catch {
        continue;
      }
    }
    if (this.stopped) return;
    if (!trees.length) {
      const error = (results[0]?.stderr || list.stderr || 'tree failed').trim();
      if (this.snapshot || this.lastError !== error) this.log(`unavailable: ${error}`);
      this.lastError = error;
      const hadSnapshot = this.snapshot != null;
      this.snapshot = null;
      if (hadSnapshot) this.opts.onLost?.();
      return;
    }
    if (!this.snapshot) this.log('connected');
    this.lastError = null;
    const snapshot = parseTrees(trees, windows, scanStartedAt);
    snapshot.partial ||= !windowIds.length || trees.length !== targets.length;
    if (this.opts.codex) {
      const panes = snapshot.panes.filter((p) => p.agent === 'codex');
      const threads = await this.opts.codex.find(panes).catch(() => new Map<AgtermPane, CodexThread>());
      for (const [pane, thread] of threads) {
        pane.thread = thread;
        if (pane.pane === 'left' && thread.name && pane.tabName === `codex ${basename(pane.cwd)}` && thread.name !== pane.tabName) {
          await run(bin, ['session', 'rename', thread.name.slice(0, 100), '--target', pane.sessionId]);
        }
      }
    }
    if (this.stopped) return;
    try {
      const confirmed = [...closed].filter(([id, seq]) => this.closedTabs.get(id) === seq);
      snapshot.closedTabs = new Set(confirmed.map(([id]) => id));
      this.snapshot = snapshot;
      await this.opts.onSnapshot(this.snapshot);
      for (const [id, seq] of confirmed) {
        if (this.closedTabs.get(id) === seq) this.closedTabs.delete(id);
      }
    } catch (err) {
      this.log(`sync failed: ${(err as Error).message}`);
    }
  }

  private spawnEvents(): void {
    const bin = this.opts.bin;
    if (!bin || this.stopped) return;
    const startedAt = Date.now();
    const child = spawn(bin, ['events', '--json', '--kind', 'status,session.created,session.closed,tree.changed'], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    child.on('error', () => undefined);
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      try {
        const event = JSON.parse(line);
        if (typeof event.session === 'string') {
          if (event.kind === 'session.closed') this.closedTabs.set(event.session, event.seq);
          if (event.kind === 'session.created') this.closedTabs.delete(event.session);
        }
      } catch {
        this.log('invalid agterm event');
      }
      this.scheduleRefresh();
    });
    child.stderr.on('data', () => undefined);
    child.on('exit', (code) => {
      if (this.child === child) this.child = null;
      if (this.stopped) return;
      if (Date.now() - startedAt > 30_000) this.backoff = 1000;
      const delay = this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30_000);
      if (this.snapshot) this.log(`events exited (${code}), restarting in ${delay}ms`);
      void this.refresh();
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        this.spawnEvents();
        void this.refresh();
      }, delay);
      this.restartTimer.unref();
    });
  }
}

export class FakeAgterm implements Agterm {
  running = true;
  tabs = new Map<string, string>();
  sent: { target: string; pane: string | null; text: string }[] = [];
  created: { cwd: string; command?: string; name: string; after?: string | null }[] = [];
  interrupted: { target: string; pane: string | null }[] = [];
  closed: string[] = [];
  failWith: string | null = null;
  /** `tab:pane` -> what runs there; null is a shell at its prompt. */
  foregrounds = new Map<string, string | null>();

  paneForeground(id: string, pane: string | null): string | null {
    return this.foregrounds.get(`${id}:${normalizePane(pane) ?? 'left'}`) ?? null;
  }

  /** A tab whose foreground a test did not set has its agent running: most tests are not about a dead agent. */
  agentInForeground(id: string, pane: string | null): boolean {
    const key = `${id}:${normalizePane(pane) ?? 'left'}`;
    return this.foregrounds.has(key) ? isAgentName(this.foregrounds.get(key) ?? null) : true;
  }

  hasTab(id: string): boolean {
    return this.running && this.tabs.has(id);
  }

  tabName(id: string): string | null {
    return this.running ? (this.tabs.get(id) ?? null) : null;
  }

  async send(target: string, pane: string | null, text: string, options?: SendOptions): Promise<void> {
    await options?.beforeInput?.('paste');
    await options?.beforeInput?.('submit');
    if (this.failWith) throw new Error(this.failWith);
    this.sent.push({ target, pane, text });
  }

  keyed: { target: string; pane: string | null; steps: string[] }[] = [];
  screens = new Map<string, string>();
  /** Buffer tails, for a tab scrolled away from its bottom. Without one the tail is the screen. */
  tails = new Map<string, string>();

  async screen(target: string, _pane?: string | null, lines?: number): Promise<string> {
    const text = (lines ? this.tails.get(target) : undefined) ?? this.screens.get(target);
    if (text == null) throw new Error('no screen');
    return text;
  }

  cursors = new Map<string, number>();

  async cursor(target: string): Promise<number> {
    const column = this.cursors.get(target);
    if (column == null) throw new Error('no cursor');
    return column;
  }

  async keys(target: string, pane: string | null, steps: string[]): Promise<void> {
    if (this.failWith) throw new Error(this.failWith);
    this.keyed.push({ target, pane, steps });
    this.onKeys?.(target, steps);
  }

  onKeys: ((target: string, steps: string[]) => void) | null = null;

  async interrupt(target: string, pane: string | null): Promise<void> {
    if (this.failWith) throw new Error(this.failWith);
    this.interrupted.push({ target, pane });
  }

  async createSession(input: { cwd: string; command?: string; name: string; after?: string | null }): Promise<string> {
    if (this.failWith) throw new Error(this.failWith);
    this.created.push(input);
    const id = `NEW-${this.created.length}`;
    this.tabs.set(id, input.name);
    return id;
  }

  marked: string[] = [];

  async markSeen(id: string): Promise<void> {
    if (this.failWith) throw new Error(this.failWith);
    this.marked.push(id);
  }

  async closeSession(id: string): Promise<void> {
    if (this.failWith) throw new Error(this.failWith);
    this.closed.push(id);
    this.tabs.delete(id);
  }
}
