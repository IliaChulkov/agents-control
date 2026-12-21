import type { BoardGit, Card, CardTask } from './types.js';

const RECENT_CARD_MS = 24 * 60 * 60 * 1000;

export function onDefaultBoard(card: Card, now: number): boolean {
  if (card.hidden) return false;
  if (card.pinnedAt != null || (card.activity !== 'ended' && card.tabOpen)) return true;
  if (card.activity === 'ended' || card.stage === 'done') return card.lastEventAt >= now - RECENT_CARD_MS;
  return true;
}

export function countUnmerged(tasks: CardTask[], git: BoardGit | null, target: string | null): number {
  if (!git) return 0;
  const branches = new Set<string>();
  for (const { branch } of tasks) {
    if (branch && branch !== target && git.branches[branch]?.merged === false) branches.add(branch);
  }
  return branches.size;
}
