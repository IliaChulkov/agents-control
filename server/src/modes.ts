import { chmodSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Folders of the data dir the server writes to. Their files can hold prompts, code, screenshots and review notes. */
const PRIVATE_DIRS = ['uploads', 'shots', 'tmp', 'prereview', 'logs', 'remote', 'backup'];
/** Files right in the data dir: the database with its journal, settings, state. */
const PRIVATE_FILE = /^(agents\.db(-wal|-shm)?|config\.json(\..+)?|awake\.json|.+\.log)$/;

function chmod(path: string, mode: number): void {
  try {
    // A link is left alone: chmod would change the file it points at, and bin/agc is a link into the repo.
    if (lstatSync(path).isSymbolicLink()) return;
    chmodSync(path, mode);
  } catch {
    // Somebody else's file, or it is gone: the service still starts.
  }
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function secureTree(dir: string, depth: number): void {
  chmod(dir, 0o700);
  for (const name of names(dir)) {
    const path = join(dir, name);
    let st;
    try {
      st = lstatSync(path);
    } catch {
      continue;
    }
    if (st.isFile()) chmod(path, 0o600);
    else if (st.isDirectory() && depth > 0) secureTree(path, depth - 1);
  }
}

/**
 * Only the owner reads the data dir: 0700 on the folder, 0600 on the database, settings and everything in the folders the server writes.
 * Runs on every start, so an install made before this rule is fixed too. Errors are ignored.
 */
export function secureDataDir(home: string): void {
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
  } catch {
    return;
  }
  chmod(home, 0o700);
  for (const name of names(home)) if (PRIVATE_FILE.test(name)) chmod(join(home, name), 0o600);
  for (const dir of PRIVATE_DIRS) secureTree(join(home, dir), 3);
}
