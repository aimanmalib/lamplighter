import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LamplighterConfig } from '../src/config.js';
import type { JsonObject } from '../src/journal.js';
import type { SonarIssue } from '../src/sonar.js';
import { STEPS, type StepContext, type StepHandler, type StepHandlers, type StepName } from '../src/steps.js';
import { testConfig } from './helpers.js';

export function fakeIssue(key: string, overrides: Partial<SonarIssue> = {}): SonarIssue {
  return {
    key,
    rule: 'typescript:S1481',
    severity: 'MINOR',
    file: 'src/a.ts',
    startLine: 12,
    endLine: 12,
    message: 'Remove the unused local variable.',
    ...overrides,
  };
}

/** Night settings for tests; every value is set here, none is read from the shipped file. */
export function nightConfig(overrides: Partial<LamplighterConfig['night']> = {}): LamplighterConfig {
  const cfg = testConfig();
  cfg.night = {
    minHours: 1,
    maxHours: 10,
    until: '08:00+08:00',
    maxTasks: 20,
    maxUsd: 10,
    maxUsdPerTask: 2,
    stepAttempts: 2,
    maxConsecutiveFailures: 3,
    retryDelaySeconds: 60,
    pauseSeconds: 900,
    rescanSeconds: 1800,
    ...overrides,
  };
  return cfg;
}

export interface FakeCrew {
  handlers: StepHandlers;
  /** Handler calls, as `<issue key>:<step>`. */
  calls: string[];
  /** Landed effects, by effect key. */
  world: Map<string, number>;
  countOf(step: StepName, key?: string): number;
}

/**
 * Handlers that each land one effect `<step>.land` in an in-memory world and hand over `{ step, seen }`.
 * `override` replaces a step's handler; it can call `base(ctx)` for the default behaviour.
 */
export function fakeCrew(
  override: Partial<Record<StepName, (ctx: StepContext, base: StepHandler) => ReturnType<StepHandler>>> = {},
): FakeCrew {
  const calls: string[] = [];
  const world = new Map<string, number>();
  const base: StepHandler = async (ctx) => {
    const key = `${ctx.task.issue.key}@${ctx.task.baseSha}#${ctx.step}.land`;
    const landed = await ctx.effect<JsonObject>('land', {
      act: () => {
        world.set(key, (world.get(key) ?? 0) + 1);
        return { key };
      },
      reconcile: () => (world.has(key) ? { key } : undefined),
    });
    return { status: 'done', data: { step: ctx.step, seen: Object.keys(ctx.results), landed } };
  };
  const handlers = {} as StepHandlers;
  for (const step of STEPS) {
    handlers[step] = async (ctx) => {
      calls.push(`${ctx.task.issue.key}:${step}`);
      const own = override[step];
      return own === undefined ? base(ctx) : own(ctx, base);
    };
  }
  const countOf = (step: StepName, key?: string): number =>
    calls.filter((c) => c.endsWith(`:${step}`) && (key === undefined || c.startsWith(`${key}:`))).length;
  return { handlers, calls, world, countOf };
}

/** A temporary folder per test, removed by `cleanup`. */
export function tempDirs(prefix: string): { make: () => string; cleanup: () => void } {
  const made: string[] = [];
  return {
    make: () => {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      made.push(dir);
      return dir;
    },
    cleanup: () => {
      for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A clock that only moves when the code under test sleeps (or a test moves it). */
export function fakeClock(startIso: string): { now: () => Date; sleep: (ms: number) => Promise<void>; sleeps: number[]; advance: (ms: number) => void } {
  let t = Date.parse(startIso);
  const sleeps: number[] = [];
  return {
    now: () => new Date(t),
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
    advance: (ms) => {
      t += ms;
    },
  };
}
