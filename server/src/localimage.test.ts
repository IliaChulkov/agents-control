import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('local images', () => {
  it('serves only existing image files by absolute or ~ path', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-img-'));
    mkdirSync(join(home, 'shots'));
    writeFileSync(join(home, 'shots', 'a.png'), PNG);
    writeFileSync(join(home, 'shots', 'b.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    writeFileSync(join(home, 'secret.txt'), 'nope');
    const t = setup({ home });
    const get = (path: string, headers?: Record<string, string>) => t.req('GET', `/api/local-image?path=${encodeURIComponent(path)}`, undefined, headers);

    let res = await get(join(home, 'shots', 'a.png'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    res = await get('~/shots/b.svg');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');

    expect((await get(join(home, 'secret.txt'))).status).toBe(400);
    expect((await get('shots/a.png')).status).toBe(400);
    expect((await get(join(home, 'shots', 'missing.png'))).status).toBe(404);
    expect((await get(join(home, 'shots'))).status).toBe(400);
    expect((await t.req('GET', '/api/local-image')).status).toBe(400);
    expect((await get(join(home, 'shots', 'a.png'), { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });

  it('follows a link to the real file and decides the type by its bytes, not by the name', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agc-img-'));
    mkdirSync(join(home, '.ssh'));
    writeFileSync(join(home, '.ssh', 'id_rsa'), '-----BEGIN OPENSSH PRIVATE KEY-----');
    writeFileSync(join(home, 'real.png'), PNG);
    writeFileSync(join(home, 'page.svg'), '<html><script>alert(1)</script></html>');
    writeFileSync(join(home, 'ok.svg'), '<?xml version="1.0"?>\n<!-- made by a tool -->\n<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(join(home, 'text.png'), 'not a picture');
    symlinkSync(join(home, '.ssh', 'id_rsa'), join(home, 'key.png'));
    symlinkSync(join(home, '.ssh', 'id_rsa'), join(home, 'key.svg'));
    symlinkSync(join(home, 'real.png'), join(home, 'alias.jpg'));
    symlinkSync(join(home, 'nowhere.png'), join(home, 'dangling.png'));
    const t = setup({ home });
    const get = (name: string) => t.req('GET', `/api/local-image?path=${encodeURIComponent(join(home, name))}`);

    expect((await get('key.png')).status).toBe(400);
    expect((await get('key.svg')).status).toBe(400);
    expect((await get('text.png')).status).toBe(400);
    expect((await get('page.svg')).status).toBe(400);
    expect((await get('dangling.png')).status).toBe(404);
    expect((await get('ok.svg')).headers.get('content-type')).toBe('image/svg+xml');
    const alias = await get('alias.jpg');
    expect(alias.status).toBe(200);
    expect(alias.headers.get('content-type')).toBe('image/png');
  });
});
