import { mkdir, mkdtemp, writeFile, appendFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { setup } from '../test/helpers.js';
import { AgtermWatcher, parseTrees } from './agterm.js';
import { matchCodexProcesses } from './codex.js';
import { ChatLog, loadChatLog } from './chat.js';
import { listCodexSkills } from './slashcommands.js';
import { applyCommand, slashToken } from '../../shared/slash.js';

const snapshot = () => parseTrees([{ result: { tree: { workspaces: [{ sessions: [
  { id: 'TAB-A', name: 'codex work', cwd: '/work', foreground: ['codex'] },
  { id: 'TAB-B', name: 'codex work', cwd: '/work', foreground: ['codex'] },
] }] } } }]);
const event = (payload: object, sec = 1) => JSON.stringify({ type: 'event_msg', timestamp: new Date(sec * 1000).toISOString(), payload }) + '\n';
const item = (item: object) => event({ type: 'item_completed', item });

describe('Codex cards', () => {
  it('keeps the transcript and preview through a missing poll, tab closure and a different thread in the same pane', async () => {
    const t = setup();
    const { sessions, cards } = t.services;
    const snap = snapshot();
    const pane = snap.panes[0];
    const id = 'agterm:TAB-A:left';
    const now = Date.now();
    const turn = { ...new ChatLog().turn, firstPrompt: 'Поменяй модель', prompt: 'Поменяй модель', promptAt: now };
    const thread = { path: '/first.jsonl', name: 'Модель по умолчанию', turn };
    pane.thread = thread;
    await sessions.syncAgterm(snap, now);
    expect(cards.card(id)).toMatchObject({ title: thread.name, summary: turn.prompt, summarySource: null });
    delete pane.thread;
    await sessions.syncAgterm(snap, now + 1);
    expect(sessions.row(id)).toMatchObject({ transcript_path: thread.path, session_title: thread.name });
    pane.thread = { path: '/second.jsonl', name: 'Другая задача', turn: { ...turn, prompt: 'Исправь тест' } };
    await sessions.syncAgterm(snap, now + 2);
    expect(cards.card(id)).toMatchObject({ activity: 'ended', title: thread.name, endedAt: now + 2, canMessage: false });
    const other = (await cards.list(false)).find((c) => c.title === 'Другая задача')!;
    expect(other.summary).toBe('Исправь тест');
    await sessions.syncAgterm(parseTrees([]), now + 3);
    await sessions.syncAgterm(parseTrees([]), now + 4);
    expect(cards.card(other.id)).toMatchObject({ activity: 'ended', endedAt: now + 3 });
    expect((await cards.list(false)).map((c) => c.id)).toEqual([other.id, id]);
    expect(await cards.list(false, now + 26 * 3600_000)).toEqual([]);
    expect(await cards.list(true, now + 26 * 3600_000)).toHaveLength(2);
    cards.hide(id, { hidden: true });
    snap.panes = [snap.panes[1]];
    snap.panes[0].thread = thread;
    await sessions.syncAgterm(snap, now + 5);
    expect(cards.card(id)).toMatchObject({ hidden: false, activity: 'idle', endedAt: null, agtermSessionId: 'TAB-B' });
    expect(await cards.list(true)).toHaveLength(2);
  });

  it('summarizes public Codex messages, keeps unread replies and preserves the closed card and chat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-'));
    try {
      const path = join(dir, 'rollout.jsonl');
      const prompt = 'Выбери модель по умолчанию';
      const answer = 'Выбрана модель A';
      await writeFile(path, event({ type: 'task_started' }) +
        item({ type: 'UserMessage', content: [{ type: 'text', text: prompt }] }) +
        item({ type: 'Reasoning', raw_content: 'secret' }) +
        item({ type: 'CommandExecution', aggregated_output: 'secret' }) +
        item({ type: 'AgentMessage', content: [{ type: 'Text', text: 'Проверяю список' }] }) +
        event({ type: 'task_complete', last_agent_message: answer }, 2));
      const result = { title: 'Модель A по умолчанию', summary: 'Модель обновлена', done: true, emoji: '⚙️' };
      const run = vi.fn(async (_prompt: string, _model: string) => JSON.stringify(result));
      const t = setup({ summarizer: { runner: { run }, minIntervalMs: 0 } });
      const { sessions, cards, summarizer } = t.services;
      const snap = snapshot();
      const pane = snap.panes[0];
      const id = 'agterm:TAB-A:left';
      pane.thread = { path, name: 'Поменяй', turn: { ...(await loadChatLog(path)).turn } };
      await sessions.syncAgterm(snap);
      expect(cards.card(id).summary).toBe(answer);
      await summarizer.idle();
      expect(run.mock.calls[0][1]).toBe('codex');
      expect(run.mock.calls[0][0]).toContain(prompt);
      expect(run.mock.calls[0][0]).toContain('[агент] Проверяю список');
      expect(run.mock.calls[0][0]).toContain(answer);
      expect(run.mock.calls[0][0]).not.toContain('secret');
      expect(cards.card(id)).toMatchObject({ title: result.title, summary: result.summary, stage: 'done', attention: 'answered' });
      await sessions.syncAgterm(snap);
      cards.rename(id, { title: 'Моя модель' });
      await sessions.syncAgterm(parseTrees([]));
      await summarizer.idle();
      expect(run).toHaveBeenCalledTimes(1);
      expect(await cards.detail(id)).toMatchObject({ chat: true, activity: 'ended', title: 'Моя модель', summary: result.summary });
      expect((await t.json('GET', '/api/sessions/' + id + '/chat')).body.items[0].text).toBe(prompt);
      run.mockResolvedValueOnce(JSON.stringify({ result: 'Настройка модели Codex' }));
      const renamed = await t.json('POST', '/api/cards/' + id + '/magic-title');
      expect(renamed.body.title).toBe('Настройка модели Codex');
      expect(run).toHaveBeenLastCalledWith(expect.stringContaining('Придумай новое'), 'codex');
      expect(t.agterm.sent).toEqual([]);
      pane.thread.turn = { ...pane.thread.turn, active: true, promptAt: 3000, prompt: 'Доработай' };
      await sessions.syncAgterm(snap);
      expect(cards.card(id)).toMatchObject({ title: 'Настройка модели Codex', stage: 'working', activity: 'running' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('binds a foreground process to its pane, excluding other prompts, background jobs and retaining distinct rollout candidates', () => {
    const panes = snapshot().panes;
    const a = '/codex/sessions/2026/rollout-a-01234567-89ab-cdef-0123-456789abcdef.jsonl';
    const b = a.replace('rollout-a', 'rollout-b');
    const argv = 'codex -- AGTERM_SESSION_ID=TAB-B AGTERM_PANE=left';
    const files = `p5\nn${a}\np6\nn${b}`;
    const ps = `5 5 5 ${argv} AGTERM_SESSION_ID=TAB-A AGTERM_PANE=left\n6 6 9 codex AGTERM_SESSION_ID=TAB-B AGTERM_PANE=left`;
    const commands = `5 ${argv}\n6 codex`;
    const match = (f: string) => [...matchCodexProcesses(panes, f, ps, commands, '/codex')];
    expect(match(files)).toEqual([[panes[0], new Set([a])]]);
    expect(match(files + '\np5\nn' + b)).toEqual([[panes[0], new Set([a, b])]]);
  });

  it('updates the same card on start, stop and acknowledgement and serves only public chat items', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-'));
    try {
      const path = join(dir, 'rollout.jsonl');
      const snap = snapshot();
      const pane = snap.panes[0];
      const t = setup();
      t.agterm.tabs.set(pane.sessionId, pane.tabName);
      const id = 'agterm:TAB-A:left';
      const card = async () => (await t.json('GET', '/api/cards/' + id)).body;
      const sync = async () => {
        pane.thread = { path, name: 'Проверка', turn: { ...(await loadChatLog(path)).turn } };
        await t.services.sessions.syncAgterm(snap);
      };
      await writeFile(path, event({ type: 'task_started' }) +
        item({ type: 'UserMessage', content: [{ type: 'text', text: '$ag-review' }] }) +
        item({ type: 'AgentMessage', phase: 'commentary', content: [{ type: 'Text', text: 'Проверяю' }] }) +
        item({ type: 'Reasoning', raw_content: 'hidden' }) +
        item({ type: 'CommandExecution', aggregated_output: 'raw output' }));
      await sync();
      expect(await card()).toMatchObject({ chat: true, title: 'Проверка', summary: 'Проверяю', busy: true, stage: 'review' });
      const answer = 'Отправить текст в релизы?';
      pane.status = 'blocked';
      pane.statusAt = 3999;
      await appendFile(path, item({ type: 'AgentMessage', content: [{ type: 'Text', text: answer }] }) + event({ type: 'task_complete', last_agent_message: answer }, 4));
      await sync();
      expect(await card()).toMatchObject({ busy: false, summary: answer, attention: 'answered', lastMessage: { text: answer } });
      const chat = (await t.json('GET', '/api/sessions/' + id + '/chat')).body;
      expect(chat.items.map((i: { kind: string }) => i.kind)).toEqual(['user', 'assistant', 'tools', 'assistant']);
      expect(JSON.stringify(chat)).not.toMatch(/hidden|raw output/);
      const send = vi.spyOn(t.agterm, 'send');
      const sent = await t.json('POST', '/api/cards/' + id + '/action', { action: 'review', agents: 'claude' });
      expect(sent.body.text).toBe('$ag-review --claude --raw');
      expect(send).toHaveBeenCalledWith(pane.sessionId, 'left', sent.body.text, {
        bracketedPaste: true,
        codexTranscript: expect.any(Function),
      });
      await t.json('POST', '/api/cards/' + id + '/seen');
      await sync();
      expect(await card()).toMatchObject({ activity: 'idle' });
      pane.statusAt = 4500;
      await sync();
      expect(await card()).toMatchObject({ activity: 'attention', attention: 'blocked' });
      pane.status = 'active';
      await appendFile(path, event({ type: 'task_started' }, 5));
      await sync();
      expect(await card()).toMatchObject({ busy: true, stage: 'working' });
      pane.status = 'blocked';
      await sync();
      expect(await card()).toMatchObject({ activity: 'attention', attention: 'blocked' });
      await appendFile(path, event({ type: 'task_complete', last_agent_message: '## Готово\n\nПроверил **6.3**' }, 6));
      await t.services.sessions.syncAgterm(parseTrees([]));
      expect(await card()).toMatchObject({ activity: 'ended', summary: 'Готово. Проверил 6.3', lastMessage: { at: 6000 } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('completes Codex skills with a dollar sign in the first word', async () => {
    const home = await mkdtemp(join(tmpdir(), 'agc-skills-'));
    try {
      const dir = join(home, '.agents/skills/ag-review');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'SKILL.md'), '---\nname: ag-review\ndescription: Review\n---');
      expect((await listCodexSkills(home, [])).map((s) => s.name)).toEqual(['ag-review']);
      const text = '$ag fix';
      expect(applyCommand(text, slashToken(text, 3, '$')!, 'ag-review').text).toBe('$ag-review fix');
      expect(slashToken('/ag', 3, '$')).toBeNull();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('presses Enter again for a visible Codex draft and waits for a new receipt', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agc-codex-send-'));
    try {
      const bin = join(dir, 'agtermctl');
      const log = join(dir, 'rollout.jsonl');
      const calls = join(dir, 'calls');
      const prompt = 'сделай скриншоты до и после';
      const receipt = { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: prompt }] } };
      await writeFile(log, event(receipt));
      await writeFile(bin, `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const calls = ${JSON.stringify(calls)};
if (process.argv[3] === 'text') {
  console.log(existsSync(calls) ? '› ' + ${JSON.stringify(prompt)} : '› Ask Codex to do anything');
} else if (process.argv.includes('--stdin')) {
  readFileSync(0);
  appendFileSync(calls, 'paste\\n');
} else {
  appendFileSync(calls, 'enter\\n');
  if (readFileSync(calls, 'utf8') === 'paste\\nenter\\nenter\\n') {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({
      timestamp: new Date().toISOString(), type: 'event_msg', payload: ${JSON.stringify(receipt)},
    }) + '\\n');
  }
}
`, { mode: 0o700 });
      const watcher = new AgtermWatcher({ bin, onSnapshot() {} });
      await watcher.send('TAB-A', 'left', prompt, { bracketedPaste: true, codexTranscript: () => log });
      expect(await readFile(calls, 'utf8')).toBe('paste\nenter\nenter\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
