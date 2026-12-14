import type { ReviewComment } from '../../../shared/types.ts';

const STORE_KEY = 'agc:review:';

export interface Draft {
  note: string;
  comments: Record<string, ReviewComment>;
}

export const EMPTY: Draft = { note: '', comments: {} };

export function keyOf(path: string, side: 'old' | 'new', line: number | null): string {
  return `${path}\n${side}\n${line ?? ''}`;
}

export function readDraft(id: string): Draft {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY + id) ?? 'null') as Draft | null;
    return raw && typeof raw === 'object' && raw.comments && typeof raw.comments === 'object' ? { note: typeof raw.note === 'string' ? raw.note : '', comments: raw.comments } : EMPTY;
  } catch {
    return EMPTY;
  }
}

export function writeDraft(id: string, draft: Draft) {
  try {
    if (draft.note.trim() || Object.keys(draft.comments).length) localStorage.setItem(STORE_KEY + id, JSON.stringify(draft));
    else localStorage.removeItem(STORE_KEY + id);
  } catch {
    return;
  }
}
