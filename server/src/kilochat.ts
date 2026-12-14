import Database from 'better-sqlite3';
import type { ChatItem, ChatPage } from '../../shared/types.js';
import type { DB } from './db.js';
import { t } from '../../shared/i18n.js';

const SLACK_MS = 30_000;
const FROM_MAX = 400;

type KiloDb = InstanceType<typeof Database>;

interface Sibling {
  id: string;
  started_at: number;
  ended_at: number | null;
}

interface PartRow {
  message: string;
  data: string;
  at: number;
}

type Draft = ChatItem extends infer T ? (T extends unknown ? Omit<T, 'i'> : never) : never;

function json(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function kiloItems(rows: PartRow[]): ChatItem[] {
  const items: ChatItem[] = [];
  const push = (d: Draft) => items.push({ ...d, i: items.length } as ChatItem);
  for (const row of rows) {
    const m = json(row.message);
    const p = json(row.data);
    const ts = new Date(row.at).toISOString();
    if (p.type === 'compaction') {
      if (items.at(-1)?.kind !== 'note') push({ kind: 'note', text: t('Контекст сжат'), ts });
      continue;
    }
    // the summary kilo writes when it compacts the context is for the model, not for the chat
    if (m.summary === true || m.agent === 'compaction') continue;
    if (p.type === 'text' && typeof p.text === 'string' && !p.synthetic && !p.ignored) {
      const text = p.text.trim();
      if (!text) continue;
      const last = items.at(-1);
      if (m.role === 'user') {
        if (last?.kind === 'user') last.text = `${last.text}\n\n${text}`;
        else push({ kind: 'user', text, ts });
      } else if (last?.kind === 'assistant') last.text = `${last.text}\n\n${text}`;
      else push({ kind: 'assistant', text, ts });
    } else if (p.type === 'tool' && typeof p.tool === 'string') {
      const last = items.at(-1);
      if (last?.kind === 'tools') {
        const hit = last.tools.find((t) => t.name === p.tool);
        if (hit) hit.count++;
        else last.tools.push({ name: p.tool, count: 1 });
      } else push({ kind: 'tools', ts, tools: [{ name: p.tool, count: 1 }] });
    }
  }
  return items;
}

/**
 * Reads kilo sessions from kilo's own sqlite store (read-only). Kilo has no hooks, so a kilo card
 * (an agterm pane running kilo) is matched to a kilo session by directory and time: kilo cards
 * with the same cwd are taken in start order and each gets the earliest free top-level session
 * created after it started (minus a slack for the agterm poll delay) and before it ended.
 */
export class KiloChat {
  private kdb: KiloDb | null = null;

  constructor(
    private readonly db: DB,
    private readonly path: string,
    readonly enabled = true,
  ) {}

  private open(): KiloDb | null {
    if (this.kdb) return this.kdb;
    try {
      this.kdb = new Database(this.path, { readonly: true, fileMustExist: true });
    } catch {
      this.kdb = null;
    }
    return this.kdb;
  }

  private query<T>(fn: (k: KiloDb) => T, fallback: T): T {
    const k = this.open();
    if (!k) return fallback;
    try {
      return fn(k);
    } catch {
      try {
        k.close();
      } catch {
        /* already closed */
      }
      this.kdb = null;
      return fallback;
    }
  }

  sessionFor(row: { id: string; cwd: string }): string | null {
    if (!this.enabled || !row.cwd) return null;
    const siblings = this.db
      .prepare(`SELECT id, started_at, ended_at FROM sessions WHERE agent = 'kilo' AND cwd = ? ORDER BY started_at, id`)
      .all(row.cwd) as Sibling[];
    if (!siblings.some((s) => s.id === row.id)) return null;
    const since = siblings[0].started_at - SLACK_MS;
    const sessions = this.query(
      (k) =>
        k
          .prepare(`SELECT id, time_created AS at FROM session WHERE directory = ? AND parent_id IS NULL AND time_created >= ? ORDER BY time_created, id`)
          .all(row.cwd, since) as { id: string; at: number }[],
      [],
    );
    const used = new Set<string>();
    for (const s of siblings) {
      const hit = sessions.find((x) => !used.has(x.id) && x.at >= s.started_at - SLACK_MS && (s.ended_at == null || x.at <= s.ended_at));
      if (s.id === row.id) return hit?.id ?? null;
      if (hit) used.add(hit.id);
    }
    return null;
  }

  read(row: { id: string; cwd: string }, query: { before?: number; from?: number; limit?: number }): ChatPage {
    const sid = this.sessionFor(row);
    if (!sid) return { items: [], total: 0 };
    const rows = this.query(
      (k) =>
        k
          .prepare(
            `SELECT m.data AS message, p.data AS data, p.time_created AS at
             FROM part p JOIN message m ON m.id = p.message_id
             WHERE p.session_id = ? ORDER BY m.time_created, m.id, p.id`,
          )
          .all(sid) as PartRow[],
      [],
    );
    const items = kiloItems(rows);
    const total = items.length;
    if (query.from != null) return { items: items.slice(Math.max(0, query.from, total - FROM_MAX)), total };
    const limit = Math.max(1, Math.min(query.limit ?? 60, 300));
    const end = Math.min(total, Math.max(0, query.before ?? total));
    return { items: items.slice(Math.max(0, end - limit), end), total };
  }
}
