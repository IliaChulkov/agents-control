import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseChat, readChat, readChatImage } from './chat.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');

let n = 0;
const ts = () => `2026-11-20T10:00:${String(n++ % 60).padStart(2, '0')}.000Z`;
const user = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'user', timestamp: ts(), message: { role: 'user', content }, ...extra });
const asst = (...content: unknown[]) => JSON.stringify({ type: 'assistant', timestamp: ts(), message: { role: 'assistant', content } });
const text = (t: string) => ({ type: 'text', text: t });
const tool = (name: string, id = `t${n}`, input: unknown = {}) => ({ type: 'tool_use', id, name, input });
const result = (id: string, content: unknown, isError = false) => ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });

const queued = (prompt: unknown, origin = 'human', id = `q${n}`) =>
  JSON.stringify({ type: 'attachment', timestamp: ts(), attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: origin }, source_uuid: id } });

describe('chat transcript', () => {
  it('shows messages sent while the agent was working', () => {
    const items = parseChat(
      [
        user('запусти тесты'),
        asst(tool('Bash', 'a')),
        queued('строка один\nстрока два'),
        queued('строка один\nстрока два'),
        queued('<agent-message from="x">hi</agent-message>', 'peer'),
        user([result('a', 'ok')]),
        user('строка один\nстрока два'),
        asst(text('готово')),
        queued([text('с картинкой')]),
      ].join('\n'),
    );
    expect(items.map((i) => [i.kind, i.kind === 'user' ? i.text : null])).toEqual([
      ['user', 'запусти тесты'],
      ['tools', null],
      ['user', 'строка один\nстрока два'],
      ['assistant', null],
      ['user', 'с картинкой'],
    ]);
  });

  it('keeps the dialog, folds tools and drops service lines', () => {
    const items = parseChat(
      [
        user('<system-reminder>x</system-reminder>сделай отчет'),
        asst({ type: 'thinking', thinking: 'hm' }, text('смотрю')),
        asst(tool('Bash', 'a')),
        user([result('a', 'ok')]),
        asst(tool('Bash', 'b'), tool('mcp__plugin_slack_slack__slack_search', 'c')),
        user([result('b', 'ok'), result('c', 'ok')]),
        asst(text('## Итог')),
        asst(text('| a | b |\n|---|---|\n| 1 | 2 |')),
        user('ignored', { isSidechain: true }),
        user('meta', { isMeta: true }),
        user('<local-command-stdout>out</local-command-stdout>'),
        user('<command-name>/compact</command-name><command-args></command-args>'),
        JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: ts() }),
        user('<bash-input>ls</bash-input>'),
        user([text('[Request interrupted by user]')]),
        '{broken',
      ].join('\n'),
    );
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tools', 'assistant', 'user', 'note', 'user', 'note']);
    expect(items[0]).toMatchObject({ i: 0, text: 'сделай отчет' });
    expect(items[2]).toMatchObject({ tools: [{ name: 'Bash', count: 2 }, { name: 'mcp__plugin_slack_slack__slack_search', count: 1 }] });
    expect(items[3]).toMatchObject({ text: '## Итог\n\n| a | b |\n|---|---|\n| 1 | 2 |' });
    expect(items[4]).toMatchObject({ via: 'command', text: '/compact' });
    expect(items[5]).toMatchObject({ text: 'Контекст сжат' });
    expect(items[6]).toMatchObject({ via: 'bash', text: 'ls' });
    expect(items[7]).toMatchObject({ text: 'Прервано' });
    expect(items.map((i) => i.i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('shows questions, answers, plans and rejections', () => {
    const questions = { questions: [{ question: 'База?', header: 'DB', multiSelect: false, options: [{ label: 'SQLite' }, { label: 'PG' }] }] };
    const two = { questions: [{ question: 'A?', header: 'A', options: [{ label: 'x' }] }, { question: 'B?', header: 'B', options: [{ label: 'y' }] }] };
    const items = parseChat(
      [
        asst(tool('AskUserQuestion', 'q1', questions)),
        user([result('q1', 'Your questions have been answered: "База?"="SQLite". You can now continue')], { toolUseResult: { answers: { 'База?': 'SQLite' } } }),
        asst(tool('AskUserQuestion', 'q2', two)),
        user([result('q2', 'answered')], { toolUseResult: { answers: { 'B?': 'y', 'A?': 'x' } } }),
        asst(tool('AskUserQuestion', 'q3', questions)),
        user([result('q3', "The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nдавай без базы", true)]),
        asst(tool('ExitPlanMode', 'p1', { plan: '# План\n\n- шаг' })),
        user([result('p1', 'User has approved your plan.')]),
        asst(tool('Edit', 'e1')),
        user([result('e1', "The user doesn't want to proceed with this tool use. The tool use was rejected", true)]),
      ].join('\n'),
    );
    expect(items.map((i) => [i.kind, 'text' in i ? i.text : null])).toEqual([
      ['question', null],
      ['user', 'SQLite'],
      ['question', null],
      ['user', 'A: x\nB: y'],
      ['question', null],
      ['user', 'давай без базы'],
      ['plan', '# План\n\n- шаг'],
      ['note', 'План одобрен'],
      ['tools', null],
      ['note', 'Действие отклонено'],
    ]);
    expect(items[0]).toMatchObject({ questions: [{ question: 'База?', header: 'DB', options: [{ label: 'SQLite' }, { label: 'PG' }] }] });
    expect(items[1]).toMatchObject({ via: 'answer' });
  });

  it('pages through the transcript, picks up appended lines and serves pasted images', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agc-chat-'));
    const path = join(dir, 's.jsonl');
    const lines = [user('первый'), user([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }, text('[Image #1] вот')])];
    for (let k = 0; k < 10; k++) lines.push(asst(text(`ответ ${k}`)), asst(tool('Read', `r${k}`)));
    writeFileSync(path, `${lines.join('\n')}\n`);

    const tail = await readChat(path, { limit: 4 });
    expect(tail.total).toBe(22);
    expect(tail.items.map((i) => i.i)).toEqual([18, 19, 20, 21]);
    const head = await readChat(path, { before: 2, limit: 50 });
    expect(head.items.map((i) => i.kind)).toEqual(['user', 'user']);
    const pasted = head.items[1];
    expect(pasted).toMatchObject({ text: 'вот', images: 1 });
    const img = await readChatImage(path, (pasted as { line: number }).line, 0);
    expect(img.mime).toBe('image/png');
    expect(img.data.equals(Buffer.from(PNG, 'base64'))).toBe(true);
    await expect(readChatImage(path, 3, 0)).rejects.toThrow();
    await expect(readChatImage(path, (pasted as { line: number }).line, 1)).rejects.toThrow();

    appendFileSync(path, `${asst(tool('Read', 'r10'))}\n${asst(text('готово'))}`);
    const partial = await readChat(path, { from: 21 });
    expect(partial.items.map((i) => [i.i, i.kind])).toEqual([[21, 'tools']]);
    expect(partial.items[0]).toMatchObject({ tools: [{ name: 'Read', count: 2 }] });
    appendFileSync(path, '\n');
    const fresh = await readChat(path, { from: 21 });
    expect(fresh.total).toBe(23);
    expect(fresh.items.map((i) => [i.i, i.kind])).toEqual([[21, 'tools'], [22, 'assistant']]);
    expect(await readChat(null, {})).toEqual({ items: [], total: 0 });
  });
});

describe('chat compact order', () => {
  it('puts /compact before the compact note even when the boundary is written first', () => {
    const items = parseChat([JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: ts() }), user('<command-name>/compact</command-name>'), user('дальше')].join('\n'));
    expect(items.map((i) => [i.i, i.kind, 'text' in i ? i.text : null])).toEqual([
      [0, 'user', '/compact'],
      [1, 'note', 'Контекст сжат'],
      [2, 'user', 'дальше'],
    ]);
  });
});
