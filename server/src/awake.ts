import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

export const CAFFEINATE = '/usr/bin/caffeinate';
export const AWAKE_MAX_MINUTES = 7 * 24 * 60;
const REMINDER_MS = 10 * 60_000;

export interface AwakeState {
  available: boolean;
  on: boolean;
  until: string | null;
  remainingMs: number | null;
}

export interface AwakeChild {
  kill(): void;
  on(event: 'exit', cb: () => void): void;
}

export type AwakeSpawn = (bin: string, args: string[]) => AwakeChild;

const spawnCaffeinate: AwakeSpawn = (bin, args) => {
  const child = spawn(bin, args, { stdio: 'ignore' });
  child.on('error', () => undefined);
  return child;
};

export function caffeinateBin(): string | null {
  return process.platform === 'darwin' && existsSync(CAFFEINATE) ? CAFFEINATE : null;
}

export class Awake {
  private child: AwakeChild | null = null;
  private until: number | null = null;
  private reminder?: NodeJS.Timeout;

  constructor(
    private readonly opts: {
      bin: string | null;
      stateFile?: string | null;
      spawn?: AwakeSpawn;
      now?: () => number;
      pid?: number;
      onExpiring?: (minutes: number) => void;
      log?: (msg: string) => void;
    },
  ) {}

  get available(): boolean {
    return this.opts.bin != null;
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  state(): AwakeState {
    const on = this.child != null;
    const remainingMs = on && this.until != null ? Math.max(0, this.until - this.now()) : null;
    return { available: this.available, on, until: on && this.until != null ? new Date(this.until).toISOString() : null, remainingMs };
  }

  start(minutes: number | null): AwakeState {
    if (!this.opts.bin) return this.state();
    this.kill();
    this.until = minutes == null ? null : this.now() + minutes * 60_000;
    this.run();
    this.save();
    this.opts.log?.(`[awake] on ${minutes == null ? 'until turned off' : `for ${minutes} min`}`);
    return this.state();
  }

  stop(): AwakeState {
    if (this.child) this.opts.log?.('[awake] off');
    this.kill();
    this.until = null;
    this.save();
    return this.state();
  }

  resume(): AwakeState {
    const file = this.opts.stateFile;
    if (!this.opts.bin || !file || !existsSync(file)) return this.state();
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { until?: unknown; reminderPending?: boolean };
      const until = typeof saved.until === 'number' ? saved.until : null;
      if (until != null && until <= this.now()) return this.stop();
      this.until = until;
      this.run(saved.reminderPending);
      this.save();
      this.opts.log?.(`[awake] resumed ${until == null ? 'until turned off' : `until ${new Date(until).toISOString()}`}`);
    } catch {
      return this.stop();
    }
    return this.state();
  }

  shutdown(): void {
    this.kill();
  }

  private run(reminderPending?: boolean): void {
    const bin = this.opts.bin;
    if (!bin) return;
    const args = ['-d', '-i', '-w', String(this.opts.pid ?? process.pid)];
    if (this.until != null) args.push('-t', String(Math.max(1, Math.ceil((this.until - this.now()) / 1000))));
    const child = (this.opts.spawn ?? spawnCaffeinate)(bin, args);
    this.child = child;
    const delay = this.until == null ? 0 : this.until - this.now() - REMINDER_MS;
    if (this.opts.onExpiring && this.until != null && (reminderPending ?? delay > 0)) {
      this.reminder = setTimeout(() => {
        if (this.child !== child || this.until == null) return;
        this.reminder = undefined;
        this.save();
        const remaining = this.until - this.now();
        if (remaining > 0) this.opts.onExpiring?.(Math.ceil(remaining / 60_000));
      }, Math.max(0, delay));
      this.reminder.unref();
    }
    child.on('exit', () => {
      if (this.child !== child) return;
      clearTimeout(this.reminder);
      this.child = null;
      this.until = null;
      this.save();
    });
  }

  private kill(): void {
    clearTimeout(this.reminder);
    this.reminder = undefined;
    const child = this.child;
    this.child = null;
    child?.kill();
  }

  private save(): void {
    const file = this.opts.stateFile;
    if (!file) return;
    try {
      const reminderPending = this.opts.onExpiring ? this.reminder != null : undefined;
      if (this.child) writeFileSync(file, `${JSON.stringify({ until: this.until, reminderPending })}\n`);
      else rmSync(file, { force: true });
    } catch (err) {
      this.opts.log?.(`[awake] state file: ${(err as Error).message}`);
    }
  }
}
