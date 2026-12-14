import { basename } from 'node:path';
import type { Project, ProjectSummary } from '../../shared/types.js';
import type { DB } from './db.js';
import { resolveProjectPath, type GitRunner } from './git.js';

export const RECENT_ENDED_MS = 2 * 3600 * 1000;

interface ProjectRow {
  id: number;
  path: string;
  name: string;
}

export class Projects {
  private readonly cache = new Map<string, Promise<Project>>();

  constructor(
    private readonly db: DB,
    private readonly git: GitRunner,
  ) {}

  ensure(path: string): Project {
    const name = basename(path) || path;
    this.db.prepare('INSERT OR IGNORE INTO projects (path, name, created_at) VALUES (?, ?, ?)').run(path, name, Date.now());
    return this.db.prepare('SELECT id, path, name FROM projects WHERE path = ?').get(path) as ProjectRow;
  }

  root(cwd: string): Promise<string> {
    return resolveProjectPath(this.git, cwd);
  }

  get(id: number): Project | null {
    return (this.db.prepare('SELECT id, path, name FROM projects WHERE id = ?').get(id) as ProjectRow | undefined) ?? null;
  }

  async resolve(cwd: string | null | undefined): Promise<Project | null> {
    if (!cwd) return null;
    let pending = this.cache.get(cwd);
    if (!pending) {
      pending = resolveProjectPath(this.git, cwd).then((path) => this.ensure(path));
      this.cache.set(cwd, pending);
      pending.catch(() => this.cache.delete(cwd));
    }
    const project = await pending;
    if (!this.get(project.id)) {
      this.cache.delete(cwd);
      return this.ensure(project.path);
    }
    return project;
  }

  list(now = Date.now()): ProjectSummary[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.path, p.name,
          (SELECT COUNT(*) FROM sessions s WHERE s.project_id = p.id AND (s.ended_at IS NULL OR s.ended_at >= @since)) AS sessions,
          (SELECT COUNT(*) FROM sessions s WHERE s.project_id = p.id AND s.status != 'ended') AS liveSessions,
          (SELECT COALESCE(SUM(s.unread), 0) FROM sessions s WHERE s.project_id = p.id AND s.status != 'ended') AS unread,
          EXISTS (SELECT 1 FROM task_boards b WHERE b.project_id = p.id) OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id) AS hasBoard,
          (SELECT COUNT(*) FROM votes v WHERE v.project_id = p.id AND v.status = 'open') AS openVotes,
          EXISTS (SELECT 1 FROM sessions s WHERE s.project_id = p.id) AS anySession,
          EXISTS (SELECT 1 FROM votes v WHERE v.project_id = p.id) AS anyVote,
          COALESCE((SELECT MAX(s.last_event_at) FROM sessions s WHERE s.project_id = p.id), 0) AS lastActivity
        FROM projects p
        ORDER BY lastActivity DESC, p.name COLLATE NOCASE ASC`,
      )
      .all({ since: now - RECENT_ENDED_MS }) as (Omit<ProjectSummary, 'hasBoard'> & { hasBoard: number; anySession: number; anyVote: number })[];
    return rows
      .filter((r) => r.anySession || r.anyVote || r.hasBoard)
      .map((r) => ({
        id: r.id,
        path: r.path,
        name: r.name,
        sessions: r.sessions,
        liveSessions: r.liveSessions,
        unread: r.unread,
        hasBoard: Boolean(r.hasBoard),
        openVotes: r.openVotes,
      }));
  }
}
