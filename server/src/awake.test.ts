import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setup } from '../test/helpers.js';
import { Awake, type AwakeChild } from './awake.js';

function fake() {
  const runs: { args: string[]; killed: boolean; exit: () => void }[] = [];
  const spawn = (_bin: string, args: string[]): AwakeChild => {
    let onExit = () => undefined as void;
    const run = { args, killed: false, exit: () => onExit() };
    runs.push(run);
    return {
      kill: () => {
        run.killed = true;
      },
      on: (_e, cb) => {
        onExit = cb;
      },
    };
  };
  return { runs, spawn };
}

describe('awake', () => {
  it('runs caffeinate with a timer, reports what is left and stops it', () => {
    const clock = { t: 1_000_000 };
    const { runs, spawn } = fake();
    const awake = new Awake({ bin: '/usr/bin/caffeinate', spawn, now: () => clock.t, pid: 42 });
    expect(awake.state()).toEqual({ available: true, on: false, until: null, remainingMs: null });
    expect(awake.start(90)).toMatchObject({ on: true, remainingMs: 90 * 60_000 });
    expect(runs[0].args).toEqual(['-d', '-i', '-w', '42', '-t', '5400']);
    clock.t += 60_000;
    expect(awake.state().remainingMs).toBe(89 * 60_000);
    expect(awake.start(null)).toMatchObject({ on: true, until: null, remainingMs: null });
    expect(runs[0].killed).toBe(true);
    expect(runs[1].args).toEqual(['-d', '-i', '-w', '42']);
    runs[0].exit();
    expect(awake.state().on).toBe(true);
    expect(awake.stop().on).toBe(false);
    expect(runs[1].killed).toBe(true);
  });

  it('turns off when caffeinate exits on its own', () => {
    const { runs, spawn } = fake();
    const awake = new Awake({ bin: '/usr/bin/caffeinate', spawn });
    awake.start(1);
    runs[0].exit();
    expect(awake.state()).toMatchObject({ on: false, remainingMs: null });
  });

  it('keeps the timer across a service restart', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'agc-awake-')), 'awake.json');
    const clock = { t: 5_000_000 };
    const first = fake();
    const before = new Awake({ bin: '/usr/bin/caffeinate', stateFile: file, spawn: first.spawn, now: () => clock.t, pid: 1 });
    before.start(10);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ until: 5_000_000 + 600_000 });
    before.shutdown();
    expect(existsSync(file)).toBe(true);
    clock.t += 120_000;
    const second = fake();
    const after = new Awake({ bin: '/usr/bin/caffeinate', stateFile: file, spawn: second.spawn, now: () => clock.t, pid: 2 });
    expect(after.resume()).toMatchObject({ on: true, remainingMs: 480_000 });
    expect(second.runs[0].args).toEqual(['-d', '-i', '-w', '2', '-t', '480']);
    after.stop();
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, JSON.stringify({ until: clock.t - 1 }));
    expect(new Awake({ bin: '/usr/bin/caffeinate', stateFile: file, spawn: fake().spawn, now: () => clock.t }).resume().on).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it('serves the state and validates changes over the api', async () => {
    const { spawn } = fake();
    const t = setup({ awake: { bin: '/usr/bin/caffeinate', spawn, now: () => 1_000_000 } });
    expect((await t.json('GET', '/api/awake')).body).toMatchObject({ available: true, on: false });
    expect((await t.json('PUT', '/api/awake', { on: true, minutes: 60 })).body).toMatchObject({ on: true, remainingMs: 3_600_000 });
    expect((await t.json('PUT', '/api/awake', { on: true, minutes: 0 })).status).toBe(400);
    expect((await t.json('PUT', '/api/awake', { on: true, minutes: 1.5 })).status).toBe(400);
    expect((await t.json('PUT', '/api/awake', { on: 'yes' })).status).toBe(400);
    expect((await t.json('PUT', '/api/awake', { on: true, minutes: null })).body).toMatchObject({ on: true, until: null });
    expect((await t.json('PUT', '/api/awake', { on: false })).body).toMatchObject({ on: false });
    const off = setup();
    expect((await off.json('GET', '/api/awake')).body).toMatchObject({ available: false });
    expect((await off.json('PUT', '/api/awake', { on: true })).status).toBe(400);
  });
});

describe('awake reminders', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reschedules for the new deadline and fires once even across restarts', () => {
    vi.useFakeTimers();
    const stateFile = join(mkdtempSync(join(tmpdir(), 'agc-awake-')), 'awake.json');
    const onExpiring = vi.fn();
    const { spawn, runs } = fake();
    const create = () => new Awake({ bin: '/usr/bin/caffeinate', stateFile, spawn, onExpiring });
    const first = create();
    first.start(60);
    vi.advanceTimersByTime(30 * 60_000);
    first.start(60);
    runs[0].exit();
    vi.advanceTimersByTime(21 * 60_000);
    first.shutdown();
    const second = create();
    second.resume();
    vi.advanceTimersByTime(29 * 60_000 - 1);
    expect(onExpiring).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpiring).toHaveBeenCalledExactlyOnceWith(10);
    second.shutdown();
    const third = create();
    third.resume();
    vi.advanceTimersByTime(10 * 60_000);
    expect(onExpiring).toHaveBeenCalledTimes(1);
    third.stop();
  });

  it('catches up once when a restart spans the reminder time', () => {
    vi.useFakeTimers();
    const stateFile = join(mkdtempSync(join(tmpdir(), 'agc-awake-')), 'awake.json');
    const onExpiring = vi.fn();
    const create = () => new Awake({ bin: '/usr/bin/caffeinate', stateFile, spawn: fake().spawn, onExpiring });
    const first = create();
    first.start(60);
    vi.advanceTimersByTime(48 * 60_000);
    first.shutdown();
    vi.advanceTimersByTime(3 * 60_000);
    const second = create();
    second.resume();
    vi.advanceTimersByTime(1);
    expect(onExpiring).toHaveBeenCalledExactlyOnceWith(9);
    second.shutdown();
    const third = create();
    third.resume();
    vi.advanceTimersByTime(1);
    expect(onExpiring).toHaveBeenCalledTimes(1);
    third.stop();
  });

  it('skips stopped, interrupted, short and indefinite timers', () => {
    vi.useFakeTimers();
    const { runs, spawn } = fake();
    const onExpiring = vi.fn();
    const awake = new Awake({ bin: '/usr/bin/caffeinate', spawn, onExpiring });
    awake.start(60);
    awake.stop();
    awake.start(60);
    runs[1].exit();
    awake.start(5);
    vi.advanceTimersByTime(5 * 60_000);
    awake.start(null);
    vi.advanceTimersByTime(60 * 60_000);
    expect(onExpiring).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
