import { crc32, deflateSync } from 'node:zlib';

export interface RemoteConfig {
  url: string | null;
  name: string | null;
  color: string | null;
}

export const DEFAULT_ICON_COLOR = '#1f2531';
const BAR_COLOR = '#9aa6c4';
const BARS = [
  { x: 6, h: 16 },
  { x: 13.5, h: 11 },
  { x: 21, h: 7 },
];

export function appName(remote: RemoteConfig): string {
  return remote.name ? `agents ${remote.name}` : 'agents';
}

export function iconColor(remote: RemoteConfig): string {
  return remote.color ?? DEFAULT_ICON_COLOR;
}

export function manifest(remote: RemoteConfig) {
  const color = iconColor(remote);
  return {
    id: '/',
    name: appName(remote),
    short_name: remote.name ?? 'agents',
    start_url: '/inbox',
    scope: '/',
    display: 'standalone',
    background_color: color,
    theme_color: color,
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export function brandIndex(html: string, remote: RemoteConfig): string {
  const name = escapeHtml(appName(remote));
  return html
    .replace('<title>agents</title>', `<title>${name}</title>`)
    .replace(/(<meta name="theme-color" content=")[^"]*(")/, `$1${iconColor(remote)}$2`)
    .replace('</head>', `  <meta name="agc-app-name" content="${name}" />\n  </head>`);
}

export function iconSvg(color: string): string {
  const bars = BARS.map((b) => `<rect x="${b.x}" y="9" width="5" height="${b.h}" rx="1.5" fill="${BAR_COLOR}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/>${bars}</svg>`;
}

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function inRoundRect(px: number, py: number, x: number, y: number, w: number, h: number, r: number): boolean {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function iconPng(size: number, color: string, maskable = false): Buffer {
  const bg = rgb(color);
  const fg = rgb(BAR_COLOR);
  const scale = maskable ? 0.7 : 1;
  const offset = (32 - 32 * scale) / 2;
  const samples = 4;
  const row = size * 4 + 1;
  const raw = Buffer.alloc(row * size);
  for (let y = 0; y < size; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < size; x++) {
      let bgHits = 0;
      let fgHits = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = ((x + (sx + 0.5) / samples) / size) * 32;
          const py = ((y + (sy + 0.5) / samples) / size) * 32;
          if (!maskable && !inRoundRect(px, py, 0, 0, 32, 32, 8)) continue;
          bgHits++;
          const lx = (px - offset) / scale;
          const ly = (py - offset) / scale;
          if (BARS.some((b) => inRoundRect(lx, ly, b.x, 9, 5, b.h, 1.5))) fgHits++;
        }
      }
      const total = samples * samples;
      const i = y * row + 1 + x * 4;
      if (!bgHits) continue;
      const f = fgHits / bgHits;
      raw[i] = Math.round(bg[0] + (fg[0] - bg[0]) * f);
      raw[i + 1] = Math.round(bg[1] + (fg[1] - bg[1]) * f);
      raw[i + 2] = Math.round(bg[2] + (fg[2] - bg[2]) * f);
      raw[i + 3] = Math.round((255 * bgHits) / total);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const PNG_SPECS: Record<string, [number, boolean]> = {
  'icon-192.png': [192, false],
  'icon-512.png': [512, false],
  'icon-maskable-512.png': [512, true],
  'apple-touch-icon.png': [180, true],
};

export class PwaAssets {
  static readonly PNG_NAMES = Object.keys(PNG_SPECS);
  private readonly cache = new Map<string, Buffer>();

  constructor(readonly remote: RemoteConfig) {}

  png(name: string): Buffer {
    const [size, maskable] = PNG_SPECS[name] ?? [192, false];
    let data = this.cache.get(name);
    if (!data) {
      data = iconPng(size, iconColor(this.remote), maskable);
      this.cache.set(name, data);
    }
    return data;
  }
}
