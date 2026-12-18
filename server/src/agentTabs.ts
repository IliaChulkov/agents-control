import type { Agterm, AgtermSnapshot } from './agterm.js';
import type { DB } from './db.js';

const SETTLE_MS = 8000;
const MISSING_MS = 30000;

export function rememberAgentTab(db: DB, id: string): void {
  db.prepare('INSERT OR IGNORE INTO agent_tabs (id) VALUES (?)').run(id);
}

/** Fresh shells can restore a dedicated tab without its agent. The card may already have moved to another tab. */
export class AgentTabs {
  private readonly pending = new Map<string, number>();
  private readonly missing = new Map<string, number>();

  constructor(private readonly db: DB, private readonly agterm: Agterm) {}

  async sync(snapshot: AgtermSnapshot, now: number): Promise<void> {
    const rows = this.db.prepare('SELECT * FROM agent_tabs').all() as { id: string; seen: number }[];
    const forget = (id: string) => {
      this.pending.delete(id);
      this.missing.delete(id);
      this.db.prepare('DELETE FROM agent_tabs WHERE id = ?').run(id);
    };
    for (const { id, seen } of rows) {
      const tab = snapshot.tabs.get(id);
      if (!tab) {
        this.pending.delete(id);
        const absent = this.missing.get(id) ?? now;
        this.missing.set(id, absent);
        if (now - absent >= MISSING_MS) forget(id);
        continue;
      }
      this.missing.delete(id);
      if (snapshot.panes.some((p) => p.sessionId === id && p.pane === 'left')) {
        this.pending.delete(id);
        if (!seen) this.db.prepare('UPDATE agent_tabs SET seen = 1 WHERE id = ?').run(id);
        continue;
      }
      if (!seen) continue;
      const since = this.pending.get(id);
      if (tab.repurposed || (since != null && (tab.lastSelectedAt ?? 0) >= since)) {
        forget(id);
        continue;
      }
      if (!tab.idleShell || this.db.prepare("SELECT 1 FROM sessions WHERE agterm_session_id = ? AND status != 'ended'").get(id)) {
        this.pending.delete(id);
        continue;
      }
      if (since == null) {
        this.pending.set(id, now);
        continue;
      }
      if (now - since < SETTLE_MS || !this.agterm.closeIdleSession) continue;
      if (await this.agterm.closeIdleSession(id, since)) forget(id);
      else this.pending.delete(id);
    }
  }
}
