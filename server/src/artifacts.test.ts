import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardArtifact, CardDetail } from '../../shared/types.js';
import { isArtifactPath } from './artifacts.js';
import { Home } from './home.js';
import { setup } from '../test/helpers.js';

async function started(dir: string, opened: string[][] = []) {
  const t = setup({ home: dir, artifactOpener: async (args) => void opened.push(args) });
  await t.json('POST', '/api/hooks/SessionStart', { session_id: 's1', cwd: dir, hook_event_name: 'SessionStart' });
  const tool = (tool_name: string, tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}, session_id = 's1') =>
    t.json('POST', '/api/hooks/PostToolUse', { session_id, cwd: dir, hook_event_name: 'PostToolUse', tool_name, tool_input, ...extra });
  const list = async () => (await t.json<CardDetail>('GET', '/api/cards/s1')).body.artifacts;
  return { t, tool, list };
}

describe('card artifacts', () => {
  it('pauses hooks and explicit additions across sessions without changing existing artifacts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const { t, tool, list } = await started(dir);
    const toggle = (enabled: unknown) => t.json('PUT', '/api/home/artifacts', { enabled });
    const add = () => t.json('POST', '/api/artifacts', { path: 'https://example.com/doc', claudeSessionId: 's1' });
    await tool('Write', { file_path: 'plan.md' });
    const before = await list();
    expect(before).toHaveLength(1);
    const changes: boolean[] = [];
    const unsubscribe = t.services.bus.on((event) => {
      if (event.type === 'home.updated') changes.push(event.home.artifactsEnabled);
    });
    expect((await toggle(false)).body.artifactsEnabled).toBe(false);
    expect((await toggle('false')).status).toBe(400);
    expect(new Home(t.db, t.services.bus).state().artifactsEnabled).toBe(false);
    await tool('Write', { file_path: 'report.pdf' });
    await tool('Edit', { file_path: 'plan.md' });
    await tool('Artifact', { action: 'publish', url: 'https://claude.ai/code/artifact/abc-123' });
    expect((await add()).status).toBe(409);
    expect(await list()).toEqual(before);
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 's2', cwd: dir, hook_event_name: 'SessionStart' });
    await tool('Write', { file_path: 'notes.md' }, {}, 's2');
    expect((await t.json<CardDetail>('GET', '/api/cards/s2')).body.artifacts).toEqual([]);
    expect((await toggle(true)).body.artifactsEnabled).toBe(true);
    await tool('Write', { file_path: 'new.md' });
    expect((await add()).status).toBe(200);
    expect((await list()).map((a) => a.name).sort()).toEqual(['https://example.com/doc', 'new.md', 'plan.md']);
    unsubscribe();
    expect(changes).toEqual([false, true]);
  });

  it('stops an addition if collection is disabled during session lookup', async () => {
    const { t, list } = await started(mkdtempSync(join(tmpdir(), 'agc-art-')));
    const pending = t.services.artifacts.add({ path: 'https://example.com/doc', claudeSessionId: 's1' });
    t.services.home.setArtifactsEnabled(false);
    await expect(pending).rejects.toMatchObject({ status: 409 });
    expect(await list()).toEqual([]);
  });

  it('takes documents written with Write, not code, and moves an edited one up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const { tool, list } = await started(dir);
    writeFileSync(join(dir, 'plan.md'), '# План');
    writeFileSync(join(dir, 'deck.pptx'), 'pk');
    await tool('Write', { file_path: join(dir, 'plan.md'), content: '# План' });
    await tool('Write', { file_path: 'deck.pptx', content: 'pk' });
    await tool('Write', { file_path: join(dir, 'app.ts'), content: 'x' });
    await tool('Edit', { file_path: join(dir, 'README.md'), old_string: 'a', new_string: 'b' });
    let items = await list();
    expect(items.map((a) => [a.name, a.kind])).toEqual([
      ['deck.pptx', 'desktop'],
      ['plan.md', 'markdown'],
    ]);
    expect(items[1].path).toBe(join(dir, 'plan.md'));

    await new Promise((r) => setTimeout(r, 5));
    await tool('Edit', { file_path: join(dir, 'plan.md'), old_string: 'a', new_string: 'b' });
    items = await list();
    expect(items[0].name).toBe('plan.md');

    rmSync(join(dir, 'deck.pptx'));
    expect((await list()).find((a) => a.name === 'deck.pptx')?.missing).toBe(true);
  });

  it('puts what a child agent writes on the parent card', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const { t, tool, list } = await started(dir);
    await t.json('POST', '/api/hooks/SessionStart', { session_id: 'c1', cwd: dir, hook_event_name: 'SessionStart' }, { 'X-Agc-Parent': 's1', 'X-Agc-Role': 'reviewer' });
    await tool('Write', { file_path: join(dir, 'review.md') }, {}, 'c1');
    expect((await list()).map((a) => a.name)).toEqual(['review.md']);
  });

  it('drops a prompt file passed to agc launch, keeps the published link of a page', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const { tool, list } = await started(dir);
    await tool('Write', { file_path: join(dir, 'task.md') });
    await tool('Write', { file_path: join(dir, 'report.html') });
    await tool('Bash', { command: `~/.agents-control/bin/agc launch --cwd ${dir} --prompt-file "${join(dir, 'task.md')}"` });
    await tool('Artifact', { file_path: join(dir, 'report.html') }, { tool_response: [{ type: 'text', text: 'Published https://claude.ai/code/artifact/abc-123 (private)' }] });
    await tool('Artifact', { action: 'read', url: 'https://claude.ai/code/artifact/zzz' }, { tool_response: 'https://claude.ai/code/artifact/zzz' });
    const items = await list();
    expect(items.map((a) => [a.name, a.url])).toEqual([['report.html', 'https://claude.ai/code/artifact/abc-123']]);
  });

  it('adds a file or a link with agc, serves the page and its assets, opens and removes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const opened: string[][] = [];
    const { t, list } = await started(dir, opened);
    mkdirSync(join(dir, 'site', 'css'), { recursive: true });
    writeFileSync(join(dir, 'site', 'index.html'), '<link href="css/a.css">');
    writeFileSync(join(dir, 'site', 'css', 'a.css'), 'body{}');
    writeFileSync(join(dir, 'secret.txt'), 'no');
    const page = await t.json<CardArtifact>('POST', '/api/artifacts', { path: join(dir, 'site', 'index.html'), title: 'Сайт', claudeSessionId: 's1' });
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ name: 'Сайт', kind: 'browser', file: `/api/artifacts/${page.body.id}/f/index.html` });
    const link = await t.json<CardArtifact>('POST', '/api/artifacts', { path: 'https://example.com/doc', claudeSessionId: 's1' });
    expect(link.body).toMatchObject({ kind: 'link', url: 'https://example.com/doc', file: null });
    expect((await t.json('POST', '/api/artifacts', { path: join(dir, 'nope.md'), claudeSessionId: 's1' })).status).toBe(404);
    expect((await t.json('POST', '/api/artifacts', { path: 'rel.md', claudeSessionId: 's1' })).status).toBe(400);

    const res = await t.req('GET', page.body.file as string);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(await res.text()).toContain('css/a.css');
    expect(await (await t.req('GET', `/api/artifacts/${page.body.id}/f/css/a.css`)).text()).toBe('body{}');
    expect((await t.req('GET', `/api/artifacts/${page.body.id}/f/..%2Fsecret.txt`)).status).toBe(404);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");

    expect((await t.json('POST', `/api/artifacts/${page.body.id}/open`, { reveal: true })).status).toBe(200);
    expect(opened).toEqual([['-R', join(dir, 'site', 'index.html')]]);
    expect((await t.json('POST', `/api/artifacts/${link.body.id}/open`, {})).status).toBe(400);

    expect((await t.req('DELETE', `/api/artifacts/${link.body.id}`)).status).toBe(204);
    expect((await list()).map((a) => a.name)).toEqual(['Сайт']);
    expect((await t.req('DELETE', '/api/cards/s1')).status).toBe(200);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM artifacts').get()).toEqual({ n: 0 });
  });

  it('serves next to a page only its assets: no hidden files, no other types, nothing outside the folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const { t } = await started(dir);
    const site = join(dir, 'site');
    mkdirSync(join(site, '.ssh'), { recursive: true });
    mkdirSync(join(site, 'img'));
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(site, 'index.html'), '<img src="img/a.png">');
    writeFileSync(join(site, 'two.html'), '<p>two</p>');
    writeFileSync(join(site, 'img', 'a.png'), 'png');
    writeFileSync(join(site, '.ssh', 'id_rsa'), 'KEY');
    writeFileSync(join(site, '.ssh', 'key.json'), '{}');
    writeFileSync(join(site, '.env.json'), '{}');
    writeFileSync(join(site, 'notes.txt'), 'notes');
    writeFileSync(join(site, 'db.sqlite'), 'db');
    writeFileSync(join(dir, 'outside', 'a.css'), 'x');
    writeFileSync(join(dir, 'outside', 'secret'), 'KEY');
    symlinkSync(join(dir, 'outside', 'a.css'), join(site, 'out.css'));
    symlinkSync(join(dir, 'outside', 'secret'), join(site, 'fake.png'));
    symlinkSync(join(site, '.ssh', 'key.json'), join(site, 'hidden.json'));
    symlinkSync(join(site, 'notes.txt'), join(site, 'notes.css'));
    const page = (await t.json<CardArtifact>('POST', '/api/artifacts', { path: join(site, 'index.html'), claudeSessionId: 's1' })).body;
    const get = (rel: string) => t.req('GET', `/api/artifacts/${page.id}/f/${rel}`);

    expect((await get('img/a.png')).status).toBe(200);
    const two = await get('two.html');
    expect(two.status).toBe(200);
    expect(two.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    for (const rel of ['.ssh/id_rsa', '.ssh/key.json', '.env.json', 'notes.txt', 'db.sqlite', 'img', 'img/', 'img//a.png', 'out.css', 'fake.png', 'hidden.json', 'notes.css', '..%2Foutside%2Fa.css', 'img/..%2F..%2Foutside%2Fa.css', `${encodeURIComponent(join(site, 'img', 'a.png'))}`]) {
      expect([rel, (await get(rel)).status]).toEqual([rel, 404]);
    }
  });

  it('serves nothing next to a markdown artifact and nothing next to a page in the home folder or above it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const { t } = await started(dir);
    mkdirSync(join(dir, 'docs'));
    mkdirSync(join(dir, '.ssh'));
    writeFileSync(join(dir, 'docs', 'notes.md'), '# notes');
    writeFileSync(join(dir, 'docs', 'pic.png'), 'png');
    writeFileSync(join(dir, 'home.html'), '<p>home</p>');
    writeFileSync(join(dir, 'pic.png'), 'png');
    writeFileSync(join(dir, '.ssh', 'id_rsa'), 'KEY');
    const add = async (path: string) => (await t.json<CardArtifact>('POST', '/api/artifacts', { path, claudeSessionId: 's1' })).body;

    const md = await add(join(dir, 'docs', 'notes.md'));
    expect(await (await t.req('GET', md.file as string)).text()).toBe('# notes');
    expect((await t.req('GET', `/api/artifacts/${md.id}/f/pic.png`)).status).toBe(404);

    const inHome = await add(join(dir, 'home.html'));
    expect((await t.req('GET', inHome.file as string)).status).toBe(200);
    expect((await t.req('GET', `/api/artifacts/${inHome.id}/f/pic.png`)).status).toBe(404);
    expect((await t.req('GET', `/api/artifacts/${inHome.id}/f/.ssh/id_rsa`)).status).toBe(404);

    const root = mkdtempSync(join(tmpdir(), 'agc-art-'));
    mkdirSync(join(root, 'users', 'me'), { recursive: true });
    writeFileSync(join(root, 'users', 'page.html'), '<p>above</p>');
    writeFileSync(join(root, 'users', 'a.css'), 'x');
    const up = await started(join(root, 'users', 'me'));
    const above = (await up.t.json<CardArtifact>('POST', '/api/artifacts', { path: join(root, 'users', 'page.html'), claudeSessionId: 's1' })).body;
    expect((await up.t.req('GET', above.file as string)).status).toBe(200);
    expect((await up.t.req('GET', `/api/artifacts/${above.id}/f/a.css`)).status).toBe(404);
  });

  it('keeps only http links from a hook and opens only documents, the rest goes to Finder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-art-'));
    const opened: string[][] = [];
    const { t, tool, list } = await started(dir, opened);
    await tool('Artifact', { url: 'javascript:alert(1)', title: 'bad' }, { tool_response: 'published' });
    await tool('Artifact', { url: 'file:///etc/passwd' }, { tool_response: 'published' });
    expect(await list()).toEqual([]);
    await tool('Artifact', { url: 'https://example.com/page', title: 'ok' }, { tool_response: 'published' });
    expect((await list()).map((a) => a.url)).toEqual(['https://example.com/page']);

    const add = async (name: string) => {
      writeFileSync(join(dir, name), 'x');
      return (await t.json<CardArtifact>('POST', '/api/artifacts', { path: join(dir, name), claudeSessionId: 's1' })).body;
    };
    const open = async (a: CardArtifact) => {
      opened.length = 0;
      expect((await t.json('POST', `/api/artifacts/${a.id}/open`, {})).status).toBe(200);
      return opened[0];
    };
    expect(await open(await add('deck.pptx'))).toEqual([join(dir, 'deck.pptx')]);
    for (const name of ['run.command', 'tool.sh', 'page.html', 'notes.md', 'setup.pkg', 'noext']) expect(await open(await add(name))).toEqual(['-R', join(dir, name)]);
    symlinkSync(join(dir, 'run.command'), join(dir, 'report.docx'));
    const link = (await t.json<CardArtifact>('POST', '/api/artifacts', { path: join(dir, 'report.docx'), claudeSessionId: 's1' })).body;
    expect(await open(link)).toEqual(['-R', join(dir, 'report.docx')]);
  });

  it('skips memory, settings, dependencies and code', () => {
    expect(isArtifactPath('/u/.claude/projects/x/memory/a.md')).toBe(false);
    expect(isArtifactPath('/u/.claude/plans/plan.md')).toBe(true);
    expect(isArtifactPath('/r/node_modules/p/README.md')).toBe(false);
    expect(isArtifactPath('/r/src/a.tsx')).toBe(false);
    expect(isArtifactPath('/r/docs/Report.PDF')).toBe(true);
  });
});
