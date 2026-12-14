import { describe, expect, it } from 'vitest';
import { setup } from '../test/helpers.js';
import { createApp } from './app.js';
import { brandIndex, iconPng } from './pwa.js';

function app(remote?: { url: string | null; name: string | null; color: string | null }) {
  const t = setup();
  return createApp(t.services, { version: 'test', dataDir: '/tmp/agc-test', webDist: '/nonexistent', remote });
}

describe('pwa', () => {
  it('serves a manifest named after the machine', async () => {
    const res = await app({ url: 'https://a.example.com', name: 'mini', color: '#2a6f4e' }).request('/manifest.webmanifest');
    expect(res.headers.get('content-type')).toContain('application/manifest+json');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ id: '/', name: 'agents mini', short_name: 'mini', start_url: '/inbox', display: 'standalone', theme_color: '#2a6f4e' });
    const plain = (await (await app().request('/manifest.webmanifest')).json()) as Record<string, unknown>;
    expect(plain).toMatchObject({ name: 'agents', short_name: 'agents', theme_color: '#1f2531' });
  });

  it('serves png and svg icons in the machine color', async () => {
    const a = app({ url: null, name: null, color: '#2a6f4e' });
    for (const [path, size] of [['/icon-192.png', 192], ['/icon-512.png', 512], ['/icon-maskable-512.png', 512], ['/apple-touch-icon.png', 180]] as const) {
      const res = await a.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      const buf = Buffer.from(await res.arrayBuffer());
      expect(buf.subarray(1, 4).toString()).toBe('PNG');
      expect(buf.readUInt32BE(16)).toBe(size);
    }
    expect(await (await a.request('/icon.svg')).text()).toContain('fill="#2a6f4e"');
  });

  it('accepts api requests through the remote domain only', async () => {
    const a = app({ url: 'https://agents.example.com:8443', name: 'mbp', color: null });
    expect((await a.request('/api/health', { headers: { host: 'agents.example.com:8443' } })).status).toBe(200);
    expect((await a.request('/api/health', { headers: { host: 'evil.example.com' } })).status).toBe(403);
    const post = (origin: string) => a.request('/api/hooks/Stop', { method: 'POST', headers: { host: 'agents.example.com:8443', origin, 'content-type': 'application/json' }, body: '{}' });
    expect((await post('https://agents.example.com:8443')).status).toBe(204);
    expect((await post('https://evil.example.com')).status).toBe(403);
    expect((await app().request('/api/health', { headers: { host: 'agents.example.com:8443' } })).status).toBe(403);
  });

  it('brands index.html with the machine name and color', () => {
    const html = '<head><meta name="theme-color" content="#1f2531" /><title>agents</title>\n  </head>';
    const out = brandIndex(html, { url: null, name: 'm<b>', color: '#2a6f4e' });
    expect(out).toContain('<title>agents m&#60;b&#62;</title>');
    expect(out).toContain('<meta name="theme-color" content="#2a6f4e" />');
    expect(out).toContain('<meta name="agc-app-name" content="agents m&#60;b&#62;" />');
    expect(brandIndex(html, { url: null, name: null, color: null })).toContain('<title>agents</title>');
  });

  it('draws a full bleed background only on the maskable icon', () => {
    expect(iconPng(64, '#000000').equals(iconPng(64, '#000000', true))).toBe(false);
  });
});
