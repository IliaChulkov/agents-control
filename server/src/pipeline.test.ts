import { describe, expect, it } from 'vitest';
import { getLang, setLang } from '../../shared/i18n.js';
import type { Card, HomeBoard } from '../../shared/types.js';
import { setup, tick } from '../test/helpers.js';
import { autoRunInstructions } from './autoRun.js';
import { pipelineConfig } from './config.js';
import { pipelineNote, PIPELINE_STALE_MS, pipelineResult, pipelineView } from './pipeline.js';

type T = ReturnType<typeof setup>;

const TAB = { 'X-Agterm-Session': 'TAB-P', 'X-Agterm-Pane': 'left' };
const HOME = { start: true, title: null, columns: [{ name: 'Repo', cwd: '/work/repo' }, { name: 'Other', cwd: '/work/other' }] };

function hook(t: T, event: string, extra: Record<string, unknown> = {}, id = 'p1', cwd = '/work/repo') {
  return t.req('POST', `/api/hooks/${event}`, { session_id: id, cwd, transcript_path: `/nonexistent/${id}.jsonl`, hook_event_name: event, ...extra }, TAB);
}

const card = async (t: T, id = 'p1') => (await t.json<Card>('GET', `/api/cards/${id}`)).body;
const steps = async (t: T) => (await card(t)).pipeline?.steps.map((s) => `${s.kind}:${s.state}`).join(' ') ?? null;

async function board(kinds: string[] = ['review', 'test'], opts: Parameters<typeof setup>[0] = {}) {
  const t = setup({ homeBoard: HOME, ...opts });
  t.agterm.tabs.set('TAB-P', 'cc repo');
  const col = t.services.home.state().columns[0];
  const res = await t.json<HomeBoard>('PATCH', `/api/home/columns/${col.id}`, { pipeline: kinds });
  expect(res.body.columns[0].pipeline).toEqual(kinds);
  await hook(t, 'SessionStart');
  return t;
}

