import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { LamplighterConfig } from './config.js';
import { readCrew, type CrewRecord } from './crew-lock.js';
import { readJournal } from './journal-file.js';
import type { Journal, JournalEntry } from './journal.js';
import { isRecord, parseJson } from './json.js';

export const DRILLS_FILE = 'drills.jsonl';
export const DRILL_SIGNAL = 'SIGKILL';
const ACTOR = 'drill';
const POLL_MS = 1000;
const GONE_LIMIT_MS = 10_000;
const GONE_POLL_MS = 250;
const IMPORT_LIMIT_MS = 15_000;
const IMPORT_POLL_MS = 250;
const PHASES: ReadonlySet<string> = new Set(['pulling', 'pulled', 'failed']);

export type DrillPhase = 'pulling' | 'pulled' | 'failed';

/** One line of `drills.jsonl`, written by the drill process only. */
export interface DrillRecord {
  n: number;
  phase: DrillPhase;
  pid: number;
  plannedAt: string;
  at: string;
  signal?: string;
}

export interface DrillDeps {
  /** The night's folder. */
  dir: string;
  config: Pick<LamplighterConfig, 'drills'>;
  now(): Date;
  sleep(ms: number): Promise<void>;
  kill(pid: number, signal: typeof DRILL_SIGNAL): void;
  alive(record: CrewRecord): boolean;
  /** One line for stdout. */
  log(line: string): void;
}

export interface DrillSummary {
  pulled: number[];
  failed: number[];
  finished: boolean;
}

/** A small seeded generator (mulberry32): the same seed gives the same numbers in [0, 1). */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The planned drill moments: [start, end] cut into `count` equal parts, one moment in the middle 60 % of each part,
 * in whole seconds and strictly ascending. The same input gives the same moments; `[]` when drills are disabled.
 */
export function drillSchedule(drills: Pick<LamplighterConfig['drills'], 'enabled' | 'count' | 'seed'>, start: Date, end: Date): Date[] {
  const from = start.getTime();
  const span = end.getTime() - from;
  if (!drills.enabled || drills.count < 1 || Number.isNaN(span) || span <= 0) return [];
  const next = generator(drills.seed);
  const part = span / drills.count;
  const out: Date[] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < drills.count; i++) {
    const low = Math.ceil((from + part * (i + 0.2)) / 1000);
    const high = Math.floor((from + part * (i + 0.8)) / 1000);
    const draw = next();
    let at = high < low ? Math.round((from + part * (i + 0.5)) / 1000) * 1000 : (low + Math.floor(draw * (high - low + 1))) * 1000;
    if (at <= last) at = last + 1000;
    out.push(new Date(at));
    last = at;
  }
  return out;
}

function asRecord(value: unknown): DrillRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { n, phase, pid, plannedAt, at, signal } = value;
  if (typeof n !== 'number' || !Number.isInteger(n) || typeof pid !== 'number' || typeof phase !== 'string') return undefined;
  if (!PHASES.has(phase) || typeof plannedAt !== 'string' || typeof at !== 'string') return undefined;
  const record: DrillRecord = { n, phase: phase as DrillPhase, pid, plannedAt, at };
  if (typeof signal === 'string') record.signal = signal;
  return record;
}

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** The records of `drills.jsonl`; lines that do not parse are left out. */
export function readDrillRecords(dir: string): DrillRecord[] {
  const out: DrillRecord[] = [];
  for (const line of readText(join(dir, DRILLS_FILE)).split('\n')) {
    const record = asRecord(parseJson(line));
    if (record !== undefined) out.push(record);
  }
  return out;
}

