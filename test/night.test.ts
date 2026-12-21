import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckpointStore } from '../src/checkpoint.js';
import type { LamplighterConfig } from '../src/config.js';
import { Journal } from '../src/journal.js';
import { runNight, type NightDeps } from '../src/night.js';
import type { SonarIssue } from '../src/sonar.js';
import { STEPS, type StepHandlers } from '../src/steps.js';
import { fakeClock, fakeCrew, fakeIssue, nightConfig, tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-night-');
afterEach(() => temp.cleanup());

// 22:00 at +08:00; with until 08:00+08:00 and maxHours 10 the deadline is 10 h later.
const START = '2026-03-01T14:00:00.000Z';
const SHA = 'c'.repeat(40);

interface Rig {
  dir: string;
  deps: NightDeps;
  clock: ReturnType<typeof fakeClock>;
  journal: () => Journal;
  events: (name?: string) => Array<{ event: string; actor: string; data: Record<string, unknown> }>;
  log: () => string[];
}

function rig(opts: {
  config?: LamplighterConfig;
  handlers?: StepHandlers;
  issues?: SonarIssue[];
  dir?: string;
  clock?: ReturnType<typeof fakeClock>;
  overrides?: Partial<NightDeps>;
}): Rig {
  const dir = opts.dir ?? temp.make();
  const clock = opts.clock ?? fakeClock(START);
  const journal = Journal.open(join(dir, 'journal'), { now: clock.now });
  const issues = opts.issues ?? [fakeIssue('A')];
  const deps: NightDeps = {
    config: opts.config ?? nightConfig(),
    journal,
    checkpoints: new CheckpointStore(dir),
    handlers: opts.handlers ?? fakeCrew().handlers,
    scout: async () => issues,
    current: async (key) => issues.find((i) => i.key === key),
    baseSha: async () => SHA,
    stopRequested: () => false,
    now: clock.now,
    sleep: clock.sleep,
    ...opts.overrides,
  };
  return {
    dir,
    deps,
    clock,
    journal: () => journal,
    events: (name) => journal.entries().filter((e) => name === undefined || e.event === name),
    log: () => readFileSync(journal.logFile, 'utf8').trim().split('\n'),
  };
}

describe('runNight', () => {
  it('works the queue, waits while it is empty before minHours, then finishes', async () => {
    const r = rig({ issues: [fakeIssue('A'), fakeIssue('B', { file: 'src/b.ts', startLine: 3 })], overrides: { header: { drill: 'none' } } });
    expect(await runNight(r.deps)).toEqual({ reason: 'queue-empty' });
    expect(r.events('night.started')[0]?.data).toEqual({
      startedAt: START,
      deadline: '2026-03-02T00:00:00.000Z',
      minHours: 1,
      maxTasks: 20,
      maxUsd: 10,
      drill: 'none',
    });
    expect(r.events('queue.filled')).toHaveLength(1);
    expect(r.events('queue.filled')[0]?.data.total).toBe(2);
    expect(r.events('task.finished').map((e) => e.data.outcome)).toEqual(['merged', 'merged']);
    expect(r.events('task.finished')[0]?.data.repeated).toEqual({ sideEffects: 0, steps: 0, retried: 0 });
    expect(r.events('night.waiting').map((e) => e.data)).toEqual([
      { reason: 'queue empty', seconds: 1800 },
      { reason: 'queue empty', seconds: 1800 },
    ]);
    expect(r.clock.sleeps.every((ms) => ms <= 30_000)).toBe(true);
    expect(r.events('night.finished')[0]?.data).toEqual({ reason: 'queue-empty', tasks: { merged: 2, skipped: 0, needsYou: 0 } });
    expect(r.events().every((e) => !e.event.startsWith('human'))).toBe(true);
    expect(r.events('night.started')[0]?.actor).toBe('night');
    const log = r.log().join('\n');
    expect(log).toContain('picked up typescript:S1481 in src/a.ts line 12 (1 of 2)');
    expect(log).toContain('picked up typescript:S1481 in src/b.ts line 3 (2 of 2)');
    expect(log).toContain('task finished: merged · 0 repeated side effects');
  });

  it('attempts an issue at most once per night', async () => {
    const crew = fakeCrew({ verify: async () => ({ status: 'stop', outcome: 'skipped', reason: 'not ours' }) });
    const r = rig({ handlers: crew.handlers });
    await runNight(r.deps);
    expect(crew.countOf('brief', 'A')).toBe(1);
    expect(r.events('task.started')).toHaveLength(1);
    expect(r.events('task.finished')[0]?.data).toMatchObject({ outcome: 'skipped', reason: 'not ours', step: 'verify' });
  });

  it('stops when a stop is requested, before any task', async () => {
    const r = rig({ overrides: { stopRequested: () => true } });
    expect(await runNight(r.deps)).toEqual({ reason: 'stopped' });
    expect(r.events('task.started')).toHaveLength(0);
  });

  it('stops at the deadline', async () => {
    const clock = fakeClock(START);
    const crew = fakeCrew({
      record: async (ctx, base) => {
        clock.advance(11 * 3_600_000);
        return base(ctx);
      },
    });
    const r = rig({ clock, handlers: crew.handlers, issues: [fakeIssue('A'), fakeIssue('B')] });
    expect(await runNight(r.deps)).toEqual({ reason: 'deadline' });
    expect(r.events('task.started')).toHaveLength(1);
  });

  it('stops when the budget is spent', async () => {
    let journal: Journal | undefined;
    const crew = fakeCrew({
      fix: async (ctx, base) => {
        journal?.append('fixer', 'tirion.finished', { label: ctx.task.issue.key, costUsdMicros: 11_000_000 });
        return base(ctx);
      },
    });
    const r = rig({ handlers: crew.handlers, issues: [fakeIssue('A'), fakeIssue('B')] });
    journal = r.journal();
    expect(await runNight(r.deps)).toEqual({ reason: 'budget' });
    expect(r.events('task.started')).toHaveLength(1);
  });

  it('stops after maxTasks', async () => {
    const r = rig({ config: nightConfig({ maxTasks: 1 }), issues: [fakeIssue('A'), fakeIssue('B')] });
    expect(await runNight(r.deps)).toEqual({ reason: 'max-tasks' });
    expect(r.events('task.started')).toHaveLength(1);
  });

  it('drops an issue that is no longer open and goes on', async () => {
    const issues = [fakeIssue('A'), fakeIssue('B')];
    const r = rig({ issues, overrides: { current: async (key) => (key === 'A' ? undefined : issues[1]) } });
    await runNight(r.deps);
    expect(r.events('task.dropped').map((e) => e.data)).toEqual([{ label: 'A', reason: 'no longer open' }]);
    expect(r.events('task.started').map((e) => e.data.label)).toEqual(['B']);
  });

  it('works on the issue as it is now', async () => {
    const r = rig({ overrides: { current: async () => fakeIssue('A', { startLine: 40 }) } });
    await runNight(r.deps);
    expect(r.events('task.started')[0]?.data).toMatchObject({ task: `A@${SHA}`, label: 'A', baseSha: SHA, number: 1 });
    expect((r.events('task.started')[0]?.data.issue as SonarIssue).startLine).toBe(40);
  });

  it('waits out a throwing scout, current or baseSha without losing the issue', async () => {
    const thrown = { scout: 0, current: 0, baseSha: 0 };
    const issues = [fakeIssue('A')];
    const r = rig({
      overrides: {
        scout: async () => {
          if (thrown.scout++ === 0) throw new Error('scan failed at /srv/x');
          return issues;
        },
        current: async () => {
          if (thrown.current++ === 0) throw new Error('timeout');
          return issues[0];
        },
        baseSha: async () => {
          if (thrown.baseSha++ === 0) throw new Error('git broke');
          return SHA;
        },
      },
    });
    expect(await runNight(r.deps)).toEqual({ reason: 'queue-empty' });
    expect(r.events('night.error').map((e) => e.data)).toEqual([
      { where: 'scout', error: '(message withheld: contains an absolute path)' },
      { where: 'current', error: 'timeout' },
      { where: 'baseSha', error: 'git broke' },
    ]);
    expect(r.events('task.finished').map((e) => e.data.outcome)).toEqual(['merged']);
    expect(r.clock.sleeps.slice(0, 2)).toEqual([30_000, 30_000]);
  });

  it('retries a failed step after retryDelaySeconds and then merges', async () => {
    let failures = 0;
    const crew = fakeCrew({
      fix: async (ctx, base) => {
        if (failures++ === 0) throw new Error('boom');
        return base(ctx);
      },
    });
    const r = rig({ handlers: crew.handlers });
    await runNight(r.deps);
    expect(r.events('step.failed')).toHaveLength(1);
    expect(r.events('task.finished')[0]?.data).toMatchObject({ outcome: 'merged', failed: false });
    expect(crew.countOf('pin')).toBe(1);
    expect(r.log().join('\n')).toContain('step fix failed (1 of 2): boom; trying again in 60 s');
  });

  it('sends a task to needs-you after stepAttempts failures of one step', async () => {
    const crew = fakeCrew({ fix: async () => { throw new Error('boom'); } });
    const r = rig({ handlers: crew.handlers, config: nightConfig({ stepAttempts: 3 }) });
    await runNight(r.deps);
    expect(crew.countOf('fix')).toBe(3);
    expect(r.events('task.finished')[0]?.data).toMatchObject({ outcome: 'needs-you', reason: 'step fix failed 3 times: boom', step: 'fix' });
    expect(r.events('night.finished')[0]?.data.tasks).toEqual({ merged: 0, skipped: 0, needsYou: 1 });
  });

  it('counts step failures across a reopened journal', async () => {
    const dir = temp.make();
    const crew = fakeCrew({ fix: async () => { throw new Error('boom'); } });
    class Killed extends Error {}
    const first = rig({ dir, handlers: crew.handlers, overrides: { sleep: async () => { throw new Killed('plug pulled'); } } });
    await expect(runNight(first.deps)).rejects.toBeInstanceOf(Killed);
    expect(first.events('step.failed')).toHaveLength(1);
    const second = rig({ dir, handlers: crew.handlers });
    await runNight(second.deps);
    expect(second.events('night.started')).toHaveLength(1);
    expect(second.events('night.resumed')).toHaveLength(1);
    expect(second.events('task.resumed')[0]?.data).toMatchObject({ task: `A@${SHA}`, step: 3, stepsFinished: 2, of: 6 });
    expect(second.log().some((l) => l.endsWith('night: resumed from step 3 of 6 (fix)'))).toBe(true);
    expect(second.events('task.finished')[0]?.data).toMatchObject({ outcome: 'needs-you', reason: 'step fix failed 2 times: boom' });
    expect(crew.countOf('brief')).toBe(1);
  });

  it('resumes a task whose six steps all finished without naming a seventh step', async () => {
    const first = rig({});
    await runNight(first.deps);
    const journalLines = readFileSync(first.journal().file, 'utf8').trim().split('\n');
    const lastStep = STEPS[STEPS.length - 1];
    const isLastStepFinished = (line: string): boolean => {
      const entry = JSON.parse(line) as { event: string; data: { step?: string } };
      return entry.event === 'step.finished' && entry.data.step === lastStep;
    };
    const cut = journalLines.findIndex(isLastStepFinished);
    expect(cut).toBeGreaterThan(0);
    // The plug was pulled right after the last step's step.finished: the task is open with all six steps done.
    const dir = temp.make();
    mkdirSync(join(dir, 'journal'));
    const kept = journalLines.slice(0, cut + 1).join('\n');
    writeFileSync(join(dir, 'journal', basename(first.journal().file)), `${kept}\n`);
    const crew = fakeCrew();
    const second = rig({ dir, handlers: crew.handlers, clock: first.clock });
    expect(await runNight(second.deps)).toEqual({ reason: 'queue-empty' });
    expect(second.events('task.resumed').map((e) => e.data)).toEqual([{ task: `A@${SHA}`, label: 'A', step: 6, stepsFinished: 6, of: 6 }]);
    const log = second.log();
    expect(log.some((l) => l.endsWith('night: resumed after step 6 of 6 (all steps finished)'))).toBe(true);
    expect(log.some((l) => l.includes('step 7'))).toBe(false);
    expect(crew.calls).toEqual([]);
    expect(second.events('task.finished').map((e) => e.data.outcome)).toEqual(['merged']);
  });

  it('pauses after maxConsecutiveFailures failed tasks in a row, then counts again', async () => {
    const crew = fakeCrew({ pin: async () => { throw new Error('nope'); } });
    const issues = ['A', 'B', 'C', 'D', 'E'].map((k) => fakeIssue(k));
    const r = rig({ handlers: crew.handlers, issues, config: nightConfig({ stepAttempts: 1, maxConsecutiveFailures: 2, pauseSeconds: 90 }) });
    await runNight(r.deps);
    const order = r.events().filter((e) => e.event === 'task.finished' || e.event === 'night.paused').map((e) => e.event);
    expect(order).toEqual(['task.finished', 'task.finished', 'night.paused', 'task.finished', 'task.finished', 'night.paused', 'task.finished']);
    expect(r.events('night.paused')[0]?.data).toEqual({ seconds: 90 });
    expect(r.clock.sleeps.slice(0, 3)).toEqual([30_000, 30_000, 30_000]);
  });

  it('writes nothing when the night has already finished', async () => {
    const dir = temp.make();
    const first = rig({ dir });
    const reason = (await runNight(first.deps)).reason;
    const journalText = readFileSync(first.journal().file, 'utf8');
    const logText = readFileSync(first.journal().logFile, 'utf8');
    const crew = fakeCrew();
    const second = rig({ dir, handlers: crew.handlers });
    expect(await runNight(second.deps)).toEqual({ reason });
    expect(readFileSync(first.journal().file, 'utf8')).toBe(journalText);
    expect(readFileSync(first.journal().logFile, 'utf8')).toBe(logText);
    expect(crew.calls).toEqual([]);
  });

  it('reads the deadline back from the journal on a restart', async () => {
    const dir = temp.make();
    const first = rig({ dir, overrides: { stopRequested: () => true } });
    await runNight(first.deps);
    // A finished night is not restarted; a fresh journal with only night.started is.
    const second = rig({ dir: temp.make() });
    second.journal().append('night', 'night.started', { startedAt: START, deadline: '2026-03-01T15:00:00.000Z' });
    second.clock.advance(2 * 3_600_000);
    expect(await runNight(second.deps)).toEqual({ reason: 'deadline' });
    expect(second.events('night.resumed')).toHaveLength(1);
  });
});
