import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LamplighterConfig } from '../src/config.js';
import { CREW_FILE, type CrewRecord } from '../src/crew-lock.js';
import { DRILLS_FILE, type DrillRecord } from '../src/drill.js';
import { findAbsolutePath, Journal, JOURNAL_FILE } from '../src/journal.js';
import { nightStatus, statusLines, type StatusOptions } from '../src/status.js';
import { fakeClock, fakeIssue, nightConfig, tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-status-');
afterEach(() => temp.cleanup());

const T0 = '2026-03-01T14:00:00.000Z';
const DEADLINE = '2026-03-02T00:00:00.000Z';
const SHA = 'c'.repeat(40);
const TASK = `A@${SHA}`;
const ALIVE: StatusOptions = { alive: () => true };
const DEAD: StatusOptions = { alive: () => false };

function iso(minutes: number): string {
  return new Date(Date.parse(T0) + minutes * 60_000).toISOString();
}

function config(): LamplighterConfig {
  const cfg = nightConfig();
  cfg.timeZone = 'UTC';
  cfg.locale = 'en';
  return cfg;
}

interface Night {
  dir: string;
  journal: Journal;
  clock: ReturnType<typeof fakeClock>;
  /** Moves the clock `minutes` on. */
  at(minutes: number): void;
}

/** A night folder written by hand: a crew record, the header with two planned drills and a task on step 2 (pin). */
function night(name = 'n1'): Night {
  const dir = join(temp.make(), name);
  const clock = fakeClock(T0);
  const journal = Journal.open(dir, { now: clock.now, timeZone: 'UTC' });
  const record: CrewRecord = { pid: 4242, startTicks: 99, startedAt: T0 };
  writeFileSync(join(dir, CREW_FILE), JSON.stringify(record));
  journal.append('night', 'night.started', { startedAt: T0, deadline: DEADLINE, minHours: 1, drills: [iso(30), iso(45)], drillSeed: 5 });
  journal.logLine('night', `night started, deadline ${DEADLINE}`);
  journal.append('night', 'queue.filled', { total: 1, issues: [fakeIssue('A')] });
  journal.append('night', 'task.started', { task: TASK, label: 'A', issue: fakeIssue('A'), baseSha: SHA, number: 1 });
  journal.logLine('night', 'picked up typescript:S1481 in src/a.ts line 12 (1 of 1)');
  const step = (name: string, number: number) => ({ task: TASK, label: 'A', issue: 'A', step: name, number, of: 6 });
  journal.append('planner', 'step.started', step('brief', 1));
  journal.append('planner', 'step.finished', { ...step('brief', 1), status: 'done', result: {} });
  journal.append('pinner', 'step.started', step('pin', 2));
  return { dir, journal, clock, at: (minutes) => clock.advance(minutes * 60_000) };
}

function drillRecord(dir: string, record: DrillRecord): void {
  appendFileSync(join(dir, DRILLS_FILE), `${JSON.stringify(record)}\n`);
}

/** Every file below `dir` with its bytes and its modification time. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const file = join(dir, name);
    const stat = statSync(file);
    out[name] = stat.isFile() ? `${stat.mtimeMs}:${readFileSync(file, 'base64')}` : 'folder';
  }
  return out;
}

function noAbsolutePath(lines: readonly string[]): void {
  for (const line of lines) expect(findAbsolutePath(line), line).toBeUndefined();
}

describe('nightStatus', () => {
  it('shows a running night with an open task and a waiting drill', () => {
    const n = night();
    n.at(20);
    const before = snapshot(n.dir);
    const status = nightStatus(n.dir, config(), n.clock.now(), ALIVE);
    expect(snapshot(n.dir)).toEqual(before);
    expect(status).toMatchObject({
      night: 'n1',
      state: 'running',
      stopReason: null,
      startedAt: T0,
      deadline: DEADLINE,
      hours: 0.3,
      tasks: { merged: 0, skipped: 0, needsYou: 0, dropped: 0 },
      openTask: { issue: 'A', rule: 'typescript:S1481', file: 'src/a.ts', line: 12, step: 2, of: 6, stepName: 'pin' },
      unplannedRestarts: 0,
      repeated: 0,
      costUsd: 0,
    });
    expect(status.chain).toEqual({ ok: true, lines: 6, torn: false, firstBadLine: null, reason: null });
    const lines = statusLines(status);
    expect(lines).toEqual([
      'night: n1',
      'state: running',
      `started: ${T0}`,
      `deadline: ${DEADLINE}`,
      'hours so far: 0.3',
      'tasks: merged 0, skipped 0, needs you 0, dropped 0',
      'open task: typescript:S1481 in src/a.ts line 12, step 2 of 6 (pin)',
      `drill 1: planned ${iso(30)}, waiting`,
      `drill 2: planned ${iso(45)}, waiting`,
      'restarts that were no drill: 0',
      'side effects repeated: 0',
      'cost: 0.00 USD',
      'chain: ok, 6 lines',
      'last log: 14:00 night: picked up typescript:S1481 in src/a.ts line 12 (1 of 1)',
    ]);
    noAbsolutePath(lines);
  });

  it('shows a night whose crew is down, with a pulled drill the crew has not journalled yet', () => {
    const n = night();
    n.at(31);
    drillRecord(n.dir, { n: 1, phase: 'pulling', pid: 4242, plannedAt: iso(30), at: iso(31) });
    drillRecord(n.dir, { n: 1, phase: 'pulled', pid: 4242, signal: 'SIGKILL', plannedAt: iso(30), at: iso(31) });
    const before = snapshot(n.dir);
    const status = nightStatus(n.dir, config(), n.clock.now(), DEAD);
    expect(snapshot(n.dir)).toEqual(before);
    expect(status.state).toBe('crew down');
    const lines = statusLines(status);
    expect(lines).toContain('state: crew down');
    expect(lines).toContain(`drill 1: planned ${iso(30)}, pulled ${iso(31)}, not resumed yet`);
    expect(lines).toContain(`drill 2: planned ${iso(45)}, waiting`);
    noAbsolutePath(lines);
  });

  it('shows the crew down when crew.json is missing, whatever alive says', () => {
    const n = night();
    writeFileSync(join(n.dir, CREW_FILE), 'not json');
    expect(nightStatus(n.dir, config(), n.clock.now(), ALIVE).state).toBe('crew down');
  });

  it('shows a drill the crew resumed from a step, and a drill that failed', () => {
    const n = night();
    n.at(31);
    drillRecord(n.dir, { n: 1, phase: 'pulled', pid: 4242, signal: 'SIGKILL', plannedAt: iso(30), at: iso(31) });
    n.at(1);
    n.journal.append('drill', 'drill.pulled', { n: 1, signal: 'SIGKILL', planned: true, plannedAt: iso(30), pulledAt: iso(31) });
    n.journal.append('night', 'night.resumed', { startedAt: T0, tasksStarted: 1 });
    n.journal.append('night', 'task.resumed', { task: TASK, label: 'A', step: 2, stepsFinished: 1, of: 6 });
    n.journal.logLine('night', 'resumed from step 2 of 6 (pin)');
    n.at(14);
    drillRecord(n.dir, { n: 2, phase: 'pulling', pid: 5151, plannedAt: iso(45), at: iso(46) });
    drillRecord(n.dir, { n: 2, phase: 'failed', pid: 5151, plannedAt: iso(45), at: iso(56) });
    const before = snapshot(n.dir);
    const status = nightStatus(n.dir, config(), n.clock.now(), ALIVE);
    expect(snapshot(n.dir)).toEqual(before);
    expect(status.drills).toEqual([
      { n: 1, plannedAt: iso(30), state: 'pulled', pulledAt: iso(31), resumed: true, resumedFromStep: 2 },
      { n: 2, plannedAt: iso(45), state: 'failed', pulledAt: null, resumed: false, resumedFromStep: null },
    ]);
    const lines = statusLines(status);
    expect(lines).toContain(`drill 1: planned ${iso(30)}, pulled ${iso(31)}, resumed from step 2`);
    expect(lines).toContain(`drill 2: planned ${iso(45)}, failed (the crew outlived the signal)`);
    expect(lines).toContain('restarts that were no drill: 0');
    expect(lines).toContain('last log: 14:32 night: resumed from step 2 of 6 (pin)');
    noAbsolutePath(lines);
  });

  it('shows a finished night with its stop reason and its hours', () => {
    const n = night();
    n.at(90);
    const step = (name: string, number: number) => ({ task: TASK, label: 'A', issue: 'A', step: name, number, of: 6 });
    n.journal.append('pinner', 'step.finished', { ...step('pin', 2), status: 'stop', outcome: 'skipped', reason: 'not ours', result: {} });
    n.journal.append('night', 'task.finished', { task: TASK, label: 'A', outcome: 'skipped', reason: 'not ours', step: 'pin', failed: false });
    n.journal.append('night', 'night.finished', { reason: 'deadline', tasks: { merged: 0, skipped: 1, needsYou: 0 } });
    n.at(600);
    const status = nightStatus(n.dir, config(), n.clock.now(), DEAD);
    expect(status).toMatchObject({ state: 'finished', stopReason: 'deadline', hours: 1.5, openTask: null });
    const lines = statusLines(status);
    expect(lines).toContain('state: finished: deadline');
    expect(lines).toContain('hours so far: 1.5');
    expect(lines).toContain('tasks: merged 0, skipped 1, needs you 0, dropped 0');
    expect(lines).toContain('open task: none');
    noAbsolutePath(lines);
  });

  it('shows a folder without a journal yet', () => {
    const dir = join(temp.make(), 'n2');
    const empty = join(dir, '..');
    const before = snapshot(empty);
    const status = nightStatus(dir, config(), new Date(T0), ALIVE);
    expect(snapshot(empty)).toEqual(before);
    const lines = statusLines(status);
    expect(lines).toEqual([
      'night: n2',
      'state: crew down',
      'started: not yet',
      'deadline: unknown',
      'hours so far: 0.0',
      'tasks: merged 0, skipped 0, needs you 0, dropped 0',
      'open task: none',
      'drills: none planned',
      'restarts that were no drill: 0',
      'side effects repeated: 0',
      'cost: 0.00 USD',
      'chain: no journal yet',
      'last log: none',
    ]);
  });

  it('reads past a torn last line without repairing it', () => {
    const n = night();
    appendFileSync(join(n.dir, JOURNAL_FILE), '{"t":"2026-03-01T14:');
    const before = snapshot(n.dir);
    const status = nightStatus(n.dir, config(), n.clock.now(), ALIVE);
    expect(snapshot(n.dir)).toEqual(before);
    expect(status.chain).toEqual({ ok: true, lines: 6, torn: true, firstBadLine: null, reason: null });
    expect(status.openTask?.step).toBe(2);
    expect(statusLines(status)).toContain('chain: ok, 6 lines and a line being written');
  });

  it('shows where a broken chain breaks', () => {
    const n = night();
    const lines = readFileSync(join(n.dir, JOURNAL_FILE), 'utf8').split('\n');
    // Line 2 is task.started: the entries stop before it, so no task is open.
    lines[2] = lines[2]!.replace('"number":1', '"number":2');
    writeFileSync(join(n.dir, JOURNAL_FILE), lines.join('\n'));
    const status = nightStatus(n.dir, config(), n.clock.now(), ALIVE);
    expect(statusLines(status)).toContain('chain: broken at line 2: hash does not recompute');
    expect(status.openTask).toBeNull();
  });
});