async function turn(t: T, prompt: string, edit = true) {
  await hook(t, 'UserPromptSubmit', { prompt });
  if (edit) await hook(t, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.ts' } });
}

describe('column pipeline', () => {
  it.each(['ru', 'en'] as const)('recognizes %s auto-run instructions after a language change', async (lang) => {
    const original = getLang();
    try {
      const t = await board();
      setLang(lang);
      const prompt = 'Task\n\n' + autoRunInstructions('claude');
      setLang(lang === 'ru' ? 'en' : 'ru');
      await turn(t, prompt);
      await hook(t, 'Stop');
      expect(await steps(t)).toBeNull();
      expect(t.agterm.sent).toHaveLength(0);
    } finally {
      setLang(original);
    }
  });

  it('does not duplicate the task checks on stop or background completion and resumes for the next prompt', async () => {
    const t = await board();
    await turn(t, 'Исправь фильтр\n\n' + autoRunInstructions('claude'));
    await hook(t, 'Stop');
    await hook(t, 'UserPromptSubmit', { prompt: '<task-notification>review ready</task-notification>' });
    await hook(t, 'Stop');
    await tick(8);
    expect(await steps(t)).toBeNull();
    expect(t.agterm.sent).toHaveLength(0);
    await tick(2);
    await turn(t, 'Другая задача');
    await hook(t, 'Stop');
    expect(await steps(t)).toBe('review:running test:pending');
  });

  it('runs review, then test after a turn that changed files, and asks for attention only at the end', async () => {
    const t = await board();
    await turn(t, 'сделай фичу');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    expect(await card(t)).toMatchObject({ activity: 'running', attention: null, pipeline: { status: 'running' } });
    expect(await steps(t)).toBe('review:running test:pending');
    await tick(5);
    expect(t.agterm.sent.at(-1)).toMatchObject({ target: 'TAB-P', text: `/ag-review ${pipelineNote()}` });

    await hook(t, 'UserPromptSubmit', { prompt: `/ag-review ${pipelineNote()}` });
    await hook(t, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.ts' } });
    expect((await card(t)).activity).toBe('running');
    await hook(t, 'Stop', { last_assistant_message: 'Поправил два замечания.\n\nИтог проверки: ок' });
    expect(await steps(t)).toBe('review:ok test:running');
    expect((await card(t)).activity).toBe('running');
    await tick(5);
    expect(t.agterm.sent.at(-1)?.text).toBe(`/ag-test ${pipelineNote()}`);

    await hook(t, 'UserPromptSubmit', { prompt: `/ag-test ${pipelineNote()}` });
    await hook(t, 'Stop', { last_assistant_message: 'Все кейсы прошли' });
    expect(await card(t)).toMatchObject({ activity: 'attention', attention: 'answered', pipeline: { status: 'done' } });
    expect(await steps(t)).toBe('review:ok test:done');
    expect(t.agterm.sent).toHaveLength(2);

    await turn(t, 'спасибо, объясни что сделал', false);
    await hook(t, 'Stop', { last_assistant_message: 'Объясняю' });
    await tick(5);
    expect(t.agterm.sent).toHaveLength(2);
    expect((await card(t)).attention).toBe('answered');

    await turn(t, 'еще правка');
    await hook(t, 'Stop', { last_assistant_message: 'Сделал' });
    expect(await steps(t)).toBe('review:running test:pending');
  });

  it('stops the chain when a check reports problems', async () => {
    const t = await board();
    await turn(t, 'фича');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    await tick(5);
    await hook(t, 'UserPromptSubmit', { prompt: '/ag-review' });
    await hook(t, 'Stop', { last_assistant_message: 'Не смог починить гонку.\n**Итог проверки: есть проблемы**' });
    expect(await steps(t)).toBe('review:fail test:skipped');
    expect(await card(t)).toMatchObject({ attention: 'answered', pipeline: { status: 'done' } });
    await tick(5);
    expect(t.agterm.sent).toHaveLength(1);
  });

  it('a prompt from the user or the stop button cancels the run', async () => {
    const t = await board(['review'], { pipelineDelayMs: 30 });
    await turn(t, 'фича');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    await hook(t, 'UserPromptSubmit', { prompt: 'подожди, еще одно' });
    expect(await steps(t)).toBe('review:skipped');
    expect((await card(t)).pipeline?.status).toBe('cancelled');
    await tick(50);
    expect(t.agterm.sent).toHaveLength(0);

    await hook(t, 'PostToolUse', { tool_name: 'Write', tool_input: { file_path: '/work/repo/b.ts' } });
    await hook(t, 'Stop', { last_assistant_message: 'Готово 2' });
    await tick(50);
    expect(t.agterm.sent).toHaveLength(1);
    await hook(t, 'UserPromptSubmit', { prompt: '/ag-review' });
    expect((await t.json('POST', '/api/cards/p1/stop')).body).toMatchObject({ delivered: true });
    expect(await card(t)).toMatchObject({ pipeline: { status: 'cancelled', steps: [{ kind: 'review', state: 'skipped' }] } });
  });

  it('does not start without edits, without the setting, in plan mode, with an open vote or a closed tab', async () => {
    const t = await board(['review']);
    await turn(t, 'вопрос', false);
    await hook(t, 'Stop', { last_assistant_message: 'Ответ' });
    expect((await card(t)).pipeline).toBeNull();

    await turn(t, 'план');
    await hook(t, 'Stop', { last_assistant_message: 'План', permission_mode: 'plan' });
    expect((await card(t)).pipeline).toBeNull();

    t.agterm.tabs.delete('TAB-P');
    await hook(t, 'Stop', { last_assistant_message: 'Без вкладки' });
    expect((await card(t)).pipeline).toBeNull();
    t.agterm.tabs.set('TAB-P', 'cc repo');

    const vote = await t.json<{ id: string }>('POST', '/api/votes', { config: { title: 'Что делаем', items: [{ id: 'a', title: 'A' }] }, claudeSessionId: 'p1' });
    await hook(t, 'Stop', { last_assistant_message: 'Жду голосование' });
    expect((await card(t)).pipeline).toBeNull();
    await t.json('POST', `/api/votes/${vote.body.id}/close`);
    await hook(t, 'Stop', { last_assistant_message: 'Теперь можно' });
    expect(await steps(t)).toBe('review:running');

    await hook(t, 'SessionStart', {}, 'o1', '/work/other');
    await hook(t, 'UserPromptSubmit', { prompt: 'x' }, 'o1', '/work/other');
    await hook(t, 'PostToolUse', { tool_name: 'Edit', tool_input: {} }, 'o1', '/work/other');
    await hook(t, 'Stop', { last_assistant_message: 'y' }, 'o1', '/work/other');
    expect((await card(t, 'o1')).pipeline).toBeNull();
  });

  it('a card put into the column by hand uses that column, a failed delivery cancels', async () => {
    const t = await board(['test']);
    const other = t.services.home.state().columns[1];
    await t.json('POST', '/api/cards/p1/column', { columnId: other.id });
    await turn(t, 'фича');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    expect((await card(t)).pipeline).toBeNull();

    await t.json('POST', '/api/cards/p1/column', { columnId: null });
    t.agterm.failWith = 'boom';
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    expect(await steps(t)).toBe('test:running');
    await tick(5);
    expect(await card(t)).toMatchObject({ attention: 'answered', pipeline: { status: 'cancelled' } });
  });

  it('waits for a check that runs in the background: the "started" answer and the task notification do not end or cancel the step', async () => {
    const t = await board();
    await turn(t, 'фича');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    await tick(5);
    await hook(t, 'UserPromptSubmit', { prompt: `/ag-review ${pipelineNote()}` });
    await hook(t, 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ag-review.sh wait /tmp/r 3600', run_in_background: true } });
    await hook(t, 'Stop', { last_assistant_message: 'Ревью запущено во вкладках review-codex и review-claude' });
    await tick(5);
    expect(await steps(t)).toBe('review:running test:pending');
    expect(await card(t)).toMatchObject({ activity: 'running', attention: null });
    expect(t.agterm.sent).toHaveLength(1);

    await hook(t, 'UserPromptSubmit', { prompt: '<task-notification>\n<task-id>abc</task-id>\n</task-notification>' });
    expect((await card(t)).pipeline?.status).toBe('running');
    await hook(t, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.ts' } });
    await hook(t, 'Stop', { last_assistant_message: 'Ревью завершено: 2 замечания исправил.\n\nИтог проверки: ок' });
    expect(await steps(t)).toBe('review:ok test:running');
    await tick(5);
    expect(t.agterm.sent.at(-1)?.text).toBe(`/ag-test ${pipelineNote()}`);

    await hook(t, 'UserPromptSubmit', { prompt: `/ag-test ${pipelineNote()}` });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'tester', cwd: '/work/repo', hook_event_name: 'SessionStart' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'testing' });
    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 'tester', cwd: '/work/repo', hook_event_name: 'UserPromptSubmit', prompt: 'тестируй' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'testing' });
    await hook(t, 'Stop', { last_assistant_message: 'Тест запущен во вкладке' });
    expect(await steps(t)).toBe('review:ok test:running');
    await t.req('POST', '/api/hooks/Stop', { session_id: 'tester', cwd: '/work/repo', hook_event_name: 'Stop', last_assistant_message: 'готово' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'testing' });
    await hook(t, 'UserPromptSubmit', { prompt: '<task-notification>done</task-notification>' });
    await hook(t, 'Stop', { last_assistant_message: 'Два кейса упали.\nИтог проверки: есть проблемы' });
    expect(await steps(t)).toBe('review:ok test:fail');
    expect(await card(t)).toMatchObject({ attention: 'answered', pipeline: { status: 'done' } });
    await tick(5);
    expect(t.agterm.sent).toHaveLength(2);

    await hook(t, 'UserPromptSubmit', { prompt: '<task-notification>late</task-notification>' });
    await hook(t, 'Stop', { last_assistant_message: 'Фоновая задача закончилась' });
    await tick(5);
    expect(t.agterm.sent).toHaveLength(2);
  });

  it('a check the user ran by hand does not start the run, its fixes do not count as new edits', async () => {
    const t = await board(['review']);
    await hook(t, 'UserPromptSubmit', { prompt: '/ag-review --both --branch' });
    await hook(t, 'Stop', { last_assistant_message: 'Ревью запущено' });
    await hook(t, 'UserPromptSubmit', { prompt: '<task-notification>x</task-notification>' });
    await hook(t, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/work/repo/a.ts' } });
    await hook(t, 'Stop', { last_assistant_message: 'Ревью завершено, 3 замечания исправил' });
    await tick(5);
    expect((await card(t)).pipeline).toBeNull();
    expect(await card(t)).toMatchObject({ attention: 'answered' });
    expect(t.agterm.sent).toHaveLength(0);

    await turn(t, 'обычная правка');
    await hook(t, 'Stop', { last_assistant_message: 'Сделал' });
    expect(await steps(t)).toBe('review:running');
  });

  it('cancels runs left by the previous process and sweeps stuck ones', async () => {
    const t = await board(['review'], { pipelineDelayMs: 10_000 });
    await turn(t, 'фича');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    expect(await card(t)).toMatchObject({ activity: 'running', pipeline: { status: 'running' } });
    t.services.pipeline.sweep(Date.now() + PIPELINE_STALE_MS - 1000);
    expect((await card(t)).pipeline?.status).toBe('running');
    t.services.pipeline.sweep(Date.now() + PIPELINE_STALE_MS + 1000);
    expect(await card(t)).toMatchObject({ activity: 'attention', attention: 'answered', pipeline: { status: 'cancelled' } });

    expect(t.agterm.sent).toHaveLength(0);

    const next = await board(['review'], { pipelineDelayMs: 10_000 });
    await turn(next, 'фича');
    await hook(next, 'Stop', { last_assistant_message: 'Готово' });
    expect((await card(next)).pipeline?.status).toBe('running');
    next.services.pipeline.start();
    next.services.pipeline.stop();
    expect(await card(next)).toMatchObject({ attention: 'answered', pipeline: { status: 'cancelled' } });
    expect(next.agterm.sent).toHaveLength(0);
  });

  it('reads the result line, the commands from config and treats a stuck run as cancelled', () => {
    expect(pipelineResult('текст\nИтог проверки: ок')).toBe('ok');
    expect(pipelineResult('Итог проверки: OK.')).toBe('ok');
    expect(pipelineResult('Итог проверки: ок\nпотом\nИтог проверки: есть проблемы')).toBe('fail');
    expect(pipelineResult('просто ответ')).toBe('done');
    expect(pipelineResult(null)).toBe('done');
    expect(pipelineConfig({})).toEqual({ review: '/ag-review', test: '/ag-test' });
    expect(pipelineConfig({ pipeline: { review: ' /ag-review --claude --raw ', test: 'no slash' } })).toEqual({ review: '/ag-review --claude --raw', test: '/ag-test' });
    const stored = JSON.stringify({ status: 'running', steps: [{ kind: 'review', state: 'ok' }, { kind: 'test', state: 'running' }], startedAt: 1000, finishedAt: null, sentAt: 2000, at: 2000 });
    expect(pipelineView({ pipeline: stored, last_event_at: 2500 }, 3000)).toEqual({ status: 'running', steps: [{ kind: 'review', state: 'ok' }, { kind: 'test', state: 'running' }], startedAt: 1000, finishedAt: null });
    expect(pipelineView({ pipeline: stored, last_event_at: 2500 }, 2500 + PIPELINE_STALE_MS - 1)?.status).toBe('running');
    expect(pipelineView({ pipeline: stored, last_event_at: 2500 }, 2500 + PIPELINE_STALE_MS + 1)).toEqual({ status: 'cancelled', steps: [{ kind: 'review', state: 'ok' }, { kind: 'test', state: 'skipped' }], startedAt: 1000, finishedAt: 2000 });
    expect(pipelineView({ pipeline: 'not json' })).toBeNull();
    expect(pipelineView({ pipeline: null })).toBeNull();
  });

  it('validates the column setting', async () => {
    const t = setup({ homeBoard: HOME });
    const col = t.services.home.state().columns[0];
    expect(col.pipeline).toEqual([]);
    expect((await t.json<HomeBoard>('PATCH', `/api/home/columns/${col.id}`, { pipeline: ['test', 'review', 'test'] })).body.columns[0].pipeline).toEqual(['review', 'test']);
    expect((await t.json<HomeBoard>('PATCH', `/api/home/columns/${col.id}`, { name: 'Repo 2' })).body.columns[0].pipeline).toEqual(['review', 'test']);
    expect((await t.json('PATCH', `/api/home/columns/${col.id}`, { pipeline: ['deploy'] })).status).toBe(400);
    expect((await t.json('PATCH', `/api/home/columns/${col.id}`, { pipeline: 'review' })).status).toBe(400);
    expect((await t.json<HomeBoard>('PATCH', `/api/home/columns/${col.id}`, { pipeline: [] })).body.columns[0].pipeline).toEqual([]);
  });
});

describe('column pipeline waits only for its own checks', () => {
  it('a dev server in the background or a plain subtask does not hold the step, a wait of the skill does until its own notification', async () => {
    const t = await board(['review']);
    await turn(t, 'фича');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    await tick(5);
    await hook(t, 'UserPromptSubmit', { prompt: `/ag-review ${pipelineNote()}` });
    await hook(t, 'PostToolUse', { tool_name: 'Bash', tool_use_id: 'tu-dev', tool_input: { command: 'npm run dev', run_in_background: true } });
    await hook(t, 'PostToolUse', { tool_name: 'Bash', tool_use_id: 'tu-wait', tool_input: { command: 'bash ~/.claude/skills/ag-review/scripts/ag-review.sh wait /tmp/r 3600', run_in_background: true } });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'worker', cwd: '/work/repo', hook_event_name: 'SessionStart' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker' });
    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 'worker', cwd: '/work/repo', hook_event_name: 'UserPromptSubmit', prompt: 'подзадача' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'worker' });
    await hook(t, 'Stop', { last_assistant_message: 'Ревью запущено' });
    expect(await steps(t)).toBe('review:running');

    await hook(t, 'UserPromptSubmit', { prompt: '<task-notification>\n<task-id>d1</task-id>\n<tool-use-id>tu-dev</tool-use-id>\n</task-notification>' });
    await hook(t, 'Stop', { last_assistant_message: 'Дев-сервер упал' });
    expect(await steps(t)).toBe('review:running');

    await hook(t, 'UserPromptSubmit', { prompt: '<task-notification>\n<task-id>w1</task-id>\n<tool-use-id>tu-wait</tool-use-id>\n</task-notification>' });
    await hook(t, 'Stop', { last_assistant_message: 'Ревью завершено, замечаний нет' });
    expect(await steps(t)).toBe('review:done');
    expect(await card(t)).toMatchObject({ attention: 'answered', pipeline: { status: 'done' } });
  });

  it('a run whose reviewer still sends events is not swept as stale', async () => {
    const t = await board(['review']);
    await turn(t, 'фича');
    await hook(t, 'Stop', { last_assistant_message: 'Готово' });
    await tick(5);
    await hook(t, 'UserPromptSubmit', { prompt: `/ag-review ${pipelineNote()}` });
    await t.req('POST', '/api/hooks/SessionStart', { session_id: 'rev', cwd: '/work/repo', hook_event_name: 'SessionStart' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'review' });
    await t.req('POST', '/api/hooks/UserPromptSubmit', { session_id: 'rev', cwd: '/work/repo', hook_event_name: 'UserPromptSubmit', prompt: 'ревью' }, { 'X-Agc-Parent': 'p1', 'X-Agc-Role': 'review' });
    await hook(t, 'Stop', { last_assistant_message: 'Ревью запущено' });
    const later = Date.now() + PIPELINE_STALE_MS + 60_000;
    t.db.prepare(`UPDATE sessions SET last_event_at = ? WHERE id = 'rev'`).run(later - 1000);
    t.services.pipeline.sweep(later);
    expect((await card(t)).pipeline?.status).toBe('running');
    t.services.pipeline.sweep(later + PIPELINE_STALE_MS);
    expect((await card(t)).pipeline?.status).toBe('cancelled');
  });

  it('shows the configured check commands in the board state', async () => {
    expect(setup().services.home.state().checks).toEqual({ review: '/ag-review', test: '/ag-test' });
    const t = setup({ pipeline: { review: '/ag-review --both', test: '/ag-test --codex' } });
    expect((await t.json<HomeBoard>('GET', '/api/home')).body.checks).toEqual({ review: '/ag-review --both', test: '/ag-test --codex' });
  });
});
