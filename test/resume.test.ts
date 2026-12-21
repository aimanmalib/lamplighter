import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareCodeUnits, findAbsolutePath, Journal, verifyChain } from '../src/journal.js';
import { repeatedWork } from '../src/night-state.js';
import { STEPS, type StepName } from '../src/steps.js';

// "Pull the plug": real child processes that kill themselves with SIGKILL at an exact point, then ONE survivor
// process that must finish every killed night without repeating a side effect or a finished step.
// All process work happens in beforeAll; the tests only read the files the processes left behind.

const FIXTURE = resolve('test/fixtures/crew-child.mjs');
const TASK = `AX-resume@${'d'.repeat(40)}`;
const OF = STEPS.length;
/** At most this many crew processes run at once. */
const POOL = 4;
/** A crew process that runs longer than this is killed and fails the hook with its stderr. */
const CHILD_LIMIT_MS = 60_000;
// 21 processes, at most 4 at once: on a busy machine the hook needs far more than the per-test limit.
const HOOK_LIMIT_MS = 120_000;
type Point = 'before' | 'landed' | 'finished';

interface Case {
  name: string;
  kills: string[];
}

interface Night {
  stateDir: string;
  /** Steps with `step.finished` in the journal right after each kill, in kill order. */
  finishedAtKill: Array<Set<string>>;
  killedPids: number[];
  /** Lines in calls.jsonl per step right after the last kill. */
  callsAtLastKill: Map<string, number>;
}

interface ChildResult {
  pid: number;
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

const points: Point[] = ['before', 'landed', 'finished'];

function caseName(point: Point, step: StepName, k: number): string {
  const where = `step ${k} of ${OF} (${step})`;
  if (point === 'landed') return `killed in ${where} after its effect landed`;
  return `killed at ${point} in ${where}`;
}

const cases = STEPS.flatMap((step, i) => points.map((point) => ({ step, point, k: i + 1, name: caseName(point, step, i + 1) })));
const TWICE = 'killed twice: after a landed pin, then after merge finished';
const allCases: Case[] = [
  ...cases.map(({ step, point, name }) => ({ name, kills: [`${point}:${step}`] })),
  { name: TWICE, kills: ['landed:pin', 'finished:merge'] },
];

let root: string;
/** The bundle every crew process loads. */
let crewFile: string;
const nights = new Map<string, Night>();
let survivor: ChildResult;
/** The survivor's stdout line per state folder base name. */
const survivorOut = new Map<string, unknown>();

/**
 * Bundles the crew's sources and the parts of Omega they use into one file. The code is the same; loading it takes a
 * fifth of the CPU that loading the whole package takes, and every crew process loads it.
 */
async function bundleCrew(): Promise<void> {
  crewFile = join(root, 'crew.mjs');
  const sources = ['journal', 'checkpoint', 'night', 'steps'];
  await build({
    stdin: { contents: sources.map((name) => `export * from './src/${name}.js';`).join('\n'), resolveDir: resolve('.'), loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: crewFile,
    // Omega's CommonJS dependencies call `require`, which an ES module does not have.
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: 'error',
  });
}

function child(kill: string, stateDirs: string[]): Promise<ChildResult> {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, [FIXTURE, crewFile, kill, ...stateDirs], {
      cwd: root,
      env: { ...process.env, NODE_COMPILE_CACHE: join(root, 'compile-cache') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, CHILD_LIMIT_MS);
    proc.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    proc.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    proc.on('error', (err) => {
      clearTimeout(timer);
      fail(err);
    });
    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        fail(new Error(`crew process (${kill}) ran longer than ${CHILD_LIMIT_MS / 1000} s; stderr:\n${stderr}`));
        return;
      }
      done({ pid: proc.pid ?? -1, code, signal, stdout, stderr });
    });
  });
}

/** Runs `jobs` with at most `limit` of them at once; rejects with the first failure. */
async function pool(jobs: Array<() => Promise<void>>, limit: number): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const job = jobs[next]!;
      next += 1;
      await job();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
}

/** The kills of one night, in order, each in its own process. */
async function killNight(night: Night, kills: string[]): Promise<void> {
  for (const kill of kills) {
    const killed = await child(kill, [night.stateDir]);
    if (killed.signal !== 'SIGKILL') {
      throw new Error(`crew process (${kill}) was not killed: code ${killed.code}, signal ${killed.signal}; stderr:\n${killed.stderr}`);
    }
    night.killedPids.push(killed.pid);
    night.finishedAtKill.push(finishedSteps(night.stateDir));
  }
  for (const call of lines(join(night.stateDir, 'calls.jsonl'))) {
    const step = String(call.step);
    night.callsAtLastKill.set(step, (night.callsAtLastKill.get(step) ?? 0) + 1);
  }
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-resume-'));
  await bundleCrew();
  for (const c of allCases) {
    nights.set(c.name, { stateDir: mkdtempSync(join(root, 'state-')), finishedAtKill: [], killedPids: [], callsAtLastKill: new Map() });
  }
  await pool(
    allCases.map((c) => () => killNight(nights.get(c.name)!, c.kills)),
    POOL,
  );
  const stateDirs = allCases.map((c) => nights.get(c.name)!.stateDir);
  survivor = await child('none', stateDirs);
  if (survivor.code !== 0) throw new Error(`survivor exited with code ${survivor.code}, signal ${survivor.signal}; stderr:\n${survivor.stderr}`);
  for (const line of survivor.stdout.trim().split('\n').filter(Boolean)) {
    const parsed = JSON.parse(line) as { state: string };
    survivorOut.set(parsed.state, parsed);
  }
}, HOOK_LIMIT_MS);

