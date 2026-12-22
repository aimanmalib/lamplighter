import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CheckpointStore } from './checkpoint.js';
import type { LamplighterConfig } from './config.js';
import { Journal } from './journal.js';
import { runNight } from './night.js';
import { PLUG_ISSUE, PLUG_SHA, readStepMs, readWorld, WORLD_FILE, worldKey } from './plug-world.js';
import { STEPS, type StepHandler, type StepHandlers, type StepName } from './steps.js';

export interface PlugCrewOptions {
  /** Waits inside a step; tests stop it to stand in for SIGKILL. */
  wait?: (ms: number) => Promise<void>;
  now?: () => Date;
  pid?: number;
}

/**
 * The rehearsal night's settings. `runNight` reads only `night`: there is no target, SonarQube or GitHub. `until` is a
 * minute before now, so the deadline is the hour of `maxHours`; `minHours` 0 ends the night once the queue is empty.
 */
function rehearsalConfig(now: Date): LamplighterConfig {
  const before = new Date(now.getTime() - 60_000).toISOString().slice(11, 16);
  const night: LamplighterConfig['night'] = {
    minHours: 0,
    maxHours: 1,
    until: `${before}+00:00`,
    maxTasks: 5,
    maxUsd: 1,
    maxUsdPerTask: 1,
    stepAttempts: 1,
    maxConsecutiveFailures: 1,
    retryDelaySeconds: 1,
    pauseSeconds: 1,
    rescanSeconds: 1,
  };
  return { night } as unknown as LamplighterConfig;
}

function handlerFor(dir: string, step: StepName, stepMs: number, opts: Required<PlugCrewOptions>): StepHandler {
  const worldFile = join(dir, WORLD_FILE);
  return async (ctx) => {
    await opts.wait(stepMs);
    const key = worldKey(step);
    const landed = await ctx.effect('land', {
      act: () => {
        appendFileSync(worldFile, `${JSON.stringify({ pid: opts.pid, key })}\n`);
        return { key };
      },
      reconcile: () => (readWorld(dir).includes(key) ? { key } : undefined),
    });
    return { status: 'done', data: { step, landed } };
  };
}

/**
 * The rehearsal crew: the real night controller, journal, Omega workflow and checkpoints in `dir`, with one issue and
 * six steps that each wait `stepMs` and land one line in `world.jsonl`. No network, no token, nothing outside `dir`.
 */
export async function runPlugCrew(dir: string, options: PlugCrewOptions = {}): Promise<string> {
  const opts: Required<PlugCrewOptions> = {
    wait: options.wait ?? ((ms) => delay(ms).then(() => undefined)),
    now: options.now ?? (() => new Date()),
    pid: options.pid ?? process.pid,
  };
  const stepMs = readStepMs(dir);
  const handlers = Object.fromEntries(STEPS.map((step) => [step, handlerFor(dir, step, stepMs, opts)])) as StepHandlers;
  const { reason } = await runNight({
    config: rehearsalConfig(opts.now()),
    journal: Journal.open(dir, { now: opts.now }),
    checkpoints: new CheckpointStore(dir),
    handlers,
    scout: async () => [PLUG_ISSUE],
    current: async (key) => (key === PLUG_ISSUE.key ? PLUG_ISSUE : undefined),
    baseSha: async () => PLUG_SHA,
    stopRequested: () => false,
    now: opts.now,
    sleep: (ms) => delay(ms).then(() => undefined),
  });
  return reason;
}
