// One crew process for test/resume.test.ts: runs runNight on ONE fake issue per state folder and, when asked, kills
// itself with SIGKILL at an exact point.
// Usage: node crew-child.mjs <compiled src folder> <point>:<step> | none <state folder>...
// A kill run gets exactly one state folder. With `none` the folders are run one after another, each with its own
// journal, checkpoints and fake clock, and one JSON line `{ state: <folder base name>, reason }` is printed per folder.
// Importing Omega costs seconds of CPU per process, so one process serves many folders.
// Points: before (effect journalled as started, not landed), landed (landed, effect.done not written),
// finished (step.finished written, Omega's checkpoint not saved yet).
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import module from 'node:module';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [srcDir, killSpec, ...stateDirs] = process.argv.slice(2);
if (srcDir === undefined || killSpec === undefined || stateDirs.length === 0) {
  process.stderr.write('usage: crew-child.mjs <src> <point>:<step>|none <state folder>...\n');
  process.exit(2);
}
if (killSpec !== 'none' && stateDirs.length !== 1) {
  process.stderr.write(`a kill run takes exactly one state folder, got ${stateDirs.length}\n`);
  process.exit(2);
}
const [point, killStep] = killSpec === 'none' ? [] : killSpec.split(':');
const load = (name) => import(pathToFileURL(join(srcDir, name)).href);

const { Journal } = await load('journal.js');
const { CheckpointStore } = await load('checkpoint.js');
const { runNight } = await load('night.js');
const { STEPS } = await load('steps.js');
// The parent sets NODE_COMPILE_CACHE; a process killed by SIGKILL never writes its cache, so write it now.
module.flushCompileCache?.();

function die() {
  process.kill(process.pid, 'SIGKILL');
  // SIGKILL to oneself lands before the call returns; this only guards against a slow delivery.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
}

const issue = {
  key: 'AX-resume',
  rule: 'typescript:S1481',
  severity: 'MINOR',
  file: 'src/a.ts',
  startLine: 12,
  endLine: 12,
  message: 'Remove the unused local variable.',
};

const config = {
  night: {
    minHours: 0.25,
    maxHours: 10,
    until: '08:00+08:00',
    maxTasks: 5,
    maxUsd: 10,
    maxUsdPerTask: 2,
    stepAttempts: 2,
    maxConsecutiveFailures: 3,
    retryDelaySeconds: 1,
    pauseSeconds: 1,
    rescanSeconds: 900,
  },
};

async function nightIn(stateDir) {
  const worldFile = join(stateDir, 'world.jsonl');
  const callsFile = join(stateDir, 'calls.jsonl');

  function readWorld() {
    if (!existsSync(worldFile)) return [];
    return readFileSync(worldFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  }

  const journal = Journal.open(join(stateDir, 'journal'));
  // Journal wrapper: the kill points that sit right after a journal line.
  const append = journal.append.bind(journal);
  journal.append = (actor, event, data) => {
    const entry = append(actor, event, data);
    if (point === 'before' && event === 'effect.started' && data.key.endsWith(`#${killStep}.land`)) die();
    if (point === 'finished' && event === 'step.finished' && data.step === killStep) die();
    return entry;
  };

  const handlers = {};
  for (const step of STEPS) {
    handlers[step] = async (ctx) => {
      appendFileSync(callsFile, `${JSON.stringify({ pid: process.pid, step })}\n`);
      const key = `${ctx.task.issue.key}@${ctx.task.baseSha}#${step}.land`;
      const landed = await ctx.effect('land', {
        act: () => {
          appendFileSync(worldFile, `${JSON.stringify({ pid: process.pid, key })}\n`);
          if (point === 'landed' && step === killStep) die();
          return { key };
        },
        reconcile: () => (readWorld().some((line) => line.key === key) ? { key } : undefined),
      });
      return { status: 'done', data: { step, landed, seen: Object.keys(ctx.results) } };
    };
  }

  // Nothing waits on a clock: time moves only when the night sleeps. Each folder has its own clock.
  let t = Date.parse('2026-03-01T14:00:00.000Z');
  return runNight({
    config,
    journal,
    checkpoints: new CheckpointStore(stateDir),
    handlers,
    scout: async () => [issue],
    current: async (key) => (key === issue.key ? issue : undefined),
    baseSha: async () => 'd'.repeat(40),
    stopRequested: () => false,
    now: () => new Date(t),
    sleep: async (ms) => {
      t += ms;
    },
  });
}

for (const stateDir of stateDirs) {
  const { reason } = await nightIn(stateDir);
  process.stdout.write(`${JSON.stringify({ state: basename(stateDir), reason })}\n`);
}
