import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { isIdea } from './cards.js';
import { badRequest, notFound } from './errors.js';
import { expandHome } from './launch.js';

/** `editor` is the app name for `open -a`; null opens the file with the default app of macOS. */
export type FileOpener = (editor: string | null, file: string, line: number | null) => Promise<void>;

const URL_SCHEMES: Record<string, string> = {
  'visual studio code': 'vscode',
  'visual studio code - insiders': 'vscode-insiders',
  cursor: 'cursor',
  windsurf: 'windsurf',
  vscodium: 'vscodium',
  zed: 'zed',
};

const jetbrains = (name: string): LineLauncher => ({ bin: `Contents/MacOS/${name}`, args: (file, line) => ['--line', String(line), file] });

interface LineLauncher {
  /** Path of the command-line launcher inside the app bundle. */
  bin: string;
  args: (file: string, line: number) => string[];
}

/** Editors without a URL scheme that take a line through the launcher of their app bundle. */
const LINE_LAUNCHERS: Record<string, LineLauncher> = {
  webstorm: jetbrains('webstorm'),
  pycharm: jetbrains('pycharm'),
  'pycharm ce': jetbrains('pycharm'),
  goland: jetbrains('goland'),
  phpstorm: jetbrains('phpstorm'),
  rubymine: jetbrains('rubymine'),
  clion: jetbrains('clion'),
  rider: jetbrains('rider'),
  rustrover: jetbrains('rustrover'),
  'sublime text': { bin: 'Contents/SharedSupport/bin/subl', args: (file, line) => [`${file}:${line}`] },
};

export type LauncherFinder = (editor: string, bin: string) => string | null;

const findLauncher: LauncherFinder = (editor, bin) => {
  for (const dir of ['/Applications', join(homedir(), 'Applications')]) {
    const path = join(dir, `${editor.trim()}.app`, bin);
    if (existsSync(path)) return path;
  }
  return null;
};

export function editorUrl(editor: string, file: string, line: number | null): string | null {
  if (isIdea(editor)) return `idea://open?file=${encodeURIComponent(file)}${line ? `&line=${line}` : ''}`;
  const scheme = URL_SCHEMES[editor.trim().toLowerCase()];
  if (!scheme) return null;
  return `${scheme}://file${file.split('/').map(encodeURIComponent).join('/')}${line ? `:${line}` : ''}`;
}

export function openWith(args: string[]): Promise<void> {
  return new Promise((resolveRun, reject) => {
    execFile('/usr/bin/open', args, { timeout: 10_000 }, (err, _stdout, stderr) => {
      if (err) reject(new Error(`${stderr}`.trim() || err.message));
      else resolveRun();
    });
  });
}

export const OPEN_BIN = '/usr/bin/open';

/**
 * Command that opens the file in the editor, at the line when the editor can jump to it:
 * IntelliJ IDEA by its idea:// URL, VS Code, Cursor, Windsurf, VSCodium and Zed by their URL scheme,
 * the other JetBrains IDEs and Sublime Text by the launcher in their app bundle.
 * Any other editor, or a launcher that is not there, gets the file without the line. No editor: the default app.
 */
export function openCommand(editor: string | null, file: string, line: number | null, find: LauncherFinder = findLauncher): { bin: string; args: string[] } {
  if (!editor) return { bin: OPEN_BIN, args: [file] };
  const url = editorUrl(editor, file, line);
  if (url) return { bin: OPEN_BIN, args: isIdea(editor) ? ['-a', editor, url] : [url] };
  const launcher = line ? LINE_LAUNCHERS[editor.trim().toLowerCase()] : undefined;
  const bin = launcher ? find(editor, launcher.bin) : null;
  if (launcher && bin && line) return { bin, args: launcher.args(file, line) };
  return { bin: OPEN_BIN, args: ['-a', editor, file] };
}

/** Starts a launcher of an app bundle and lets it live on: when the editor is not running, the launcher becomes the editor. */
function launch(bin: string, args: string[]): Promise<void> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(bin, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolveRun();
    });
  });
}

export const appFileOpener: FileOpener = async (editor, file, line) => {
  const { bin, args } = openCommand(editor, file, line);
  if (bin === OPEN_BIN) return openWith(args);
  try {
    await launch(bin, args);
  } catch {
    await openWith(openCommand(editor, file, null).args);
  }
};

export interface OpenTarget {
  path: string;
  line: number | null;
}

async function within(file: string, roots: string[]): Promise<boolean> {
  for (const root of roots) {
    const real = await realpath(root).catch(() => null);
    if (real && (file === real || file.startsWith(real.endsWith(sep) ? real : real + sep))) return true;
  }
  return false;
}

export async function resolveOpenTarget(raw: unknown, rawLine: unknown, base: (string | null | undefined)[], home: string): Promise<OpenTarget> {
  const input = typeof raw === 'string' ? raw.trim() : '';
  if (!input) throw badRequest('path is required');
  const line = typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null;
  const dirs = base.filter((d): d is string => !!d);
  const expanded = expandHome(input, home);
  const candidates = isAbsolute(expanded) ? [expanded] : dirs.map((d) => join(d, expanded));
  if (!candidates.length) throw badRequest('path must be absolute');
  for (const candidate of candidates) {
    const file = await realpath(candidate).catch(() => null);
    if (!file) continue;
    if (!(await stat(file)).isFile()) continue;
    if (!(await within(file, [...dirs, home]))) throw badRequest('path is outside the session directory and home');
    return { path: file, line };
  }
  throw notFound('file not found');
}
