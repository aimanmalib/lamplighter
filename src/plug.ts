import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stateRoot, type LamplighterConfig } from './config.js';
import { baseEnv, lastLines } from './exec.js';
import { readJournal } from './journal-file.js';
import type { JournalEntry } from './journal.js';
import { repeatedWork } from './night-state.js';
import { PLUG_SETTINGS_FILE, readWorld, worldKey } from './plug-world.js';
import { STEPS } from './steps.js';

/** Wrong arguments of `plug`; the CLI maps it to its usage error. */
export class PlugUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlugUsageError';
  }
}

export interface PlugOptions {
  /** 1-based step of the first pull. */
  step: number;
  /** How many pulls, one step later each time. */
  times: number;
  keep: boolean;
}

export interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** It ran longer than the limit and was killed for that. */
  timedOut: boolean;
  stderr: string;
}

/** One crew process started by `plug`. */
export interface PlugChild {
  pid: number;
  exit: Promise<ChildExit>;
  kill(signal: 'SIGKILL'): void;
}

export interface PlugDeps {
  /** Starts a crew process for the night in `dir`. */
  spawn(dir: string): PlugChild;
  sleep(ms: number): Promise<void>;
  now(): Date;
}

interface Pull {
  step: number;
  pid: number;
  at: string;
  exit: ChildExit;
}

interface Started {
  pid: number;
  at: string;
}

export interface PlugRun {
  started: Started[];
  pulls: Pull[];
  problems: string[];
}

interface Event {
  t: string;
  text: string;
}

const OF = STEPS.length;
const POLL_MS = 20;
export const CHILD_LIMIT_MS = 60_000;
const MAX_TIMES = 6;
const STDERR_KEEP = 4000;
export const PLUG_FIRST_LINE = 'rehearsal crew, no network, nothing leaves this folder';

function integerArg(value: string | undefined, name: string, max: number): number {
  if (value === undefined || !/^\d+$/.test(value)) throw new PlugUsageError(`${name} needs a whole number from 1 to ${max}`);
  const n = Number(value);
  if (n < 1 || n > max) throw new PlugUsageError(`${name} must be from 1 to ${max}, not ${n}`);
  return n;
}

/** `[--step 1..6] [--times n] [--keep]`; the step defaults to `plug.step` of the config. */
export function parsePlugArgs(args: readonly string[], defaultStep: number): PlugOptions {
  const opts: PlugOptions = { step: defaultStep, times: 1, keep: false };
  const items = args[Symbol.iterator]();
  for (const arg of items) {
    if (arg === '--step') opts.step = integerArg(items.next().value, '--step', OF);
    else if (arg === '--times') opts.times = integerArg(items.next().value, '--times', MAX_TIMES);
    else if (arg === '--keep') opts.keep = true;
    else throw new PlugUsageError(`unknown argument ${arg}`);
  }
  integerArg(String(opts.step), '--step', OF);
  return opts;
}

/** Starts `node <cli file> plug-crew <dir>` with only PATH, HOME and LANG; killed after 60 s. */
export function spawnCrew(cliFile: string): (dir: string) => PlugChild {
  return (dir) => {
    const proc = spawn(process.execPath, [cliFile, 'plug-crew', dir], { env: baseEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
    let timedOut = false;
    let stderr = '';
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, CHILD_LIMIT_MS);
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_KEEP);
    });
    const exit = new Promise<ChildExit>((done) => {
      proc.once('error', () => {
        clearTimeout(timer);
        done({ code: null, signal: null, timedOut, stderr: 'crew process could not be started' });
      });
      proc.once('close', (code, signal) => {
        clearTimeout(timer);
        done({ code, signal, timedOut, stderr });
      });
    });
    const pid = proc.pid ?? -1;
    return { pid, exit, kill: (signal) => process.kill(pid, signal) };
  };
}

function stepLabel(step: number): string {
  return `step ${step} of ${OF} (${STEPS[step - 1] ?? '?'})`;
}

function describeExit(exit: ChildExit): string {
  if (exit.timedOut) return `ran longer than ${CHILD_LIMIT_MS / 1000} s and was killed`;
  return exit.signal === null ? `ended with code ${exit.code}` : `ended by ${exit.signal}`;
}

function crewTrouble(exit: ChildExit): string {
  const last = lastLines(exit.stderr, 1);
  return last === '' ? '' : `; its last error line: ${last}`;
}

