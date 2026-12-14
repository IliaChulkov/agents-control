import { autoColumn } from './home.js';
import type { HomeColumn } from './types.js';

export type KbState = 'none' | 'pending' | 'done' | 'stale';

export interface KbFields {
  kbRequestedAt: number | null;
  kbUpdatedAt: number | null;
  promptAt: number | null;
  activity: string;
}

export const KB_PENDING_MS = 30 * 60_000;

interface KbRow {
  kb_requested_at: number | null;
  kb_updated_at: number | null;
}

function pending(requestedAt: number | null, updatedAt: number | null): requestedAt is number {
  return requestedAt != null && (updatedAt == null || updatedAt < requestedAt);
}

export function kbState(c: KbFields, now: number): KbState {
  if (pending(c.kbRequestedAt, c.kbUpdatedAt) && c.activity !== 'ended' && now - c.kbRequestedAt < KB_PENDING_MS) return 'pending';
  if (c.kbUpdatedAt == null) return 'none';
  return c.promptAt != null && c.promptAt > c.kbUpdatedAt ? 'stale' : 'done';
}

export function kbTurnDone(row: KbRow, turnStartedAt: number | null): boolean {
  return pending(row.kb_requested_at, row.kb_updated_at) && turnStartedAt != null && turnStartedAt >= row.kb_requested_at;
}

export function kbTurnAbandoned(row: KbRow & { last_prompt_at: number | null }): boolean {
  return kbTurnDone(row, row.last_prompt_at);
}

interface HomeLinks {
  columns: Pick<HomeColumn, 'id' | 'name' | 'match' | 'fallback'>[];
  cards: Record<string, number>;
  /** Names of the columns whose sessions must update the KB before the tab closes (`home.kbColumns` in config.json). */
  kbColumns?: string[];
}

interface KbCloseCard {
  id: string;
  kbRequestedAt: number | null;
  projectPath: string | null;
  cwd: string;
}

/** True when closing the tab of the card needs a confirm: the card sits in a column listed in `home.kbColumns` (put there by hand, else by its folder) and nobody pressed the "update the knowledge base" button. */
export function kbCloseNeedsConfirm(card: KbCloseCard, home: HomeLinks | null): boolean {
  if (card.kbRequestedAt != null || !home) return false;
  const columnId = home.cards[card.id] ?? autoColumn(card, home.columns);
  const column = columnId == null ? undefined : home.columns.find((c) => c.id === columnId);
  const name = column?.name.trim().toLowerCase();
  return !!name && (home.kbColumns ?? []).some((c) => c.trim().toLowerCase() === name);
}
