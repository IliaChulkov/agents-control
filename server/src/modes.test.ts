import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from './db.js';
import { secureDataDir } from './modes.js';
import { Uploads } from './uploads.js';

const mode = (path: string) => statSync(path).mode & 0o777;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('file modes of the data dir', () => {
  it('creates the database readable by the owner only and fixes an old wide one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-modes-'));
    const path = join(dir, 'agents.db');
    const db = openDb(path);
    db.exec('CREATE TABLE IF NOT EXISTS probe (x)');
    db.prepare('INSERT INTO probe VALUES (1)').run();
    expect(mode(path)).toBe(0o600);
    for (const suffix of ['-wal', '-shm']) if (existsSync(path + suffix)) expect([suffix, mode(path + suffix)]).toEqual([suffix, 0o600]);
    db.close();

    chmodSync(path, 0o644);
    openDb(path).close();
    expect(mode(path)).toBe(0o600);
  });

  it('closes the data dir and what the server keeps in it, and leaves links alone', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'agc-modes-')), 'data');
    const repo = mkdtempSync(join(tmpdir(), 'agc-modes-repo-'));
    mkdirSync(join(home, 'shots', 'card1'), { recursive: true, mode: 0o755 });
    mkdirSync(join(home, 'bin'), { mode: 0o755 });
    mkdirSync(join(home, 'remote'), { mode: 0o755 });
    chmodSync(home, 0o755);
    const wide = ['agents.db', 'agents.db-wal', 'config.json', 'config.json.bak', 'awake.json', 'shots/card1/a.png', 'remote/password'];
    for (const name of wide) writeFileSync(join(home, name), 'x', { mode: 0o644 });
    writeFileSync(join(repo, 'agc'), '#!/bin/sh', { mode: 0o755 });
    symlinkSync(join(repo, 'agc'), join(home, 'bin', 'agc'));
    symlinkSync(join(repo, 'agc'), join(home, 'config.json.link'));

    secureDataDir(home);

    expect(mode(home)).toBe(0o700);
    for (const name of wide) expect([name, mode(join(home, name))]).toEqual([name, 0o600]);
    expect(mode(join(home, 'shots'))).toBe(0o700);
    expect(mode(join(home, 'shots', 'card1'))).toBe(0o700);
    expect(mode(join(home, 'remote'))).toBe(0o700);
    expect(mode(join(repo, 'agc'))).toBe(0o755);
    expect(() => secureDataDir(join(home, 'agents.db', 'not-a-dir'))).not.toThrow();
  });

  it('makes the uploads folder and its files private', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'agc-modes-')), 'uploads');
    const uploads = new Uploads(dir);
    const saved = await uploads.save(PNG);
    expect(mode(dir)).toBe(0o700);
    expect(mode(join(dir, saved.id))).toBe(0o600);
  });
});
