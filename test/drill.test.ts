import { spawn } from 'node:child_process';
import { appendFileSync, fsyncSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LamplighterConfig } from '../src/config.js';
import { CREW_FILE, crewAlive, readCrew, type CrewRecord } from '../src/crew-lock.js';
import { drillSchedule, DRILLS_FILE, importDrills, readDrillRecords, runDrills, type DrillDeps, type DrillRecord } from '../src/drill.js';
import { Journal, LOG_FILE } from '../src/journal.js';
import { fakeClock, tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-drill-');
afterEach(() => temp.cleanup());

const T0 = '2026-12-21T14:00:00.000Z';
const DRILLS: LamplighterConfig['drills'] = { enabled: true, count: 2, seed: 7, waitForStepSeconds: 60, minStepSeconds: 5 };

function iso(seconds: number): string {
  return new Date(Date.parse(T0) + seconds * 1000).toISOString();
}

type Hook = (t: number) => void | Promise<void>;

interface World {
  dir: string;
  journal: Journal;
  deps: DrillDeps;
  /** The pid of each kill and the phase of the last drill record at that moment. */
  kills: Array<{ pid: number; phase: string | undefined }>;
  sleeps: number[];
  hooks: Hook[];
  setCrew(pid: number, ticks?: number): void;
  record(r: DrillRecord): void;
}

/** A night folder with a fake clock, a fake process table and hooks that run after every sleep. */
function world(opts: { dieOnKill?: boolean } = {}): World {
  const dir = temp.make();
  const clock = fakeClock(T0);
  const journal = Journal.open(dir, { now: clock.now });
  const procs = new Map<number, number>();
  const hooks: Hook[] = [];
  const kills: World['kills'] = [];
  const t = () => (clock.now().getTime() - Date.parse(T0)) / 1000;
  const deps: DrillDeps = {
    dir,
    config: { drills: DRILLS },
    now: clock.now,
    sleep: async (ms) => {
      await clock.sleep(ms);
      if (clock.sleeps.length > 50_000) throw new Error('runaway wait');
      for (const hook of hooks) await hook(t());
    },
    kill: (pid) => {
      kills.push({ pid, phase: readDrillRecords(dir).at(-1)?.phase });
      if (opts.dieOnKill !== false) procs.delete(pid);
    },
    alive: (r: CrewRecord) => procs.get(r.pid) === r.startTicks,
    log: () => undefined,
  };
  return {
    dir,
    journal,
    deps,
    kills,
    sleeps: clock.sleeps,
    hooks,
    setCrew(pid, ticks = 1000 + pid) {
      procs.set(pid, 1000 + pid);
      writeFileSync(join(dir, CREW_FILE), JSON.stringify({ pid, startTicks: ticks, startedAt: T0 }));
    },
    record(r) {
      appendFileSync(join(dir, DRILLS_FILE), `${JSON.stringify(r)}\n`);
    },
  };
}

function plan(w: World, seconds: number[]): void {
  w.journal.append('night', 'night.started', { startedAt: T0, drills: seconds.map((s) => iso(s)) });
}

/** A step that started at the current fake time and does not finish. */
function stepStarted(w: World): void {
  w.journal.append('fixer', 'step.started', { task: 'AZ@b', step: 'fix' });
}

function phases(w: World): string[] {
  return readDrillRecords(w.dir).map((r) => `${r.n}:${r.phase}@${r.at}`);
}

describe('drillSchedule', () => {
  const start = new Date(T0);
  const end = new Date(Date.parse(T0) + 6 * 3_600_000);
  const three = { enabled: true, count: 3, seed: 7 };

  it('is deterministic; another seed gives other moments', () => {
    expect(drillSchedule(three, start, end)).toEqual(drillSchedule(three, start, end));
    expect(drillSchedule({ ...three, seed: 8 }, start, end)).not.toEqual(drillSchedule(three, start, end));
  });

  it('puts one moment in the middle 60 % of each part, in whole seconds, strictly ascending', () => {
    const moments = drillSchedule(three, start, end);
    expect(moments).toHaveLength(3);
    const part = (end.getTime() - start.getTime()) / 3;
    for (const [i, moment] of moments.entries()) {
      const ms = moment.getTime();
      expect(ms % 1000).toBe(0);
      expect(ms).toBeGreaterThanOrEqual(start.getTime() + part * (i + 0.2));
      expect(ms).toBeLessThanOrEqual(start.getTime() + part * (i + 0.8));
      if (i > 0) expect(ms).toBeGreaterThan(moments[i - 1]!.getTime());
    }
  });

  it('gives nothing when disabled and one moment for count 1', () => {
    expect(drillSchedule({ ...three, enabled: false }, start, end)).toEqual([]);
    const [only, ...rest] = drillSchedule({ ...three, count: 1 }, start, end);
    expect(rest).toEqual([]);
    const span = end.getTime() - start.getTime();
    expect(only!.getTime()).toBeGreaterThanOrEqual(start.getTime() + span * 0.2);
    expect(only!.getTime()).toBeLessThanOrEqual(start.getTime() + span * 0.8);
  });
});

describe('runDrills', () => {
  it('waits until the drill is due, then records pulling, kills and records pulled', async () => {
    const w = world();
    plan(w, [600]);
    stepStarted(w);
    w.setCrew(100);
    vi.mocked(fsyncSync).mockClear();
    const summary = await runDrills(w.deps);
    // Each of the two records below was synced; the drill itself writes nothing else.
    expect(fsyncSync).toHaveBeenCalledTimes(2);
    expect(summary).toEqual({ pulled: [1], failed: [], finished: false });
    expect(w.kills).toEqual([{ pid: 100, phase: 'pulling' }]);
    expect(phases(w)).toEqual([`1:pulling@${iso(600)}`, `1:pulled@${iso(600)}`]);
    expect(readDrillRecords(w.dir)[1]).toMatchObject({ pid: 100, signal: 'SIGKILL', plannedAt: iso(600) });
  });

  it('waits for a step that runs at least minStepSeconds', async () => {
    const w = world();
    plan(w, [60]);
    w.setCrew(100);
    w.hooks.push((t) => {
      if (t === 100) stepStarted(w);
    });
    await runDrills(w.deps);
    expect(phases(w)[0]).toBe(`1:pulling@${iso(105)}`);
  });

  it('gives up waiting for a step after waitForStepSeconds', async () => {
    const w = world();
    plan(w, [60]);
    stepStarted(w);
    w.journal.append('fixer', 'step.finished', { task: 'AZ@b', step: 'fix' });
    w.setCrew(100);
    await runDrills(w.deps);
    expect(phases(w)[0]).toBe(`1:pulling@${iso(120)}`);
  });

  it('never pulls once the night is finished', async () => {
    const w = world();
    plan(w, [60]);
    w.setCrew(100);
    w.hooks.push((t) => {
      if (t === 30) w.journal.append('night', 'night.finished', { reason: 'deadline' });
    });
    expect(await runDrills(w.deps)).toEqual({ pulled: [], failed: [], finished: true });
    expect(w.kills).toEqual([]);
    expect(readDrillRecords(w.dir)).toEqual([]);
  });

  it('does not pull when the night finishes while a due drill waits for a step', async () => {
    const w = world();
    plan(w, [60]);
    w.setCrew(100);
    w.hooks.push((t) => {
      if (t === 80) w.journal.append('night', 'night.finished', { reason: 'queue-empty' });
    });
    expect(await runDrills(w.deps)).toEqual({ pulled: [], failed: [], finished: true });
    expect(w.kills).toEqual([]);
  });

  it('never kills a pid whose start ticks differ, and waits for a crew again from the start', async () => {
    const w = world();
    plan(w, [60]);
    w.setCrew(100, 1);
    w.hooks.push((t) => {
      if (t === 200) w.setCrew(100);
    });
    await runDrills(w.deps);
    expect(w.kills).toEqual([{ pid: 100, phase: 'pulling' }]);
    // The limit starts again at the last poll without a crew (199 s): 60 s later.
    expect(phases(w)[0]).toBe(`1:pulling@${iso(259)}`);
  });

  it('records failed when the crew outlives the signal by 10 s', async () => {
    const w = world({ dieOnKill: false });
    plan(w, [60]);
    stepStarted(w);
    w.setCrew(100);
    expect(await runDrills(w.deps)).toEqual({ pulled: [], failed: [1], finished: false });
    expect(phases(w)).toEqual([`1:pulling@${iso(60)}`, `1:failed@${iso(70)}`]);
  });

  it('waits for the journal to hold drill.pulled of the drill before; one pulled per drill', async () => {
    const w = world();
    plan(w, [60, 70]);
    stepStarted(w);
    w.setCrew(100);
    w.hooks.push(async (t) => {
      if (t === 65) w.setCrew(101);
      if (t === 90) await importDrills(w.dir, w.journal, { sleep: async () => undefined, now: w.deps.now });
    });
    expect(await runDrills(w.deps)).toEqual({ pulled: [1, 2], failed: [], finished: false });
    expect(w.kills.map((k) => k.pid)).toEqual([100, 101]);
    expect(phases(w).slice(2)).toEqual([`2:pulling@${iso(90)}`, `2:pulled@${iso(90)}`]);
    // A restarted drill process finds both done.
    await runDrills(w.deps);
    expect(w.kills).toHaveLength(2);
    expect(readDrillRecords(w.dir).filter((r) => r.phase === 'pulled').map((r) => r.n)).toEqual([1, 2]);
  });

  it('after a restart, ends a pulling record whose pid is dead without a kill', async () => {
    const w = world();
    plan(w, [60]);
    w.record({ n: 1, phase: 'pulling', pid: 100, plannedAt: iso(60), at: iso(60) });
    w.setCrew(101);
    expect((await runDrills(w.deps)).pulled).toEqual([1]);
    expect(w.kills).toEqual([]);
    expect(readDrillRecords(w.dir).at(-1)).toMatchObject({ n: 1, phase: 'pulled', pid: 100, signal: 'SIGKILL' });
  });

  it('after a restart, kills the crew of a pulling record that still runs', async () => {
    const w = world();
    plan(w, [60]);
    w.record({ n: 1, phase: 'pulling', pid: 100, plannedAt: iso(60), at: iso(60) });
    w.setCrew(100);
    await runDrills(w.deps);
    expect(w.kills).toEqual([{ pid: 100, phase: 'pulling' }]);
    expect(phases(w)).toHaveLength(2);
  });

  it('after a restart, skips pulled and failed drills', async () => {
    const w = world();
    plan(w, [60, 120]);
    w.record({ n: 1, phase: 'failed', pid: 100, plannedAt: iso(60), at: iso(70) });
    w.setCrew(101);
    stepStarted(w);
    expect(await runDrills(w.deps)).toEqual({ pulled: [2], failed: [1], finished: false });
    expect(w.kills).toEqual([{ pid: 101, phase: 'pulling' }]);
  });
});

describe('importDrills', () => {
  const pulled: DrillRecord = { n: 1, phase: 'pulled', pid: 100, signal: 'SIGKILL', plannedAt: iso(60), at: iso(61) };

  it('journals a pulled drill once, with its log line', async () => {
    const w = world();
    w.record({ ...pulled, phase: 'pulling' });
    w.record(pulled);
    const opts = { sleep: w.deps.sleep, now: w.deps.now };
    expect(await importDrills(w.dir, w.journal, opts)).toBe(1);
    expect(await importDrills(w.dir, w.journal, opts)).toBe(0);
    const entries = w.journal.entries().filter((e) => e.event === 'drill.pulled');
    expect(entries.map((e) => [e.actor, e.data])).toEqual([
      ['drill', { n: 1, signal: 'SIGKILL', planned: true, plannedAt: iso(60), pulledAt: iso(61) }],
    ]);
    const log = readFileSync(join(w.dir, LOG_FILE), 'utf8');
    expect(log).toContain(`drill: plug pulled (SIGKILL pid 100), planned for ${iso(60)}`);
  });

  it('waits for a pulling record to end', async () => {
    const w = world();
    w.record({ ...pulled, phase: 'pulling' });
    w.hooks.push((t) => {
      if (t === 2) w.record(pulled);
    });
    expect(await importDrills(w.dir, w.journal, { sleep: w.deps.sleep, now: w.deps.now })).toBe(1);
    expect(w.sleeps.reduce((a, b) => a + b, 0)).toBe(2000);
  });

  it('does not import a pulling record that never ends; it waits 15 s for it', async () => {
    const w = world();
    w.record({ ...pulled, phase: 'pulling' });
    expect(await importDrills(w.dir, w.journal, { sleep: w.deps.sleep, now: w.deps.now })).toBe(0);
    expect(w.sleeps.reduce((a, b) => a + b, 0)).toBe(15_000);
    expect(w.journal.entries()).toEqual([]);
  });
});

describe('a real plug', () => {
  it('kills a real crew process that holds the lock with SIGKILL', async () => {
    const root = temp.make();
    const lockFile = join(root, 'crew-lock.mjs');
    await build({ entryPoints: ['src/crew-lock.ts'], bundle: true, platform: 'node', format: 'esm', outfile: lockFile, logLevel: 'silent' });
    const dir = join(root, 'night');
    const child = spawn(process.execPath, ['test/fixtures/lock-child.mjs', lockFile, dir], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise<NodeJS.Signals | null>((done) => child.on('exit', (_code, signal) => done(signal)));
    await new Promise<void>((ready, fail) => {
      child.stdout.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('ready')) ready();
      });
      child.on('exit', () => fail(new Error('the child exited before it was ready')));
    });
    const crew = readCrew(dir);
    expect(crew?.pid).toBe(child.pid);
    expect(crewAlive(crew!)).toBe(true);
    const journal = Journal.open(dir);
    journal.append('night', 'night.started', { drills: [new Date(Date.now() - 1000).toISOString()] });
    let fake = Date.now();
    const summary = await runDrills({
      dir,
      config: { drills: { ...DRILLS, waitForStepSeconds: 0 } },
      now: () => new Date(fake),
      sleep: async (ms) => {
        fake += ms;
        await new Promise((done) => setTimeout(done, 20));
      },
      kill: (pid, signal) => {
        process.kill(pid, signal);
      },
      alive: (record) => crewAlive(record),
      log: () => undefined,
    });
    expect(summary.pulled).toEqual([1]);
    expect(await exited).toBe('SIGKILL');
    expect(readDrillRecords(dir).map((r) => r.phase)).toEqual(['pulling', 'pulled']);
  }, 30_000);
});
