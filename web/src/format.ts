import { locale, t } from './i18n.ts';
import type { Activity, AttentionReason, Card, ChildRole, PipelineKind, PipelineStepState, Stage } from '../../shared/types.ts';

export { plural } from './i18n.ts';

export function relTime(ts: number, now: number): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 10) return t('сейчас');
  if (sec < 60) return t('{n} с', { n: sec });
  const min = Math.floor(sec / 60);
  if (min < 60) return t('{n} мин', { n: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('{n} ч', { n: h });
  return t('{n} д', { n: Math.floor(h / 24) });
}

export function ago(ts: number, now: number): string {
  const r = relTime(ts, now);
  return r === t('сейчас') ? r : t('{time} назад', { time: r });
}

export function clock(ts: number | string | null): string {
  if (ts === null) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === new Date().toDateString();
  const hm = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return hm;
  return `${d.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} ${hm}`;
}

export function shortPath(path: string | null): string {
  if (!path) return '';
  return path.replace(/^\/Users\/[^/]+/, '~');
}

export type ColumnKey = 'attention' | Stage | 'background';

export const COLUMNS: { key: ColumnKey; label: string }[] = [
  { key: 'attention', label: t('Ждет тебя') },
  { key: 'planning', label: t('Планирование') },
  { key: 'working', label: t('В работе') },
  { key: 'testing', label: t('Тест') },
  { key: 'review', label: t('Ревью') },
  { key: 'done', label: t('Готово') },
  { key: 'background', label: t('В фоне') },
];

export const BACKGROUND_AFTER_MS = 15 * 60 * 1000;
export const DONE_BACKGROUND_AFTER_MS = 60 * 60 * 1000;

export const STAGE_LABEL: Record<Stage, string> = {
  planning: t('планирование'),
  working: t('в работе'),
  testing: t('тест'),
  review: t('ревью'),
  done: t('готово'),
};

export const STAGE_SOURCE_LABEL: Record<Card['stageSource'], string> = {
  auto: t('по хукам'),
  agent: t('выставил агент'),
  summary: t('по автосаммари'),
  child: t('по служебному агенту'),
};

export const ACTIVITY_LABEL: Record<Activity, string> = {
  attention: t('ждет тебя'),
  running: t('в работе'),
  idle: t('стоит'),
  ended: t('завершен'),
};

export const ATTENTION_LABEL: Record<AttentionReason, string> = {
  question: t('вопрос'),
  plan: t('план на согласование'),
  permission: t('разрешение'),
  blocked: t('заблокирован'),
  vote: t('голосование'),
  answered: t('ответил'),
};

const ROLE_LABEL: Record<ChildRole, string> = {
  testing: t('тест'),
  review: t('ревью'),
  worker: t('исполнитель'),
};

export function rolesLabel(roles: ChildRole[]): string {
  const counts = new Map<ChildRole, number>();
  for (const r of roles) counts.set(r, (counts.get(r) || 0) + 1);
  return [...counts.entries()].map(([r, n]) => (n > 1 ? `${ROLE_LABEL[r]} x${n}` : ROLE_LABEL[r])).join(', ');
}

export function columnOf(card: Card, now: number): ColumnKey {
  if (card.activity === 'attention') return 'attention';
  if (card.stage === 'done') return now - card.lastEventAt >= DONE_BACKGROUND_AFTER_MS ? 'background' : 'done';
  if (card.activity === 'running') return card.stage;
  if (card.activity === 'ended' || card.id.startsWith('agterm:')) return 'background';
  return now - card.lastEventAt >= BACKGROUND_AFTER_MS ? 'background' : card.stage;
}

const DAY = 24 * 60 * 60 * 1000;

export function onDefaultBoard(card: Card, now: number): boolean {
  if (card.hidden) return false;
  if (card.pinnedAt != null) return true;
  if (card.activity === 'ended' || card.stage === 'done') return card.lastEventAt >= now - DAY;
  return true;
}

export const NO_REPO = t('без репо');

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export function contextTone(n: number | null): string {
  if (n == null) return '';
  return n >= 400_000 ? 'ctx-high' : n >= 150_000 ? 'ctx-warn' : '';
}

export function repoOf(card: Card): string {
  return card.projectName || NO_REPO;
}

export const SILENT_MS = 10 * 60 * 1000;

export function silentFor(card: Card, now: number): number | null {
  if (!card.busy || card.compacting) return null;
  const ms = now - card.lastEventAt;
  return ms >= SILENT_MS ? ms : null;
}

export const PIPELINE_LABEL: Record<PipelineKind, string> = { review: t('ревью'), test: t('тест') };

export const PIPELINE_STATE_LABEL: Record<PipelineStepState, string> = {
  pending: t('в очереди'),
  running: t('идет'),
  ok: t('ок'),
  fail: t('есть проблемы'),
  done: t('закончено, итог в ответе агента'),
  skipped: t('пропущено'),
};

export const PIPELINE_MARK: Record<PipelineStepState, string> = { pending: '·', running: '', ok: '✓', fail: '✗', done: '✓', skipped: '–' };

export function pipelineShown(card: Card): boolean {
  const p = card.pipeline;
  if (!p) return false;
  if (p.status === 'running') return true;
  return p.finishedAt != null && (card.promptAt ?? 0) <= p.finishedAt && p.steps.some((s) => s.state !== 'skipped');
}

export function dayStart(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function hm(ts: number): string {
  return new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}
