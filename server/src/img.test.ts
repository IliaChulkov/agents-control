import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const AGC = resolve(__dirname, '..', '..', 'bin', 'agc');

function png(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  buf.writeUInt32BE(0x89504e47, 0);
  buf.writeUInt32BE(0x0d0a1a0a, 4);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function agc(...args: string[]): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, [AGC, ...args], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, AGC_LANG: 'ru' } }) };
  } catch (e) {
    const err = e as { status: number; stderr: string };
    return { code: err.status, out: err.stderr };
  }
}

describe('agc img', () => {
  it('marks a screenshot into an svg with the image embedded', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-img-'));
    const shot = join(dir, 'shot.png');
    writeFileSync(shot, png(2000, 1000));
    expect(agc('img', 'size', shot).out.trim()).toBe('2000x1000');

    const res = agc('img', 'mark', shot, '--frame', '1000x500', '--rect', '10,20,100,50:кнопка <b>', '--arrow', '300,300,120,60', '--text', '5,400:итог', '--crop', '0,0,500,250');
    expect(res.code).toBe(0);
    const out = join(dir, 'shot-marked.svg');
    expect(res.out.trim().split('\n')).toEqual([out, `![](${out})`]);
    const svg = readFileSync(out, 'utf8');
    expect(svg).toContain('width="1000" height="500" viewBox="0 0 1000 500"');
    expect(svg).toContain('<image href="data:image/png;base64,');
    expect(svg).toContain('<rect x="20" y="40" width="200" height="100"');
    expect(svg).toContain('кнопка &lt;b&gt;');
    expect(svg).toContain('<polygon points="240,120 ');
    expect(svg).toContain('итог');

    expect(agc('img', 'mark', shot, '-o', join(dir, 'x.png'), '--rect', '1,1,5,5').out).toContain('.svg');
    expect(agc('img', 'mark', shot).code).toBe(1);
    expect(agc('img', 'mark', shot, '--rect', '1,2,3').out).toContain('4 числа');
    expect(agc('img', 'mark', shot, '--frame', 'big', '--rect', '1,2,3,4').out).toContain('--frame');
    writeFileSync(join(dir, 'bad.png'), 'nope');
    expect(agc('img', 'mark', join(dir, 'bad.png'), '--rect', '1,2,3,4').out).toContain('формат');
  });
});
