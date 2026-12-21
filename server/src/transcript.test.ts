import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { entryFromLine, lastAssistantText, readTranscript, touchedFiles } from './transcript.js';

const lines = [
  { type: 'permission-mode', permissionMode: 'auto' },
  { type: 'user', timestamp: '2026-11-18T10:00:00.000Z', message: { role: 'user', content: 'Привет, почини тесты' } },
  { type: 'user', isMeta: true, timestamp: 't', message: { role: 'user', content: 'Caveat: meta' } },
  { type: 'user', timestamp: 't', message: { role: 'user', content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>' } },
  { type: 'user', timestamp: 't', message: { role: 'user', content: '<local-command-stdout>ok</local-command-stdout>' } },
  { type: 'assistant', timestamp: '2026-11-18T10:00:01.000Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] } },
  { type: 'assistant', timestamp: '2026-11-18T10:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Смотрю тесты' }] } },
  { type: 'assistant', timestamp: 't', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'npm test' } }] } },
  { type: 'user', timestamp: 't', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'FAIL' }] } },
  { type: 'assistant', isSidechain: true, timestamp: 't', message: { role: 'assistant', content: [{ type: 'text', text: 'subagent text' }] } },
  {
    type: 'user',
    timestamp: '2026-11-18T10:00:03.000Z',
    message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>ignore</system-reminder>' }, { type: 'text', text: 'и линтер тоже' }] },
  },
  { type: 'attachment', attachment: { type: 'x' } },
  { type: 'assistant', timestamp: '2026-11-18T10:00:04.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Готово:\nвсе зеленое' }] } },
  { type: 'user', timestamp: 't', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'y', content: [{ type: 'text', text: 'x' }] }] } },
];

function writeFixture(padding = 0): string {
  const dir = mkdtempSync(join(tmpdir(), 'agc-transcript-'));
  const path = join(dir, 's.jsonl');
  const body = lines.map((l) => JSON.stringify(l));
  if (padding) {
    const big = { type: 'user', timestamp: 't', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'z', content: 'x'.repeat(padding) }] } };
    body.splice(2, 0, JSON.stringify(big));
    body.splice(body.length - 1, 0, JSON.stringify(big));
  }
  writeFileSync(path, `${body.join('\n')}\n`);
  return path;
}

const expected = [
  { role: 'user', text: 'Привет, почини тесты', ts: '2026-11-18T10:00:00.000Z' },
  { role: 'assistant', text: 'Смотрю тесты', ts: '2026-11-18T10:00:02.000Z' },
  { role: 'user', text: 'и линтер тоже', ts: '2026-11-18T10:00:03.000Z' },
  { role: 'assistant', text: 'Готово:\nвсе зеленое', ts: '2026-11-18T10:00:04.000Z' },
];

describe('transcript', () => {
  it('extracts user/assistant texts oldest first', async () => {
    expect(await readTranscript(writeFixture(), 40)).toEqual(expected);
  });

  it('respects limit', async () => {
    expect(await readTranscript(writeFixture(), 2)).toEqual(expected.slice(2));
  });

  it('reads across chunk boundaries with huge lines', async () => {
    expect(await readTranscript(writeFixture(700 * 1024), 40)).toEqual(expected);
    expect(await lastAssistantText(writeFixture(300 * 1024))).toBe('Готово:\nвсе зеленое');
  });

  it('returns empty for missing files and garbage', async () => {
    expect(await readTranscript('/nonexistent/file.jsonl')).toEqual([]);
    expect(await readTranscript(null)).toEqual([]);
    expect(await lastAssistantText('/nonexistent/file.jsonl')).toBeNull();
    expect(entryFromLine('{broken')).toBeNull();
    expect(entryFromLine('')).toBeNull();
  });
});

describe('touchedFiles', () => {
  const use = (ts: string, name: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ type: 'assistant', timestamp: ts, ...extra, message: { role: 'assistant', content: [{ type: 'text', text: 'x' }, { type: 'tool_use', name, input }] } });

  it('tracks appended edits across partial lines and invalidates cached files on truncation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-touches-'));
    const path = join(dir, 'session.jsonl');
    const first = use('', 'Read', { file_path: '/a' });
    const next = use('', 'Edit', { file_path: '/a' });
    try {
      writeFileSync(path, first + '\n' + next.slice(0, 20));
      expect(await touchedFiles(path, Infinity)).toEqual([{ file: '/a', at: 0, edited: false }]);
      const cached = await touchedFiles(path, Infinity);
      cached[0].file = '/unrelated';
      cached.length = 0;
      expect(await touchedFiles(path, Infinity)).toEqual([{ file: '/a', at: 0, edited: false }]);
      appendFileSync(path, next.slice(20));
      expect(await touchedFiles(path, Infinity)).toEqual([{ file: '/a', at: 0, edited: true }]);
      appendFileSync(path, '\n' + use('', 'Write', { file_path: '/b' }) + '\n');
      expect((await touchedFiles(path, Infinity)).map((f) => f.file)).toEqual(['/b', '/a']);
      expect(await touchedFiles(path, Buffer.byteLength(first))).toEqual([{ file: '/a', at: 0, edited: false }]);
      writeFileSync(path, first);
      expect(await touchedFiles(path, Infinity)).toEqual([{ file: '/a', at: 0, edited: false }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists files of the file tools, the latest touch first, edited if any touch edited', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-touch-'));
    const path = join(dir, 't.jsonl');
    writeFileSync(path, [
      use('2026-12-01T10:00:00.000Z', 'Read', { file_path: '/a/one.kt' }),
      use('2026-12-01T10:01:00.000Z', 'Edit', { file_path: '/b/two.kt' }),
      use('2026-12-01T10:02:00.000Z', 'Edit', { file_path: '/a/one.kt' }),
      use('2026-12-01T10:03:00.000Z', 'Read', { file_path: '/b/two.kt' }),
      use('2026-12-01T10:04:00.000Z', 'Read', { file_path: 'relative.kt' }),
      use('2026-12-01T10:05:00.000Z', 'Bash', { command: 'cat /c/x', file_path: '/c/x' }),
      use('2026-12-01T10:06:00.000Z', 'Write', { file_path: '/d/side.kt' }, { isSidechain: true }),
      use('2026-12-01T10:07:00.000Z', 'NotebookEdit', { notebook_path: '/e/n.ipynb' }),
      '{broken',
    ].join('\n'));
    expect(await touchedFiles(path)).toEqual([
      { file: '/e/n.ipynb', at: Date.parse('2026-12-01T10:07:00.000Z'), edited: true },
      { file: '/b/two.kt', at: Date.parse('2026-12-01T10:03:00.000Z'), edited: true },
      { file: '/a/one.kt', at: Date.parse('2026-12-01T10:02:00.000Z'), edited: true },
    ]);
    expect(await touchedFiles(join(dir, 'missing.jsonl'))).toEqual([]);
    expect(await touchedFiles(null)).toEqual([]);
  });
});