/** Follows `run.jsonl` until `step.started` of `step` appears at or after `from`; `undefined` when the child ended first. */
async function waitForStep(dir: string, child: PlugChild, step: number, from: number, deps: PlugDeps): Promise<boolean> {
  let ended = false;
  void child.exit.then(() => {
    ended = true;
  });
  const name = STEPS[step - 1];
  for (;;) {
    const endedBefore = ended;
    const { entries } = readJournal(dir);
    if (entries.some((e) => e.seq >= from && e.event === 'step.started' && e.data.step === name)) return true;
    if (endedBefore) return false;
    await deps.sleep(POLL_MS);
  }
}

/** Kills the child from outside half a step after the step started; `undefined` when the child ended first. */
async function pullOnce(dir: string, child: PlugChild, step: number, stepMs: number, deps: PlugDeps): Promise<Pull | undefined> {
  const from = readJournal(dir).entries.length;
  if (!(await waitForStep(dir, child, step, from, deps))) return undefined;
  await deps.sleep(Math.floor(stepMs / 2));
  const at = deps.now().toISOString();
  try {
    child.kill('SIGKILL');
  } catch {
    // Gone already: the exit below says how.
  }
  return { step, pid: child.pid, at, exit: await child.exit };
}

/** Starts crew processes for the night in `dir` and pulls their plug `times` times, one step later each time. */
export async function pullThePlug(dir: string, opts: PlugOptions, stepMs: number, deps: PlugDeps): Promise<PlugRun> {
  const run: PlugRun = { started: [], pulls: [], problems: [] };
  let step = opts.step;
  for (;;) {
    const child = deps.spawn(dir);
    run.started.push({ pid: child.pid, at: deps.now().toISOString() });
    if (run.pulls.length >= opts.times || step > OF) {
      const exit = await child.exit;
      if (exit.code !== 0 || exit.timedOut) run.problems.push(`the last crew process (pid ${child.pid}) ${describeExit(exit)}${crewTrouble(exit)}`);
      return run;
    }
    const pull = await pullOnce(dir, child, step, stepMs, deps);
    if (pull === undefined) {
      const exit = await child.exit;
      run.problems.push(`crew process ${child.pid} ${describeExit(exit)} before the plug was pulled in ${stepLabel(step)}${crewTrouble(exit)}`);
      return run;
    }
    run.pulls.push(pull);
    if (pull.exit.signal !== 'SIGKILL' || pull.exit.timedOut) {
      run.problems.push(`crew process ${pull.pid} was not killed by SIGKILL: it ${describeExit(pull.exit)}`);
      return run;
    }
    step += 1;
  }
}

function clock(iso: string): string {
  return `${iso.slice(11, 23)}Z`;
}

function pullEvents(run: PlugRun, entries: readonly JournalEntry[]): Event[] {
  const events: Event[] = run.started.map((s, i) => ({ t: s.at, text: `crew process ${i + 1} started: pid ${s.pid}` }));
  for (const pull of run.pulls) {
    const name = STEPS[pull.step - 1];
    const started = entries.findLast((e) => e.event === 'step.started' && e.data.step === name && e.t <= pull.at);
    if (started !== undefined) events.push({ t: started.t, text: `${stepLabel(pull.step)} started` });
    const how = pull.exit.signal === 'SIGKILL' ? `SIGKILL pid ${pull.pid}` : `SIGKILL sent to pid ${pull.pid}, it ${describeExit(pull.exit)}`;
    events.push({ t: pull.at, text: `plug pulled in ${stepLabel(pull.step)}: ${how}` });
  }
  return events;
}

/** A JSON value as text when it is a number or a string; anything else as `?`. */
function scalar(value: unknown): string {
  return typeof value === 'number' || typeof value === 'string' ? String(value) : '?';
}

function resumeText(entry: JournalEntry, entries: readonly JournalEntry[], doubled: number): string {
  const { step, of, stepsFinished, task } = entry.data;
  const work = repeatedWork(entries, typeof task === 'string' ? task : undefined);
  const repeated = work.sideEffects + work.steps + doubled;
  const where = stepsFinished === of ? `after step ${scalar(of)} of ${scalar(of)}` : `from step ${scalar(step)} of ${scalar(of)}`;
  return `resumed ${where} · ${repeated} repeated`;
}

