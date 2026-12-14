import type { Card } from '../../shared/types.js';
import type { Cards } from './cards.js';
import { parseSuggestion } from './dialogs.js';
import { HttpError, conflict } from './errors.js';
import type { SessionRow, Sessions } from './sessions.js';
import type { Summarizer } from './summarizer.js';
import { t } from '../../shared/i18n.js';

const COMPACT_WAIT_MS = 15 * 60_000;
const DRAFT_RETRY_MS = 15_000;

export interface NamingOptions {
  cards: Cards;
  sessions: Sessions;
  summarizer: Summarizer;
  log?: (msg: string) => void;
  draftRetryMs?: number;
}

export class Naming {
  private readonly pending = new Map<string, string>();
  private readonly versions = new Map<string, number>();
  private readonly sending = new Set<string>();
  private readonly magicking = new Set<string>();
  private readonly jobs = new Set<Promise<void>>();
  private readonly retries = new Map<string, NodeJS.Timeout>();

  constructor(private readonly opts: NamingOptions) {
    opts.sessions.onBroadcast = (id) => {
      if (this.pending.has(id)) this.track(this.flush(id));
    };
    opts.cards.onRenamed = (id, title) => this.track(this.renamed(id, title));
  }

  private log(msg: string): void {
    this.opts.log?.(`[naming] ${msg}`);
  }

  private track(job: Promise<void>): void {
    this.jobs.add(job);
    void job.finally(() => this.jobs.delete(job));
  }

  async idle(): Promise<void> {
    while (this.jobs.size) await Promise.allSettled([...this.jobs]);
  }

  pendingSlug(id: string): string | null {
    return this.pending.get(id) ?? null;
  }

  static renamable(row: SessionRow): boolean {
    return row.kind === 'claude' && row.agent === 'claude' && row.parent_session_id == null && row.agterm_session_id != null;
  }

  async magic(id: string): Promise<Card> {
    const row = this.opts.cards.requireRow(id);
    if (!this.opts.summarizer.enabled) throw conflict('summarizer is off: set "summarizer": true in config.json');
    if (this.magicking.has(id)) throw conflict('title is already being generated');
    this.magicking.add(id);
    try {
      const before = row.user_title;
      let title: string | null;
      try {
        title = await this.opts.summarizer.suggestTitle(row, this.opts.cards.titleOf(row).title);
      } catch (err) {
        this.log(`${id}: magic failed: ${(err as Error).message.slice(0, 300)}`);
        throw new HttpError(502, t('модель не ответила'));
      }
      if (!title) throw new HttpError(502, t('модель не вернула название'));
      if (this.opts.cards.requireRow(id).user_title !== before) throw conflict(t('название изменилось во время генерации'));
      return this.opts.cards.rename(id, { title });
    } finally {
      this.magicking.delete(id);
    }
  }

  private async renamed(id: string, title: string): Promise<void> {
    const version = (this.versions.get(id) ?? 0) + 1;
    this.versions.set(id, version);
    const row = this.opts.sessions.row(id);
    if (!this.opts.summarizer.renameSession || !row || !Naming.renamable(row)) {
      this.versions.delete(id);
      return;
    }
    const slug = await this.opts.summarizer.slug(title);
    if (this.versions.get(id) !== version) return;
    this.versions.delete(id);
    this.pending.set(id, slug);
    this.log(`${id}: /rename ${slug} queued`);
    await this.flush(id);
  }

  private async flush(id: string): Promise<void> {
    if (this.sending.has(id) || !this.pending.has(id)) return;
    const row = this.opts.sessions.row(id);
    if (!row || !Naming.renamable(row) || row.status === 'ended') {
      this.pending.delete(id);
      return;
    }
    if (!this.ready(row)) return;
    this.sending.add(id);
    let blocked = false;
    try {
      blocked = !(await this.inputEmpty(row));
      const fresh = this.opts.sessions.row(id);
      const slug = this.pending.get(id);
      if (!blocked && slug != null && fresh && this.ready(fresh)) {
        this.pending.delete(id);
        const sent = await this.opts.sessions.deliver(fresh, `/rename ${slug}`);
        if (!sent.delivered) this.log(`${id}: /rename ${slug} failed: ${sent.error}`);
        this.opts.sessions.broadcast(id);
      }
    } finally {
      this.sending.delete(id);
    }
    if (blocked) this.retry(id);
    else if (this.pending.has(id)) await this.flush(id);
  }

  private ready(row: SessionRow): boolean {
    if (row.status !== 'idle' || !this.opts.sessions.canMessage(row)) return false;
    return row.compacting_at == null || Date.now() - row.compacting_at >= COMPACT_WAIT_MS;
  }

  private async inputEmpty(row: SessionRow): Promise<boolean> {
    const screen = await this.opts.sessions.screen(row);
    const draft = screen == null ? null : parseSuggestion(screen);
    if (!draft) return true;
    return (await this.opts.sessions.cursor(row)) === draft.column;
  }

  private retry(id: string): void {
    if (this.retries.has(id)) return;
    const timer = setTimeout(() => {
      this.retries.delete(id);
      if (this.pending.has(id)) this.track(this.flush(id));
    }, this.opts.draftRetryMs ?? DRAFT_RETRY_MS);
    timer.unref();
    this.retries.set(id, timer);
  }
}
