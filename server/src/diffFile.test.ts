import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { FILE_MAX_BYTES, fileMime } from './diffFile.js';
import { execGit } from './git.js';

const PNG_OLD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255, 254]);
const PNG_NEW = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 255, 0]);

let root: string;
let outside: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'pipe' });
const t = setup({ git: execGit() });
const get = (path: string) => t.req('GET', `/api/cards/f1/file?${path}`);

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'agc-file-')));
  outside = realpathSync(mkdtempSync(join(tmpdir(), 'agc-out-')));
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  git('init', '-q', '-b', 'main');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs/old.md'), '# old\n');
  writeFileSync(join(root, 'docs/readme.md'), '# v1\n');
  writeFileSync(join(root, 'pic.png'), PNG_OLD);
  writeFileSync(join(root, 'big.bin'), Buffer.alloc(FILE_MAX_BYTES + 1));
  writeFileSync(join(root, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  git('checkout', '-q', '-b', 'feat');
  writeFileSync(join(root, 'docs/readme.md'), '# v2\n');
  git('commit', '-q', '-am', 'two');
  writeFileSync(join(root, 'docs/readme.md'), '# v3\n');
  git('mv', 'docs/old.md', 'docs/renamed.md');
  writeFileSync(join(root, 'pic.png'), PNG_NEW);
  writeFileSync(join(root, 'untracked.md'), '# fresh\n');
  writeFileSync(join(root, 'huge.md'), Buffer.alloc(FILE_MAX_BYTES + 1, 'a'));
  symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));
  symlinkSync(outside, join(root, 'linkdir'));
  symlinkSync('docs/readme.md', join(root, 'inner.md'));
  await t.req('POST', '/api/hooks/SessionStart', { session_id: 'f1', cwd: join(root, 'docs'), hook_event_name: 'SessionStart' });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('GET /api/cards/:id/file', () => {
  it('serves the working copy as new and HEAD as old for scope=work', async () => {
    const now = await get('path=docs/readme.md&rev=new&scope=work');
    expect(now.status).toBe(200);
    expect(await now.text()).toBe('# v3\n');
    expect(now.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(now.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await (await get('path=docs/readme.md&rev=old&scope=work')).text()).toBe('# v2\n');
    expect(await (await get('path=untracked.md')).text()).toBe('# fresh\n');
  });

  it('uses the merge-base with the base of the branch for scope=branch', async () => {
    expect(await (await get('path=docs/readme.md&rev=old&scope=branch')).text()).toBe('# v1\n');
    expect(await (await get('path=docs/readme.md&rev=new&scope=branch')).text()).toBe('# v3\n');
  });

  it('serves binary files byte for byte with an image type', async () => {
    const old = await get('path=pic.png&rev=old&scope=work');
    expect(old.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await old.arrayBuffer()).equals(PNG_OLD)).toBe(true);
    expect(Buffer.from(await (await get('path=pic.png&rev=new')).arrayBuffer()).equals(PNG_NEW)).toBe(true);
  });

  it('reads the old side of a rename from oldPath', async () => {
    expect(await (await get('path=docs/renamed.md&rev=old&oldPath=docs/old.md&scope=work')).text()).toBe('# old\n');
    expect(await (await get('path=docs/renamed.md&rev=new&oldPath=docs/old.md&scope=work')).text()).toBe('# old\n');
    expect((await get('path=docs/renamed.md&rev=old&scope=work')).status).toBe(404);
  });

  it('sandboxes svg and never lets it run as a page', async () => {
    const res = await get('path=logo.svg&rev=new');
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(fileMime('a.html')).toBe('application/octet-stream');
  });

  it('answers 404 for a missing file, a folder and a file that is not in the old version', async () => {
    expect((await get('path=nope.md&rev=new')).status).toBe(404);
    expect((await get('path=docs&rev=new')).status).toBe(404);
    expect((await get('path=docs&rev=old')).status).toBe(404);
    expect((await get('path=untracked.md&rev=old&scope=work')).status).toBe(404);
  });

  it('rejects parent segments, absolute paths and bad parameters', async () => {
    for (const path of ['../secret.txt', 'docs/../../x', '..', './pic.png', 'docs//readme.md', `${outside}/secret.txt`, '/etc/passwd', 'a%00b', 'docs%5C..%5Cx', 'C:/x']) {
      const rev = await get(`path=${encodeURIComponent(decodeURIComponent(path))}&rev=new`);
      expect(rev.status, path).toBe(400);
      expect((await get(`path=${path}&rev=old`)).status, path).toBe(400);
    }
    expect((await get('rev=new')).status).toBe(400);
    expect((await get('path=pic.png&rev=sideways')).status).toBe(400);
    expect((await get('path=pic.png&oldPath=../x&rev=old')).status).toBe(400);
    expect((await get('path=pic.png&scope=nope')).status).toBe(400);
  });

  it('refuses a symlink that leaves the repository, but follows one that stays inside', async () => {
    const file = await get('path=link.txt&rev=new');
    expect(file.status).toBe(400);
    expect(await file.text()).not.toContain('secret');
    expect((await get('path=linkdir/secret.txt&rev=new')).status).toBe(400);
    expect(await (await get('path=inner.md&rev=new')).text()).toBe('# v3\n');
  });

  it('refuses a file over the limit', async () => {
    expect((await get('path=huge.md&rev=new')).status).toBe(413);
    expect((await get('path=big.bin&rev=old&scope=branch')).status).toBe(413);
    expect((await get('path=big.bin&rev=new')).status).toBe(413);
  });

  it('answers 404 for an unknown card and rejects cross-site requests', async () => {
    expect((await t.req('GET', '/api/cards/nope/file?path=a.md')).status).toBe(404);
    expect((await t.req('GET', '/api/cards/f1/file?path=pic.png', undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });
});
