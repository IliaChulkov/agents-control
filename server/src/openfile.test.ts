import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import type { GitRunner } from './git.js';
import { editorUrl, openCommand } from './openfile.js';

describe('open file from chat', () => {
  it('builds editor URLs only for known editors', () => {
    expect(editorUrl('Visual Studio Code', '/a b/c.kt', 42)).toBe('vscode://file/a%20b/c.kt:42');
    expect(editorUrl('Cursor', '/a/c.kt', null)).toBe('cursor://file/a/c.kt');
    expect(editorUrl('Cursor', '/a/#notes?.md', 3)).toBe('cursor://file/a/%23notes%3F.md:3');
    expect(editorUrl('Zed', '/a b/c.kt', 4)).toBe('zed://file/a%20b/c.kt:4');
    expect(editorUrl('WebStorm', '/a/c.kt', 1)).toBeNull();
  });

  it('builds idea:// URLs for any IntelliJ IDEA', () => {
    expect(editorUrl('IntelliJ IDEA', '/a b/c.kt', 42)).toBe('idea://open?file=%2Fa%20b%2Fc.kt&line=42');
    expect(editorUrl('IntelliJ IDEA Ultimate', '/a/c&d.kt', null)).toBe('idea://open?file=%2Fa%2Fc%26d.kt');
    expect(editorUrl('intellij idea ce', '/a/c.kt', 1)).toBe('idea://open?file=%2Fa%2Fc.kt&line=1');
  });

  it('sends idea:// URLs to the configured IDEA app', () => {
    const open = (args: string[]) => ({ bin: '/usr/bin/open', args });
    expect(openCommand('IntelliJ IDEA CE', '/a/c.kt', 3)).toEqual(open(['-a', 'IntelliJ IDEA CE', 'idea://open?file=%2Fa%2Fc.kt&line=3']));
    expect(openCommand('Cursor', '/a/c.kt', 3)).toEqual(open(['cursor://file/a/c.kt:3']));
  });

  it('jumps to the line through the launcher of the app bundle, else opens the file without the line', () => {
    const open = (args: string[]) => ({ bin: '/usr/bin/open', args });
    const found = (editor: string, bin: string) => `/Applications/${editor}.app/${bin}`;
    const none = () => null;
    expect(openCommand('WebStorm', '/a/c.kt', 3, found)).toEqual({ bin: '/Applications/WebStorm.app/Contents/MacOS/webstorm', args: ['--line', '3', '/a/c.kt'] });
    expect(openCommand('PyCharm CE', '/a/c.py', 9, found)).toEqual({ bin: '/Applications/PyCharm CE.app/Contents/MacOS/pycharm', args: ['--line', '9', '/a/c.py'] });
    expect(openCommand('Sublime Text', '/a/c.kt', 3, found)).toEqual({ bin: '/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl', args: ['/a/c.kt:3'] });
    expect(openCommand('WebStorm', '/a/c.kt', 3, none)).toEqual(open(['-a', 'WebStorm', '/a/c.kt']));
    expect(openCommand('WebStorm', '/a/c.kt', null, found)).toEqual(open(['-a', 'WebStorm', '/a/c.kt']));
    expect(openCommand('Fleet', '/a/c.kt', 3, found)).toEqual(open(['-a', 'Fleet', '/a/c.kt']));
    expect(openCommand('Some Editor', '/a/c.kt', 3, found)).toEqual(open(['-a', 'Some Editor', '/a/c.kt']));
  });

  it('opens the file with the default app when there is no editor', () => {
    expect(openCommand(null, '/a/c.kt', 3)).toEqual({ bin: '/usr/bin/open', args: ['/a/c.kt'] });
  });

  it('opens files inside the session directory or home, rejects the rest', async () => {
    const raw = mkdtempSync(join(tmpdir(), 'agc-open-'));
    const home = join(raw, 'home');
    const proj = join(raw, 'proj');
    const outside = join(raw, 'outside');
    for (const d of [home, proj, outside]) mkdirSync(d);
    writeFileSync(join(proj, 'a.kt'), 'x');
    writeFileSync(join(home, 'notes.md'), 'x');
    writeFileSync(join(outside, 'secret.txt'), 'x');
    symlinkSync(join(outside, 'secret.txt'), join(proj, 'link.txt'));

    const calls: unknown[][] = [];
    const t = setup({ home, editor: 'Cursor', fileOpener: async (...args) => void calls.push(args) });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: proj, transcript_path: '/nonexistent/s1.jsonl', hook_event_name: 'SessionStart', source: 'startup' });
    const open = (body: unknown, headers?: Record<string, string>) => t.json('POST', '/api/sessions/s1/open-file', body, headers);
    const real = realpathSync;

    let res = await open({ path: 'a.kt', line: 7 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ opened: true, line: 7 });
    expect(calls.at(-1)).toEqual(['Cursor', real(join(proj, 'a.kt')), 7]);

    res = await open({ path: join(home, 'notes.md') });
    expect(res.body).toMatchObject({ opened: true, line: null });
    res = await open({ path: '~/notes.md', line: 'x' });
    expect(res.body).toMatchObject({ opened: true, line: null });

    expect((await open({ path: join(outside, 'secret.txt') })).status).toBe(400);
    expect((await open({ path: 'link.txt' })).status).toBe(400);
    expect((await open({ path: 'missing.kt' })).status).toBe(404);
    expect((await open({ path: proj })).status).toBe(404);
    expect((await open({})).status).toBe(400);
    expect((await open({ path: 'a.kt' }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await t.json('POST', '/api/sessions/nope/open-file', { path: 'a.kt' })).status).toBe(404);
  });

  it('opens diff paths from the git root of the session worktree, never the main checkout', async () => {
    const raw = mkdtempSync(join(tmpdir(), 'agc-open-wt-'));
    const home = join(raw, 'home');
    const main = join(raw, 'main');
    const tree = join(raw, 'wt');
    for (const d of [home, main, tree, join(tree, 'sub'), join(main, 'sub')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(tree, 'a.kt'), 'x');
    writeFileSync(join(main, 'a.kt'), 'y');
    writeFileSync(join(main, 'only-main.kt'), 'y');

    const calls: unknown[][] = [];
    const git: GitRunner = async (args, cwd) => (args[0] === 'rev-parse' && args[1] === '--show-toplevel' ? { code: 0, stdout: `${cwd.replace(/\/sub$/, '')}\n` } : { code: 128, stdout: '' });
    const t = setup({ home, editor: 'Cursor', git, fileOpener: async (...args) => void calls.push(args) });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 's2', cwd: join(tree, 'sub'), transcript_path: '/nonexistent/s2.jsonl', hook_event_name: 'SessionStart', source: 'startup' });
    const open = (body: unknown) => t.json('POST', '/api/sessions/s2/open-file', body);

    const res = await open({ path: 'a.kt', line: 3, root: 'worktree' });
    expect(res.body).toMatchObject({ opened: true, line: 3 });
    expect(calls.at(-1)).toEqual(['Cursor', realpathSync(join(tree, 'a.kt')), 3]);
    expect((await open({ path: 'only-main.kt', root: 'worktree' })).status).toBe(404);
  });
});