function journalEvents(entries: readonly JournalEntry[], doubled: number): Event[] {
  const events: Event[] = [];
  for (const entry of entries) {
    if (entry.event === 'night.started') events.push({ t: entry.t, text: 'night started' });
    else if (entry.event === 'task.resumed') events.push({ t: entry.t, text: resumeText(entry, entries, doubled) });
    else if (entry.event === 'night.finished') events.push({ t: entry.t, text: `night finished: ${scalar(entry.data.reason)}` });
  }
  return events;
}

/** Lines of `world.jsonl` that repeat an earlier line, and whether each of the six side effects landed exactly once. */
function worldCheck(dir: string): { doubled: number; once: boolean; lines: number } {
  const keys = readWorld(dir);
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const once = counts.size === OF && STEPS.every((step) => counts.get(worldKey(step)) === 1);
  return { doubled: keys.length - counts.size, once, lines: keys.length };
}

/** The verdict from the files the night left behind: printed lines and the problems that fail the command. */
export function judgePlug(dir: string, run: PlugRun): { lines: string[]; problems: string[] } {
  const { entries, check } = readJournal(dir);
  const world = worldCheck(dir);
  const problems = [...run.problems];
  const events = [...pullEvents(run, entries), ...journalEvents(entries, world.doubled)];
  events.sort((a, b) => a.t.localeCompare(b.t));
  const lines = events.map((e) => `${clock(e.t)}  ${e.text}`);
  if (check.ok) lines.push(`chain holds: ${check.lines} lines, root hash ${check.rootHash}`);
  else lines.push(`chain broken at line ${String(check.firstBadSeq)}: ${check.reason ?? 'unknown'}`);
  const work = repeatedWork(entries);
  const repeated = work.sideEffects + work.steps + world.doubled;
  lines.push(`side effects: ${world.lines} lines in world.jsonl for ${OF} steps, ${repeated} repeated`);
  if (run.pulls.length === 0) problems.push('the plug was never pulled');
  if (!entries.some((e) => e.event === 'night.finished')) problems.push('the night did not finish');
  if (!check.ok) problems.push('the chain does not hold');
  if (repeated > 0) problems.push(`${repeated} repeated`);
  if (!world.once) problems.push(`the ${OF} side effects did not land exactly once each`);
  return { lines, problems };
}

function keepFolder(dir: string, config: LamplighterConfig, now: Date): string {
  const digits = now.toISOString().replaceAll(/\D/g, '');
  const target = join(stateRoot(config), `plug-${digits.slice(0, 8)}-${digits.slice(8, 14)}-${digits.slice(14, 17)}`);
  mkdirSync(stateRoot(config), { recursive: true });
  cpSync(dir, target, { recursive: true });
  return relative(process.cwd(), target);
}

export interface PlugCommandOptions {
  config: LamplighterConfig;
  out(line: string): void;
  deps: PlugDeps;
}

/** `plug`: one rehearsal night in a temporary folder, its plug pulled from outside; 0 only when it resumed cleanly. */
export async function plugCommand(args: readonly string[], opts: PlugCommandOptions): Promise<number> {
  const { config, out, deps } = opts;
  const options = parsePlugArgs(args, config.plug.step);
  const { stepMs } = config.plug;
  out(PLUG_FIRST_LINE);
  out(`pulling the plug ${options.times} time(s) from ${stepLabel(options.step)}, ${stepMs} ms per step`);
  const dir = mkdtempSync(join(tmpdir(), 'lamplighter-plug-'));
  try {
    writeFileSync(join(dir, PLUG_SETTINGS_FILE), `${JSON.stringify({ stepMs })}\n`, 'utf8');
    const run = await pullThePlug(dir, options, stepMs, deps);
    const { lines, problems } = judgePlug(dir, run);
    for (const line of lines) out(line);
    if (options.keep) out(`kept: ${keepFolder(dir, config, deps.now())}`);
    out(problems.length === 0 ? 'plug test passed' : `plug test failed: ${problems.join('; ')}`);
    return problems.length === 0 ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The real processes and clock. */
export function realPlugDeps(cliFile: string): PlugDeps {
  return { spawn: spawnCrew(cliFile), sleep: (ms) => delay(ms).then(() => undefined), now: () => new Date() };
}
