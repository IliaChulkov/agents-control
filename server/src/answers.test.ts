import { describe, expect, it, vi } from 'vitest';
import type { AgentQuestion, CardDetail, SentMessage } from '../../shared/types.js';
import { setup } from '../test/helpers.js';
import { answerKeys, answerSummary, parseAnswers } from './answers.js';
import { QUESTION_CLOSE_MS } from './cards.js';
import { parseQuestions } from './sessions.js';

const color: AgentQuestion = { question: 'Какой цвет?', header: 'Цвет', multiSelect: false, options: [{ label: 'Красный' }, { label: 'Синий' }] };
const size: AgentQuestion = { question: 'Какой размер?', multiSelect: false, options: [{ label: 'Малый' }, { label: 'Большой' }] };
const feats: AgentQuestion = { question: 'Какие фичи?', multiSelect: true, options: [{ label: 'Поиск' }, { label: 'Фильтры' }, { label: 'Экспорт' }] };

describe('question answers', () => {
  it('parses AskUserQuestion input, keeps previews and drops junk', () => {
    expect(
      parseQuestions({
        questions: [
          { question: 'Какой цвет?', header: 'Цвет', options: [{ label: 'Красный', description: 'теплый', preview: '```mermaid\ngraph LR; a-->b\n```' }, { label: '' }, 5] },
          { question: 'Пусто', options: [] },
          'x',
        ],
      }),
    ).toEqual([{ question: 'Какой цвет?', header: 'Цвет', multiSelect: false, options: [{ label: 'Красный', description: 'теплый', preview: '```mermaid\ngraph LR; a-->b\n```' }] }]);
    expect(parseQuestions(null)).toEqual([]);
  });

  it('turns answers into the keys the Claude Code dialog expects', () => {
    expect(answerKeys([size], [{ picks: [1] }])).toEqual(['2']);
    expect(answerKeys([size], [{ text: 'средний' }])).toEqual(['3', 'средний', '\r']);
    expect(answerKeys([color, size], [{ picks: [1] }, { picks: [0] }])).toEqual(['2', '1', '1']);
    expect(answerKeys([feats], [{ picks: [0, 2] }])).toEqual(['1', '3', '\x1b[C', '1']);
    const store: AgentQuestion = { question: 'Как хранить?', multiSelect: false, options: [{ label: 'Redis', preview: 'a' }, { label: 'SQLite', preview: 'b' }] };
    expect(answerKeys([store, feats], [{ picks: [1] }, { picks: [0, 2] }])).toEqual(['2', '\r', '1', '3', '\x1b[C', '1']);
    expect(answerSummary([color, size], [{ picks: [1] }, { text: 'XL' }])).toBe('Цвет: Синий; Какой размер?: XL');
    expect(answerSummary([feats], [{ picks: [0, 2] }])).toBe('Поиск, Экспорт');
  });

  it('validates answers against the questions', () => {
    expect(parseAnswers([feats], [{ picks: [2, 0, 2] }])).toEqual([{ picks: [0, 2] }]);
    expect(parseAnswers([size], [{ text: ' много\nстрок ' }])).toEqual([{ text: 'много строк' }]);
    expect(() => parseAnswers([size], [])).toThrow('answers must be a list of 1');
    expect(() => parseAnswers([size], [{ picks: [0, 1] }])).toThrow('exactly one pick');
    expect(() => parseAnswers([size], [{ picks: [2] }])).toThrow('out of range');
    expect(() => parseAnswers([size], [{ picks: [] }])).toThrow('picks or text');
    expect(() => parseAnswers([size], [{ text: '  ' }])).toThrow('text is empty');
    expect(() => parseAnswers([feats], [{ text: 'все' }])).toThrow('not available');
    expect(() => parseAnswers([{ ...size, options: [{ label: 'A', preview: 'x' }, { label: 'B' }] }], [{ text: 'C' }])).toThrow('not available');
  });

  it('shows the question on the card and answers it by typing keys into the tab', async () => {
    const t = setup();
    const tab = { 'X-Agterm-Session': 'TAB-Q', 'X-Agterm-Pane': 'left' };
    const hook = (event: string, extra: Record<string, unknown> = {}) =>
      t.req('POST', `/api/hooks/${event}`, { session_id: 'q1', cwd: '/work/repo', transcript_path: '/nonexistent/q1.jsonl', hook_event_name: event, ...extra }, tab);
    t.agterm.tabs.set('TAB-Q', 'tab');
    await hook('SessionStart');
    await hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Какой цвет?', header: 'Цвет', options: [{ label: 'Красный' }, { label: 'Синий' }] }] } });
    await hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    expect((await t.json<CardDetail>('GET', '/api/cards/q1')).body.attention).toBe('question');
    const d = (await t.json<CardDetail>('GET', '/api/cards/q1')).body;
    expect(d.lastMessage).toMatchObject({ kind: 'question', text: 'Какой цвет?', questions: [{ question: 'Какой цвет?', options: [{ label: 'Красный' }, { label: 'Синий' }] }] });
    const at = d.lastMessage?.at ?? null;

    expect((await t.json('POST', '/api/cards/q1/answer', { at: (at ?? 0) - 1, answers: [{ picks: [1] }] })).status).toBe(409);
    expect((await t.json('POST', '/api/cards/q1/answer', { at, answers: [{ picks: [5] }] })).status).toBe(400);
    expect((await t.json('POST', '/api/cards/q1/answer', { at, answers: [{ picks: [1] }] })).status).toBe(409);
    t.agterm.screens.set('TAB-Q', 'Другой вопрос?\nEnter to select · Esc to cancel\n');
    expect((await t.json('POST', '/api/cards/q1/answer', { at, answers: [{ picks: [1] }] })).status).toBe(409);
    t.agterm.screens.set('TAB-Q', '❯ Это тест\n');
    expect((await t.json('POST', '/api/cards/q1/answer', { at, answers: [{ picks: [1] }] })).status).toBe(409);
    t.agterm.screens.set('TAB-Q', 'Какой цвет?\n❯ 1. Красный\n  2. Синий\nEnter to select · ↑/↓ to navigate · Esc to cancel\n');
    const r = await t.json<SentMessage>('POST', '/api/cards/q1/answer', { at, answers: [{ picks: [1] }] });
    expect(r.body).toMatchObject({ delivered: true, text: 'Ответ: Синий' });
    expect(t.agterm.keyed).toEqual([{ target: 'TAB-Q', pane: 'left', steps: ['2'] }]);
    expect(t.agterm.sent).toEqual([]);
    expect((await t.json<CardDetail>('GET', '/api/cards/q1')).body.prompt).toBe('Ответ на вопрос: Синий');
    expect((await t.json<CardDetail>('GET', '/api/cards/q1')).body.lastMessage?.questions).toBeUndefined();
    expect((await t.json('POST', '/api/cards/q1/answer', { at, answers: [{ picks: [1] }] })).status).toBe(409);
    expect(t.agterm.keyed).toHaveLength(1);

    await hook('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: {} });
    const after = (await t.json<CardDetail>('GET', '/api/cards/q1')).body;
    expect(after.lastMessage?.kind).toBe('answer');
    expect(after.lastMessage?.questions).toBeUndefined();
    expect((await t.json('POST', '/api/cards/q1/answer', { at, answers: [{ picks: [0] }] })).status).toBe(409);

    await hook('PreToolUse', { tool_name: 'ExitPlanMode', tool_input: { plan: 'план' } });
    expect((await t.json<CardDetail>('GET', '/api/cards/q1')).body.lastMessage).toMatchObject({ kind: 'plan' });
    expect((await t.json<CardDetail>('GET', '/api/cards/q1')).body.lastMessage?.questions).toBeUndefined();
    await hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    expect((await t.json<CardDetail>('GET', '/api/cards/q1')).body.attention).toBe('permission');
  });

  it('finds the newer question dialog: lowercase footer, no "Chat about this", the question wrapped by the box', async () => {
    const t = setup();
    const tab = { 'X-Agterm-Session': 'TAB-N', 'X-Agterm-Pane': 'left' };
    const hook = (event: string, extra: Record<string, unknown> = {}) =>
      t.req('POST', `/api/hooks/${event}`, { session_id: 'n1', cwd: '/work/repo', transcript_path: '/nonexistent/n1.jsonl', hook_event_name: event, ...extra }, tab);
    t.agterm.tabs.set('TAB-N', 'tab');
    await hook('SessionStart');
    const question = 'Порт 8080 занят. Там работает контейнер. Что делать с контейнером?';
    await hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question, header: 'Порт 8080', options: [{ label: 'Остановить' }, { label: 'Отмена' }] }] } });
    await hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    t.agterm.screens.set(
      'TAB-N',
      '  Ask · Порт 8080\n\n  │ Порт 8080\n  │ занят. Там работает контейнер. Что делать с\n  │ контейнером?\n  ❯ 1. Остановить\n    2. Отмена\n    3. Type something else\n\n  ↑/↓ to navigate · enter to select · esc to cancel\n',
    );
    const at = (await t.json<CardDetail>('GET', '/api/cards/n1')).body.lastMessage?.at ?? null;
    const r = await t.json<SentMessage>('POST', '/api/cards/n1/answer', { at, answers: [{ picks: [0] }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ delivered: true, text: 'Ответ: Остановить' });
    expect(t.agterm.keyed).toEqual([{ target: 'TAB-N', pane: 'left', steps: ['1'] }]);
  });

  it('finds the question dialog in a tab scrolled up, but not a closed one left in the scrollback', async () => {
    const t = setup();
    const tab = { 'X-Agterm-Session': 'TAB-S', 'X-Agterm-Pane': 'left' };
    const hook = (event: string, extra: Record<string, unknown> = {}) =>
      t.req('POST', `/api/hooks/${event}`, { session_id: 's1', cwd: '/work/repo', transcript_path: '/nonexistent/s1.jsonl', hook_event_name: event, ...extra }, tab);
    t.agterm.tabs.set('TAB-S', 'tab');
    await hook('SessionStart');
    await hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Писать самому или спрашивать?', header: 'Запись', options: [{ label: 'Самому' }, { label: 'Спрашивать' }] }] } });
    await hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    const at = (await t.json<CardDetail>('GET', '/api/cards/s1')).body.lastMessage?.at ?? null;
    const dialog = '  Ask · Запись\n\n  │ Писать самому или спрашивать?\n  ❯ 1. Самому\n    2. Спрашивать\n    3. Type something else\n\n  ↑/↓ to navigate · enter to select · esc to cancel\n';

    t.agterm.screens.set('TAB-S', '⏺ Bash(ls)\n  ⎿  done\n');
    t.agterm.tails.set('TAB-S', `${dialog}\n⏺ Ок, пишу сам.\n\n────────\n❯ \n────────\n  ? for shortcuts\n`);
    expect((await t.json('POST', '/api/cards/s1/answer', { at, answers: [{ picks: [0] }] })).status).toBe(409);

    t.agterm.tails.set('TAB-S', `⏺ Bash(ls)\n  ⎿  done\n\n${dialog}\n`);
    const r = await t.json<SentMessage>('POST', '/api/cards/s1/answer', { at, answers: [{ picks: [0] }] });
    expect(r.status).toBe(200);
    expect(t.agterm.keyed).toEqual([{ target: 'TAB-S', pane: 'left', steps: ['1'] }]);
  });

  it('closes the open question with Esc before a plain chat message', async () => {
    const t = setup();
    const tab = { 'X-Agterm-Session': 'TAB-C', 'X-Agterm-Pane': 'left' };
    const hook = (event: string, extra: Record<string, unknown> = {}) =>
      t.req('POST', `/api/hooks/${event}`, { session_id: 'c1', cwd: '/work/repo', transcript_path: '/nonexistent/c1.jsonl', hook_event_name: event, ...extra }, tab);
    t.agterm.tabs.set('TAB-C', 'tab');
    await hook('SessionStart');
    const ask = () =>
      hook('PreToolUse', {
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Какой цвет?', header: 'Цвет', options: [{ label: 'Красный' }, { label: 'Синий' }] }, { question: 'Какой размер?', options: [{ label: 'S' }, { label: 'L' }] }] },
      });
    const dialog = '← ☐ Цвет  ☐ Размер →\nКакой цвет?\n❯ 1. Красный\n  2. Синий\n  Chat about this\nEnter to select · ↑/↓ to navigate · Esc to cancel\n';
    await ask();
    await hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    t.agterm.screens.set('TAB-C', dialog);
    t.agterm.onKeys = (target, steps) => {
      if (steps.includes('\x1b')) t.agterm.screens.set(target, 'Interrupted · What should Claude do instead?\n❯ \n');
    };

    const r = await t.json<SentMessage>('POST', '/api/cards/c1/message', { text: 'а зачем вообще размер?' });
    expect(r.body).toMatchObject({ delivered: true, text: 'а зачем вообще размер?' });
    expect(t.agterm.keyed).toEqual([{ target: 'TAB-C', pane: 'left', steps: ['\x1b'] }]);
    expect(t.agterm.sent).toEqual([{ target: 'TAB-C', pane: 'left', text: 'а зачем вообще размер?' }]);
    expect((await t.json<CardDetail>('GET', '/api/cards/c1')).body.lastMessage?.questions).toBeUndefined();

    await ask();
    await hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    t.agterm.screens.set('TAB-C', dialog);
    t.agterm.onKeys = null;
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      const stuck = t.json('POST', '/api/cards/c1/message', { text: 'еще' });
      await vi.advanceTimersByTimeAsync(QUESTION_CLOSE_MS + 500);
      expect((await stuck).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
    expect(t.agterm.sent).toHaveLength(1);

    t.agterm.screens.set('TAB-C', '❯ \n');
    await t.json('POST', '/api/cards/c1/message', { text: 'без диалога' });
    expect(t.agterm.keyed).toHaveLength(2);
    expect(t.agterm.sent.at(-1)?.text).toBe('без диалога');
  });
});
