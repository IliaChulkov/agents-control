import { stat } from 'node:fs/promises';
import type { CardTask, SubtaskBrief, SubtaskResult } from '../../shared/types.js';
import type { Cards, CardRow } from './cards.js';
import type { DB } from './db.js';
import { badRequest, conflict } from './errors.js';
import { readAutoRun } from './autoRun.js';
import type { Launcher } from './launch.js';
import type { Summarizer } from './summarizer.js';
import type { Tasks } from './tasks.js';
import type { Uploads } from './uploads.js';
import { t } from '../../shared/i18n.js';

const TITLE_MAX = 120;
const TASK_MAX = 4000;
const CONTEXT_MAX = 4000;
const BRIEF_TTL_MS = 15 * 60_000;

interface CachedBrief {
  context: string;
  size: number | null;
  at: number;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export function fallbackBrief(title: string, summary: string | null, lastMessage: string | null): string {
  const parts = [t('- задача: {title}', { title })];
  if (summary) parts.push(t('- статус: {summary}', { summary }));
  if (lastMessage) parts.push(t('- последний ответ агента: {message}', { message: lastMessage.replace(/\s+/g, ' ').slice(0, 600) }));
  return parts.join('\n');
}

export type SubtaskKind = 'task' | 'question';

/** `style` - the user installed the optional style rules: the prompt also asks for UI screenshots and the writing style. */
export function subtaskPrompt(input: { parentTitle: string; extId: string; title: string; task: string | null; context: string | null; images?: string[]; review?: boolean; kind?: SubtaskKind; style?: boolean }): string {
  if (input.kind === 'question') return questionPrompt(input);
  const lines = [t('Ты исполнитель подзадачи {id} родительской задачи "{parent}". Родительский агент работает в соседней вкладке, этот диалог он не видит.', { id: input.extId, parent: input.parentTitle })];
  lines.push(
    '',
    t('Вопросы по задаче задавай родителю, а не пользователю и не через AskUserQuestion: ~/.agents-control/bin/agc ask-parent "<вопрос>" [--option "<вариант>"]... После этого закончи ход и жди: ответ придет новым сообщением. Родитель ответит сам или передаст вопрос пользователю.'),
  );
  if (input.context) lines.push('', t('Контекст родительской задачи:'), input.context);
  lines.push('', t('Подзадача {id}: {title}', { id: input.extId, title: input.title }));
  if (input.task) lines.push(input.task);
  if (input.images?.length) lines.push('', t('Скриншоты от пользователя, открой и посмотри их перед работой:'), ...input.images.map((p) => `- ${p}`));
  if (input.review) {
    lines.push('', t('Ревью включено. Когда основная работа сделана, НЕ отмечай подзадачу готовой сразу: запусти скилл `/ag-review --raw` в этой вкладке, проверь замечания, исправь реальные баги тут же и только потом отметь подзадачу.'));
  }
  if (input.style) lines.push('', t('Если правишь UI: до правки сохрани PNG доступным браузерным инструментом, например Chrome DevTools MCP (take_screenshot с filePath) или Claude in Chrome (save_to_disk). Прикрепи его командой ~/.agents-control/bin/agc shot add <png> --before --label "<экран>". После правки сними тот же экран и прикрепи с --after и тем же --label.'));
  if (input.style) lines.push('', t('Пользователю пиши на УТР (упрощенный технический русский): короткие простые предложения, действительный залог, без канцелярита. Если упоминаешь тред, PR, задачу или документ и знаешь URL, дай ссылку [текст](https://...).'));
  lines.push('', t('Когда закончишь, отметь подзадачу: ~/.agents-control/bin/agc task set {id} --state done (если застрял: --state blocked --note "что мешает")', { id: input.extId }));
  return lines.join('\n');
}

function questionPrompt(input: { parentTitle: string; extId: string; title: string; task: string | null; context: string | null; images?: string[]; style?: boolean }): string {
  const lines = [t('Пользователь задает вопрос {id} по задаче "{parent}". Родительский агент работает в соседней вкладке, этот диалог он не видит.', { id: input.extId, parent: input.parentTitle })];
  if (input.context) lines.push('', t('Контекст родительской задачи:'), input.context);
  lines.push('', t('Вопрос {id}: {title}', { id: input.extId, title: input.title }));
  if (input.task) lines.push(input.task);
  if (input.images?.length) lines.push('', t('Скриншоты от пользователя, открой и посмотри их перед ответом:'), ...input.images.map((p) => `- ${p}`));
  lines.push(
    '',
    t('Это вопрос, а не задача: разберись (читай код, логи, документацию, запускай команды только на чтение) и ответь в этом диалоге. Файлы не меняй, ничего не коммить и не запускай, пока пользователь сам не попросит.'),
    '',
    ...(input.style ? [t('Пользователю пиши на УТР (упрощенный технический русский): короткие простые предложения, действительный залог, без канцелярита. Если упоминаешь тред, PR, задачу или документ и знаешь URL, дай ссылку [текст](https://...).'), ''] : []),
    t('Когда ответишь, отметь вопрос: ~/.agents-control/bin/agc task set {id} --state done --note "ответ в 1-2 предложениях". Вкладка останется открытой, пользователь может переспросить.', { id: input.extId }),
  );
  return lines.join('\n');
}

export interface SubtasksOptions {
  db: DB;
  cards: Cards;
  tasks: Tasks;
  launcher: Launcher;
  summarizer: Summarizer;
  uploads?: Uploads;
  /** True when the user installed the optional style rules (`rules.style` of config.json). Asked on each new subtask. */
  styleRules?: () => boolean;
}

export class Subtasks {
  private readonly briefs = new Map<string, CachedBrief>();
  private readonly pending = new Map<string, Promise<SubtaskBrief>>();

