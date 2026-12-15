import type { Card } from './types.js';

const RECENT_CARD_MS = 24 * 60 * 60 * 1000;

export function onDefaultBoard(card: Card, now: number): boolean {
  if (card.hidden) return false;
  if (card.pinnedAt != null || (card.activity !== 'ended' && card.tabOpen)) return true;
  if (card.activity === 'ended' || card.stage === 'done') return card.lastEventAt >= now - RECENT_CARD_MS;
  return true;
}
