import type { ChatPage, MessageOrigin } from '../../shared/types.js';
import type { DB } from './db.js';

/** How many of the latest messages with an origin a chat page is matched against. */
const ORIGIN_SCAN = 200;

const PASTED_TAG = /<\/?pasted_content(?:\s[^>]*)?>/g;

export function parseOrigin(raw: string | null): MessageOrigin | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<MessageOrigin>;
    if ((o.kind !== 'child' && o.kind !== 'parent' && o.kind !== 'handoff') || typeof o.sessionId !== 'string') return null;
    const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return { kind: o.kind, sessionId: o.sessionId, task: s(o.task), title: s(o.title), tab: s(o.tab) };
  } catch {
    return null;
  }
}

/**
 * Text for comparing a prompt from the transcript with the text the board typed. Claude Code can take the tail of
 * typed text for a paste and wrap it in `<pasted_content>` with line breaks, even in the middle of a word.
 */
function key(text: string): string {
  return text.replace(PASTED_TAG, '').replace(/\s+/g, '');
}

/**
 * Marks the prompts of a chat page that another session of the card sent through the board: such a prompt gets `from`
 * and the text exactly as it was sent, without the paste markup that the terminal added.
 */
export function markOrigins(db: DB, sessionId: string, page: ChatPage): ChatPage {
  if (!page.items.some((it) => it.kind === 'user' && !it.via)) return page;
  const rows = db
    .prepare('SELECT text, origin FROM messages WHERE session_id = ? AND origin IS NOT NULL AND delivered = 1 ORDER BY id DESC LIMIT ?')
    .all(sessionId, ORIGIN_SCAN) as { text: string; origin: string }[];
  if (!rows.length) return page;
  const byKey = new Map<string, { text: string; origin: MessageOrigin }>();
  for (const r of rows) {
    const origin = parseOrigin(r.origin);
    const k = key(r.text);
    if (origin && k && !byKey.has(k)) byKey.set(k, { text: r.text, origin });
  }
  for (const it of page.items) {
    if (it.kind !== 'user' || it.via) continue;
    const hit = byKey.get(key(it.text));
    if (!hit) continue;
    it.text = hit.text;
    it.from = hit.origin;
  }
  return page;
}