afterAll(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

function lines(file: string): Array<Record<string, string | number>> {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, string | number>);
}

/** Steps with `step.finished` in the journal right now. */
function finishedSteps(stateDir: string): Set<string> {
  const entries = Journal.open(join(stateDir, 'journal')).entries();
  return new Set(entries.filter((e) => e.event === 'step.finished').map((e) => String(e.data.step)));
}

function checkClean(night: Night, finishedBefore: Set<string>): void {
  const { stateDir } = night;
  const world = lines(join(stateDir, 'world.jsonl'));
  const landedKeys = world.map((l) => String(l.key)).sort(compareCodeUnits);
  const expectedKeys = STEPS.map((s) => `${TASK}#${s}.land`).sort(compareCodeUnits);
  expect(landedKeys).toEqual(expectedKeys);
  const calls = lines(join(stateDir, 'calls.jsonl'));
  for (const step of finishedBefore) {
    // A step finished before the survivor started runs no more after it: its calls are those at the last kill.
    const callsBefore = night.callsAtLastKill.get(step) ?? 0;
    expect(calls.filter((c) => c.step === step), `finished step ${step} ran again`).toHaveLength(callsBefore);
    expect(calls.filter((c) => c.step === step && c.pid === survivor.pid), `survivor ran finished step ${step}`).toHaveLength(0);
  }
  const journal = Journal.open(join(stateDir, 'journal'));
  const entries = journal.entries();
  expect(repeatedWork(entries)).toMatchObject({ sideEffects: 0, steps: 0 });
  expect(verifyChain(journal.file).ok).toBe(true);
  const finished = entries.filter((e) => e.event === 'task.finished');
  expect(finished).toHaveLength(1);
  expect(finished[0]?.data).toMatchObject({ outcome: 'merged', repeated: { sideEffects: 0, steps: 0 } });
  const state = basename(stateDir);
  expect(survivorOut.get(state)).toEqual({ state, reason: 'queue-empty' });
  for (const file of readdirSync(join(stateDir, 'checkpoints'))) {
    expect(findAbsolutePath(JSON.parse(readFileSync(join(stateDir, 'checkpoints', file), 'utf8')))).toBeUndefined();
  }
}

/** Every line was written by a killed process or the survivor, and the survivor is none of the killed ones. */
function checkPids(night: Night): void {
  expect(night.killedPids).not.toContain(survivor.pid);
  const writers = [...night.killedPids, survivor.pid];
  for (const name of ['calls.jsonl', 'world.jsonl']) {
    const pids = lines(join(night.stateDir, name)).map((l) => Number(l.pid));
    for (const pid of pids) expect(writers, `${name}: pid ${pid}`).toContain(pid);
    const survivorWrote = pids.includes(survivor.pid);
    const killedWrote = pids.filter((pid) => night.killedPids.includes(pid));
    if (survivorWrote) {
      for (const pid of killedWrote) expect(pid, name).not.toBe(survivor.pid);
    }
  }
}

interface Resumed {
  step: number;
  stepsFinished: number;
}

function resumed(stateDir: string): Resumed[] {
  const entries = Journal.open(join(stateDir, 'journal')).entries();
  const resumes = entries.filter((e) => e.event === 'task.resumed');
  return resumes.map((e) => ({ step: Number(e.data.step), stepsFinished: Number(e.data.stepsFinished) }));
}

function logLines(stateDir: string): string[] {
  return readFileSync(Journal.open(join(stateDir, 'journal')).logFile, 'utf8').trim().split('\n');
}

describe('pull the plug', () => {
  it.each(cases)('$name', ({ step, point, k, name }: { step: StepName; point: Point; k: number; name: string }) => {
    const night = nights.get(name)!;
    const { stateDir } = night;
    const finishedBefore = night.finishedAtKill[0]!;
    const stepDone = point === 'finished';
    expect(finishedBefore.has(step)).toBe(stepDone);
    checkClean(night, finishedBefore);
    expect(night.callsAtLastKill.get(step) ?? 0, `calls of ${step} at the kill`).toBe(1);
    checkPids(night);
    const stepsFinished = stepDone ? k : k - 1;
    const resumeStep = Math.min(stepsFinished + 1, OF);
    expect(resumed(stateDir)).toEqual([{ step: resumeStep, stepsFinished }]);
    const allFinished = stepsFinished === OF;
    const nextName = STEPS[stepsFinished];
    const logLine = allFinished ? `resumed after step ${OF} of ${OF} (all steps finished)` : `resumed from step ${resumeStep} of ${OF} (${nextName})`;
    expect(logLines(stateDir).filter((l) => l.endsWith(`night: ${logLine}`))).toHaveLength(1);
    const calls = lines(join(stateDir, 'calls.jsonl'));
    const stepCalls = calls.filter((c) => c.step === step);
    expect(stepCalls).toHaveLength(stepDone ? 1 : 2);
    // The killed process ran the step first; the survivor, a different process, ran it again.
    const expectedPids = stepDone ? [night.killedPids[0]] : [night.killedPids[0], survivor.pid];
    expect(stepCalls.map((c) => c.pid)).toEqual(expectedPids);
  });

  it(TWICE, () => {
    const night = nights.get(TWICE)!;
    const { stateDir } = night;
    checkClean(night, night.finishedAtKill[1]!);
    checkPids(night);
    expect(resumed(stateDir)).toEqual([
      { step: 2, stepsFinished: 1 },
      { step: 6, stepsFinished: 5 },
    ]);
    expect(lines(join(stateDir, 'calls.jsonl')).filter((c) => c.step === 'pin')).toHaveLength(2);
  });
});
