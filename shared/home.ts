import type { HomeColumn } from './types.js';

export function projectsAtStart(start?: unknown): boolean {
  return start !== false;
}

function matches(path: string, folder: string): boolean {
  if (!folder.endsWith('/*')) return path === folder;
  const root = folder.slice(0, -2);
  return path === root || path.startsWith(`${root}/`);
}

export function autoColumn(card: { projectPath: string | null; cwd: string }, columns: Pick<HomeColumn, 'id' | 'match' | 'fallback'>[]): number | null {
  const path = card.projectPath ?? card.cwd;
  const hit = path ? (columns.find((c) => c.match.some((m) => !m.endsWith('/*') && matches(path, m))) ?? columns.find((c) => c.match.some((m) => matches(path, m)))) : undefined;
  return hit?.id ?? columns.find((c) => c.fallback)?.id ?? null;
}
