import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { execGit } from './git.js';

it('targets backlog items across projects without changing the source session or guessing an ambiguous folder', { timeout: 30_000 }, async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agc-backlog-cli-')));
  const source = join(home, 'recap');
  const repo = join(home, 'local-web');
  mkdirSync(source);
  mkdirSync(join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@example.org:org/web-app.git']);
  const link = join(home, 'web-link');
  symlinkSync(repo, link, 'dir');
  const t = setup({ home, git: execGit() });
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: t.app.fetch });
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [join(__dirname, '../../bin/agc'), 'backlog', ...args], {
    cwd: source,
    env: { ...process.env, HOME: home, AGC_PORT: String(port), AGC_LANG: 'en', CLAUDE_CODE_SESSION_ID: 'recap' },
  });
  const add = (...args: string[]) => run('add', '--title', 'Fix', ...args);
  try {
    expect.soft((await run('projects')).stdout).toContain('--cwd');
    await t.json('POST', '/api/home/columns', { name: 'Web board', cwd: '~/web-link' });
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'recap', cwd: source });
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'web', cwd: repo });
    const { stdout } = await run('projects');
    expect(stdout).toContain(link);
    expect(stdout.match(/web-app/g)).toHaveLength(1);
    expect(stdout).not.toContain('example.org');
    for (const name of ['Web board', 'local-web', 'web-app']) {
      await add('--project', name);
      expect(t.services.backlog.list()[0]).toMatchObject({ cwd: '~/web-link', projectPath: repo, sourceId: 'recap' });
    }
    await add('--cwd', '~/local-web/src');
    expect(t.services.backlog.list()[0]).toMatchObject({ cwd: '~/local-web/src', projectPath: repo, sourceId: 'recap' });
    await add();
    expect(t.services.backlog.list()[0]).toMatchObject({ cwd: '~/recap', projectPath: source, sourceId: 'recap' });
    const other = join(home, 'web-app');
    mkdirSync(other);
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'other', cwd: other });
    await expect(add('--project', 'web-app')).rejects.toThrow('Multiple folders');
    await expect(add('--project', 'missing')).rejects.toThrow('not found');
    await expect(add('--project', 'local-web', '--cwd', source)).rejects.toThrow('either --cwd or --project');
    await expect(add('--cwd', '')).rejects.toThrow('needs a value');
    await expect(add('--dir', repo)).rejects.toThrow('unknown flag');
    expect(t.services.backlog.list()).toHaveLength(5);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