/** Appends one record durably (append + fsync); a torn last line is closed first. */
function appendRecord(dir: string, record: DrillRecord): void {
  const file = join(dir, DRILLS_FILE);
  const text = readText(file);
  const lead = text === '' || text.endsWith('\n') ? '' : '\n';
  const fd = openSync(file, 'a');
  try {
    writeSync(fd, `${lead}${JSON.stringify(record)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function latest(records: readonly DrillRecord[], n: number): DrillRecord | undefined {
  return records.findLast((r) => r.n === n);
}

function finished(entries: readonly JournalEntry[]): boolean {
  return entries.some((e) => e.event === 'night.finished');
}

function hasPulled(entries: readonly JournalEntry[], n: number): boolean {
  return entries.some((e) => e.event === 'drill.pulled' && e.data.n === n);
}

/** The last `step.started` has no `step.finished` or `step.failed` after it and began at least `minMs` ago. */
export function stepRunning(entries: readonly JournalEntry[], now: Date, minMs: number): boolean {
  const index = entries.findLastIndex((e) => e.event === 'step.started' || e.event === 'step.finished' || e.event === 'step.failed');
  const entry = entries[index];
  if (entry?.event !== 'step.started') return false;
  return now.getTime() - Date.parse(entry.t) >= minMs;
}

type Check = 'go' | 'wait' | 'stop';

/** Polls about once a second until `check` says go (true) or stop (false). */
async function waitUntil(deps: DrillDeps, check: () => Check): Promise<boolean> {
  for (;;) {
    const answer = check();
    if (answer !== 'wait') return answer === 'go';
    await deps.sleep(POLL_MS);
  }
}

/** The planned moments from `night.started`; `undefined` when the night finished first. */
async function waitForPlan(deps: DrillDeps): Promise<string[] | undefined> {
  let planned: string[] = [];
  const go = await waitUntil(deps, () => {
    const { entries } = readJournal(deps.dir);
    const started = entries.find((e) => e.event === 'night.started');
    if (started === undefined) return finished(entries) ? 'stop' : 'wait';
    const drills = started.data.drills;
    planned = Array.isArray(drills) ? drills.filter((d): d is string => typeof d === 'string') : [];
    return 'go';
  });
  return go ? planned : undefined;
}

/** Waits until a step runs long enough, or the waiting limit passed; `undefined` once the night is finished. */
async function waitForStep(deps: DrillDeps): Promise<CrewRecord | undefined> {
  const { waitForStepSeconds, minStepSeconds } = deps.config.drills;
  let since = deps.now().getTime();
  let crew: CrewRecord | undefined;
  const go = await waitUntil(deps, () => {
    const { entries } = readJournal(deps.dir);
    if (finished(entries)) return 'stop';
    const now = deps.now();
    crew = readCrew(deps.dir);
    if (crew === undefined || !deps.alive(crew)) {
      // Never pull without a crew; the waiting limit starts again once it is back.
      since = now.getTime();
      return 'wait';
    }
    if (stepRunning(entries, now, minStepSeconds * 1000)) return 'go';
    return now.getTime() - since >= waitForStepSeconds * 1000 ? 'go' : 'wait';
  });
  return go ? crew : undefined;
}

/** Sends SIGKILL to the crew and records `pulled`, or `failed` when it is not gone within 10 s. */
async function killAndWait(deps: DrillDeps, crew: CrewRecord, n: number, plannedAt: string): Promise<void> {
  try {
    deps.kill(crew.pid, DRILL_SIGNAL);
  } catch {
    // The process is already gone.
  }
  const until = deps.now().getTime() + GONE_LIMIT_MS;
  while (deps.alive(crew)) {
    if (deps.now().getTime() >= until) {
      appendRecord(deps.dir, { n, phase: 'failed', pid: crew.pid, plannedAt, at: deps.now().toISOString() });
      deps.log(`drill ${n}: pid ${crew.pid} still runs ${GONE_LIMIT_MS / 1000} s after ${DRILL_SIGNAL}; drill failed`);
      return;
    }
    await deps.sleep(GONE_POLL_MS);
  }
  appendRecord(deps.dir, { n, phase: 'pulled', pid: crew.pid, signal: DRILL_SIGNAL, plannedAt, at: deps.now().toISOString() });
  deps.log(`drill ${n}: plug pulled (${DRILL_SIGNAL} pid ${crew.pid})`);
}

async function pull(deps: DrillDeps, n: number, plannedAt: string, crew: CrewRecord): Promise<void> {
  appendRecord(deps.dir, { n, phase: 'pulling', pid: crew.pid, plannedAt, at: deps.now().toISOString() });
  deps.log(`drill ${n}: pulling the plug (${DRILL_SIGNAL} pid ${crew.pid}), planned for ${plannedAt}`);
  await killAndWait(deps, crew, n, plannedAt);
}

/** A `pulling` record without an end, after a restart of the drill process. */
async function finishPulling(deps: DrillDeps, record: DrillRecord): Promise<void> {
  const crew = readCrew(deps.dir);
  if (crew?.pid === record.pid && deps.alive(crew)) {
    await killAndWait(deps, crew, record.n, record.plannedAt);
    return;
  }
  appendRecord(deps.dir, { n: record.n, phase: 'pulled', pid: record.pid, signal: DRILL_SIGNAL, plannedAt: record.plannedAt, at: deps.now().toISOString() });
  deps.log(`drill ${record.n}: pid ${record.pid} is gone; plug pulled`);
}

/** Runs drill `n`; false once the night is finished. */
async function runOne(deps: DrillDeps, n: number, plannedAt: string): Promise<boolean> {
  const records = readDrillRecords(deps.dir);
  const own = latest(records, n);
  if (own?.phase === 'pulled' || own?.phase === 'failed') return true;
  if (own?.phase === 'pulling') {
    await finishPulling(deps, own);
    return true;
  }
  const before = latest(records, n - 1);
  if (before?.phase === 'pulled') {
    const imported = await waitUntil(deps, () => {
      const { entries } = readJournal(deps.dir);
      if (hasPulled(entries, n - 1)) return 'go';
      return finished(entries) ? 'stop' : 'wait';
    });
    if (!imported) return false;
  }
  const due = Date.parse(plannedAt);
  const ready = await waitUntil(deps, () => {
    if (finished(readJournal(deps.dir).entries)) return 'stop';
    return deps.now().getTime() >= due ? 'go' : 'wait';
  });
  if (!ready) return false;
  const crew = await waitForStep(deps);
  if (crew === undefined) return false;
  await pull(deps, n, plannedAt, crew);
  return true;
}

function summary(deps: DrillDeps, nightOver: boolean): DrillSummary {
  const records = readDrillRecords(deps.dir);
  const pulled = records.filter((r) => r.phase === 'pulled').map((r) => r.n);
  const failed = records.filter((r) => r.phase === 'failed').map((r) => r.n);
  return { pulled, failed, finished: nightOver };
}

/**
 * The drill process: pulls the crew's plug at each planned moment of the night, one drill after another. It reads the
 * journal and `crew.json` and writes only `drills.jsonl`; after its own restart it goes on from the files.
 */
export async function runDrills(deps: DrillDeps): Promise<DrillSummary> {
  const planned = await waitForPlan(deps);
  if (planned === undefined) return summary(deps, true);
  deps.log(`${planned.length} drills planned`);
  for (const [i, plannedAt] of planned.entries()) {
    if (!(await runOne(deps, i + 1, plannedAt))) return summary(deps, true);
  }
  return summary(deps, finished(readJournal(deps.dir).entries));
}

export interface ImportOptions {
  sleep(ms: number): Promise<void>;
  now(): Date;
}

/**
 * Called by the crew before the night goes on: journals every pulled drill not journalled yet, as `drill.pulled`.
 * A drill still `pulling` is waited for, at most 15 s; one that never ended is not imported.
 */
export async function importDrills(dir: string, journal: Pick<Journal, 'append' | 'entries' | 'logLine'>, opts: ImportOptions): Promise<number> {
  const until = opts.now().getTime() + IMPORT_LIMIT_MS;
  let records = readDrillRecords(dir);
  while (records.at(-1)?.phase === 'pulling' && opts.now().getTime() < until) {
    await opts.sleep(IMPORT_POLL_MS);
    records = readDrillRecords(dir);
  }
  const known = new Set<unknown>(journal.entries().filter((e) => e.event === 'drill.pulled').map((e) => e.data.n));
  let count = 0;
  for (const record of records) {
    if (record.phase !== 'pulled' || known.has(record.n)) continue;
    const signal = record.signal ?? DRILL_SIGNAL;
    journal.append(ACTOR, 'drill.pulled', { n: record.n, signal, planned: true, plannedAt: record.plannedAt, pulledAt: record.at });
    journal.logLine(ACTOR, `plug pulled (${signal} pid ${record.pid}), planned for ${record.plannedAt}`);
    known.add(record.n);
    count += 1;
  }
  return count;
}
