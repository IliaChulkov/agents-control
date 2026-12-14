import { basename } from 'node:path';
import type { Journal, JournalCommit, JournalProject } from '../../shared/types.js';
import type { Cards } from './cards.js';
import type { DB } from './db.js';
import { badRequest } from './errors.js';
import { commitUrl, type GitRunner } from './git.js';
import { t } from '../../shared/i18n.js';

export const JOURNAL_MAX_MS = 32 * 24 * 3600 * 1000;
const COMMITS_MAX = 100;

interface SessionAgg {
  id: string;
  project_id: number | null;
  cwd: string;
  status: string;
  prompts: number;
  answers: number;
  first_at: number;
  last_at: number;
}

function stamp(value: string | undefined, field: string): number {
  const n = value != null && /^\d{1,15}$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(n)) throw badRequest(`${field} must be a time in milliseconds`);
  return n;
}

export class JournalService {
  constructor(
    private readonly db: DB,
    private readonly git: GitRunner,
    private readonly cards: Cards,
  ) {}

  private async commits(path: string, from: number, to: number): Promise<JournalCommit[]> {
    const run = async (...args: string[]) => {
      const r = await this.git(args, path).catch(() => ({ code: -1, stdout: '' }));
      return r.code === 0 ? r.stdout : null;
    };
    const email = (await run('config', 'user.email'))?.trim();
    const mine = email ? [`--author=<${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`] : [];
    const raw = await run('log', '--branches', ...mine, '--no-merges', `--since=@${Math.floor(from / 1000)}`, `--until=@${Math.ceil(to / 1000) - 1}`, '--format=%h\t%H\t%ct\t%an\t%s', `-${COMMITS_MAX}`);
    if (!raw) return [];
    const remote = (await run('remote', 'get-url', 'origin'))?.trim() ?? null;
    const seen = new Set<string>();
    const list: JournalCommit[] = [];
    for (const line of raw.split('\n')) {
      const [hash, full, time, author, ...subject] = line.split('\t');
      if (!full || subject.length === 0 || seen.has(full)) continue;
      seen.add(full);
      const url = commitUrl(remote, full);
      list.push({ hash, subject: subject.join('\t'), author, at: Number(time) * 1000, ...(url ? { url } : {}) });
    }
    return list.sort((a, b) => a.at - b.at);
  }

  async range(fromRaw: string | undefined, toRaw: string | undefined): Promise<Journal> {
    const from = stamp(fromRaw, 'from');
    const to = stamp(toRaw, 'to');
    if (to <= from) throw badRequest('to must be after from');
    if (to - from > JOURNAL_MAX_MS) throw badRequest('range is longer than 32 days');

    const projects = new Map<number | null, JournalProject>();
    const names = new Map((this.db.prepare('SELECT id, name, path FROM projects').all() as { id: number; name: string; path: string }[]).map((p) => [p.id, p]));
    const group = (id: number | null): JournalProject => {
      const key = id != null && names.has(id) ? id : null;
      let g = projects.get(key);
      if (!g) {
        const p = key == null ? null : names.get(key);
        g = { projectId: key, name: p?.name ?? t('без репо'), path: p?.path ?? null, sessions: [], commits: [], votes: [], tasks: [] };
        projects.set(key, g);
      }
      return g;
    };

    const sessions = this.db
      .prepare(
        `SELECT s.id, s.project_id, s.cwd, s.status,
           SUM(e.type = 'UserPromptSubmit') AS prompts, SUM(e.type = 'Stop') AS answers, MIN(e.created_at) AS first_at, MAX(e.created_at) AS last_at
         FROM events e JOIN sessions s ON s.id = e.session_id
         WHERE e.created_at >= ? AND e.created_at < ? AND s.parent_session_id IS NULL AND e.type IN ('UserPromptSubmit', 'Stop')
         GROUP BY s.id ORDER BY first_at`,
      )
      .all(from, to) as SessionAgg[];
    for (const s of sessions) {
      let title = s.cwd ? basename(s.cwd) : s.id;
      try {
        title = this.cards.titleOf(this.cards.requireRow(s.id)).title;
      } catch {
        title = s.cwd ? basename(s.cwd) : s.id;
      }
      group(s.project_id).sessions.push({ id: s.id, title, prompts: s.prompts, answers: s.answers, firstAt: s.first_at, lastAt: s.last_at, ended: s.status === 'ended' });
    }

    const votes = this.db
      .prepare(`SELECT id, title, project_id, answer, answered_at FROM votes WHERE status = 'answered' AND answered_at >= ? AND answered_at < ? ORDER BY answered_at`)
      .all(from, to) as { id: string; title: string; project_id: number | null; answer: string | null; answered_at: number }[];
    for (const v of votes) {
      let counts: Record<string, number> = {};
      try {
        const raw = (JSON.parse(v.answer ?? '{}') as { counts?: unknown }).counts;
        if (raw && typeof raw === 'object') counts = Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0));
      } catch {
        counts = {};
      }
      group(v.project_id).votes.push({ id: v.id, title: v.title, answeredAt: v.answered_at, counts });
    }

    const tasks = this.db
      .prepare(`SELECT ext_id, title, session_id, project_id, updated_at FROM tasks WHERE state = 'done' AND updated_at >= ? AND updated_at < ? ORDER BY updated_at`)
      .all(from, to) as { ext_id: string; title: string; session_id: string | null; project_id: number; updated_at: number }[];
    for (const t of tasks) group(t.project_id).tasks.push({ cardId: t.session_id, extId: t.ext_id, title: t.title, doneAt: t.updated_at });

    await Promise.all([...projects.values()].filter((p) => p.path).map(async (p) => (p.commits = await this.commits(p.path as string, from, to))));

    const list = [...projects.values()].sort((a, b) => b.sessions.length - a.sessions.length || a.name.localeCompare(b.name));
    return {
      from,
      to,
      projects: list,
      totals: {
        sessions: list.reduce((n, p) => n + p.sessions.length, 0),
        prompts: list.reduce((n, p) => n + p.sessions.reduce((m, s) => m + s.prompts, 0), 0),
        commits: list.reduce((n, p) => n + p.commits.length, 0),
        votes: list.reduce((n, p) => n + p.votes.length, 0),
        tasks: list.reduce((n, p) => n + p.tasks.length, 0),
      },
    };
  }
}