  constructor(private readonly opts: SubtasksOptions) {}

  private root(id: string): CardRow {
    return this.opts.cards.requireRow(id);
  }

  async brief(id: string, fresh = false, now = Date.now()): Promise<SubtaskBrief> {
    const row = this.root(id);
    const size = row.transcript_path ? await stat(row.transcript_path).then((s) => s.size).catch(() => null) : null;
    const cached = this.briefs.get(row.id);
    if (!fresh && cached && (cached.size === size || now - cached.at < BRIEF_TTL_MS)) return { context: cached.context, source: 'summary', cachedAt: cached.at };
    const inflight = this.pending.get(row.id);
    if (inflight) return inflight;
    const job = this.generate(row, size, now).finally(() => this.pending.delete(row.id));
    this.pending.set(row.id, job);
    return job;
  }

  private async generate(row: CardRow, size: number | null, now: number): Promise<SubtaskBrief> {
    const title = this.opts.cards.titleOf(row).title;
    const generated = await this.opts.summarizer.brief(row, title);
    if (generated) {
      this.briefs.set(row.id, { context: generated, size, at: now });
      return { context: generated, source: 'summary', cachedAt: null };
    }
    return { context: fallbackBrief(title, row.summary, row.last_message), source: 'fallback', cachedAt: null };
  }

  nextExtId(cardId: string): string {
    const rows = this.opts.db.prepare(`SELECT ext_id FROM tasks WHERE session_id = ? AND ext_id LIKE 'M%'`).all(cardId) as { ext_id: string }[];
    let max = 0;
    for (const r of rows) {
      const m = /^M(\d+)$/.exec(r.ext_id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `M${max + 1}`;
  }

  private creating = new Map<string, Promise<unknown>>();

  create(id: string, body: unknown): Promise<SubtaskResult> {
    const prev = this.creating.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.createNow(id, body));
    this.creating.set(id, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.creating.get(id) === next) this.creating.delete(id);
      });
    return next;
  }

  private async createNow(id: string, body: unknown): Promise<SubtaskResult> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('body must be an object');
    const b = body as Record<string, unknown>;
    const row = this.root(id);
    const title = str(b.title);
    if (!title) throw badRequest('title is required');
    if (title.length > TITLE_MAX) throw badRequest(`title is longer than ${TITLE_MAX}`);
    const task = str(b.task);
    if (task && task.length > TASK_MAX) throw badRequest(`task is longer than ${TASK_MAX}`);
    const context = str(b.context);
    if (context && context.length > CONTEXT_MAX) throw badRequest(`context is longer than ${CONTEXT_MAX}`);
    if (!row.cwd) throw conflict('card has no directory');
    if (row.project_id == null) throw conflict('card has no project');
    if (b.kind != null && b.kind !== 'task' && b.kind !== 'question') throw badRequest('kind must be task or question');
    const kind: SubtaskKind = b.kind === 'question' ? 'question' : 'task';
    if (b.autoclose != null && typeof b.autoclose !== 'boolean') throw badRequest('autoclose must be a boolean');
    if (kind === 'question' && b.autoclose === true) throw badRequest('autoclose is not available for questions');
    const autoclose = kind === 'task' && b.autoclose !== false;
    if (b.review != null && typeof b.review !== 'boolean') throw badRequest('review must be a boolean');
    const autoRun = readAutoRun(b.autoRun);
    if (autoRun && kind === 'question') throw badRequest('autoRun is not available for questions');
    const review = b.review === true && !autoRun;
    if (review && kind === 'question') throw badRequest('review is not available for questions');
    if (review && b.agent !== 'claude') throw badRequest('review is only available for claude agents');
    const images = this.opts.uploads?.resolve(b.images) ?? [];
    const extId = this.nextExtId(row.id);
    const parentTitle = this.opts.cards.titleOf(row).title;
    const prompt = subtaskPrompt({ parentTitle, extId, title, task, context, images: images.map((i) => i.path), review, kind, style: this.opts.styleRules?.() === true });
    const launched = await this.opts.launcher.start(
      { cwd: row.cwd, agent: b.agent, model: b.model, effort: b.effort, name: `${extId} ${title}`.slice(0, 40), prompt, autoRun },
      { env: { AGC_PARENT_SESSION: row.id, AGC_ROLE: 'worker', AGC_TASK: extId }, register: true, after: row.agterm_session_id },
    );
    const [created] = this.opts.tasks.upsertMany(row.id, row.project_id, [
      { extId, title, note: task, state: 'in_progress', agent: kind === 'question' ? t('{agent}, вопрос, вкладка {tab}', { agent: launched.agent, tab: launched.name }) : t('{agent}, вкладка {tab}', { agent: launched.agent, tab: launched.name }), autoclose, agtermSessionId: launched.agtermSessionId },
    ]);
    const cardTask: CardTask = { ...created, liveChildren: 0 };
    return { task: cardTask, launch: launched };
  }
}
