import type { LamplighterConfig } from './config.js';
import type { JournalEntry } from './journal.js';
import { isRecord } from './json.js';
import type { SonarIssue } from './sonar.js';
import { STEPS, taskId, type Task } from './steps.js';

type Entry = Pick<JournalEntry, 'event' | 'data'>;

export interface NightState {
  startedAt?: string;
  deadline?: string;
  finished: boolean;
  /** Issues of the last `queue.filled` that were neither attempted nor dropped, in order. */
  queue: SonarIssue[];
  /** Issue keys started or dropped this night. */
  attempted: Set<string>;
  /** A task that was started and has not finished. */
  openTask?: Task;
  tasksStarted: number;
  /** Tasks in a row that ended because a step kept failing, since the last pause. */
  consecutiveErrors: number;
}

export interface RepeatedWork {
  sideEffects: number;
  steps: number;
  retried: number;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const UNTIL = /^(\d{2}):(\d{2})([+-])(\d{2}):(\d{2})$/;

/** The earlier of the next `night.until` strictly after `start` and `start + maxHours`. */
export function nightDeadline(start: Date, night: Pick<LamplighterConfig['night'], 'until' | 'maxHours'>): Date {
  const match = UNTIL.exec(night.until);
  if (match === null) throw new Error(`night.until is not HH:MM+HH:MM: ${night.until}`);
  const [, hh, mm, sign, oh, om] = match;
  const offsetMs = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om)) * 60_000;
  const local = new Date(start.getTime() + offsetMs);
  let until = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), Number(hh), Number(mm)) - offsetMs;
  if (until <= start.getTime()) until += DAY_MS;
  return new Date(Math.min(until, start.getTime() + night.maxHours * HOUR_MS));
}

function asIssue(value: unknown): SonarIssue | undefined {
  if (!isRecord(value) || typeof value.key !== 'string') return undefined;
  return {
    key: value.key,
    rule: typeof value.rule === 'string' ? value.rule : '',
    severity: typeof value.severity === 'string' ? value.severity : '',
    file: typeof value.file === 'string' ? value.file : '',
    startLine: typeof value.startLine === 'number' ? value.startLine : undefined,
    endLine: typeof value.endLine === 'number' ? value.endLine : undefined,
    message: typeof value.message === 'string' ? value.message : '',
  };
}

function issuesOf(value: unknown): SonarIssue[] {
  if (!Array.isArray(value)) return [];
  const out: SonarIssue[] = [];
  for (const item of value) {
    const issue = asIssue(item);
    if (issue !== undefined) out.push(issue);
  }
  return out;
}

/** The task a `task.started` line names. */
export function taskOf(entry: Entry): Task | undefined {
  const issue = asIssue(entry.data.issue);
  const baseSha = entry.data.baseSha;
  if (issue === undefined || typeof baseSha !== 'string') return undefined;
  return { issue, baseSha };
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

interface Replay {
  state: NightState;
  filled: SonarIssue[];
  open: Map<string, Task>;
}

function applyEntry(r: Replay, entry: Entry): void {
  const { data } = entry;
  switch (entry.event) {
    case 'night.started':
      r.state.startedAt = stringOf(data.startedAt);
      r.state.deadline = stringOf(data.deadline);
      break;
    case 'night.finished':
      r.state.finished = true;
      break;
    case 'night.paused':
      r.state.consecutiveErrors = 0;
      break;
    case 'queue.filled':
      r.filled = issuesOf(data.issues);
      break;
    case 'task.dropped':
      if (typeof data.label === 'string') r.state.attempted.add(data.label);
      break;
    case 'task.started': {
      const task = taskOf(entry);
      r.state.tasksStarted += 1;
      if (typeof data.label === 'string') r.state.attempted.add(data.label);
      if (task === undefined) break;
      r.state.attempted.add(task.issue.key);
      r.open.set(taskId(task), task);
      break;
    }
    case 'task.finished':
      if (typeof data.task === 'string') r.open.delete(data.task);
      r.state.consecutiveErrors = data.failed === true ? r.state.consecutiveErrors + 1 : 0;
      break;
    default:
      break;
  }
}

/** The night's state, from its journal entries only. */
export function replayNight(entries: readonly Entry[]): NightState {
  const r: Replay = {
    state: { finished: false, queue: [], attempted: new Set(), tasksStarted: 0, consecutiveErrors: 0 },
    filled: [],
    open: new Map(),
  };
  for (const entry of entries) applyEntry(r, entry);
  r.state.queue = r.filled.filter((issue) => !r.state.attempted.has(issue.key));
  const open = [...r.open.values()].at(-1);
  if (open !== undefined) r.state.openTask = open;
  return r.state;
}

function finishedSteps(entries: readonly Entry[], id: string): Set<string> {
  const done = new Set<string>();
  for (const e of entries) {
    if (e.event === 'step.finished' && e.data.task === id && typeof e.data.step === 'string') done.add(e.data.step);
  }
  return done;
}

/** 1-based number of the first step of the task without `step.finished`; 7 when all six finished. */
export function nextStep(entries: readonly Entry[], id: string): number {
  const done = finishedSteps(entries, id);
  const index = STEPS.findIndex((step) => !done.has(step));
  return index === -1 ? STEPS.length + 1 : index + 1;
}

/** How often `step.failed` was journalled for this task and step. */
export function stepFailures(entries: readonly Entry[], id: string, step: string): number {
  let count = 0;
  for (const e of entries) {
    if (e.event === 'step.failed' && e.data.task === id && e.data.step === step) count += 1;
  }
  return count;
}

interface EffectTally {
  done: boolean;
  /** Starts since the last completed effect (or since the beginning). */
  pendingStarts: number;
  retried: boolean;
}

function countEffect(tally: Map<string, EffectTally>, entry: Entry, out: RepeatedWork): void {
  const key = entry.data.key as string;
  let t = tally.get(key);
  if (t === undefined) {
    t = { done: false, pendingStarts: 0, retried: false };
    tally.set(key, t);
  }
  if (entry.event === 'effect.started') {
    if (t.done) out.sideEffects += 1;
    t.pendingStarts += 1;
    if (t.pendingStarts > 1 && !t.retried) {
      t.retried = true;
      out.retried += 1;
    }
    return;
  }
  if (t.done) out.sideEffects += 1;
  t.done = true;
  t.pendingStarts = 0;
}

function countStep(finished: Set<string>, entry: Entry, out: RepeatedWork): void {
  const { task, step } = entry.data;
  if (typeof task !== 'string' || typeof step !== 'string') return;
  const id = `${task}\u0000${step}`;
  if (entry.event === 'step.finished') finished.add(id);
  else if (finished.has(id)) out.steps += 1;
}

function belongsTo(entry: Entry, id: string | undefined): boolean {
  if (id === undefined) return true;
  if (entry.event.startsWith('effect.')) return typeof entry.data.key === 'string' && entry.data.key.startsWith(`${id}#`);
  return entry.data.task === id;
}

/**
 * Work done again: side effects started or completed after they had completed, and steps started after they had
 * finished. `retried` counts effect keys started more than once with nothing completed in between: an interrupted
 * attempt that left nothing behind, reported openly but not a repeat.
 */
export function repeatedWork(entries: readonly Entry[], id?: string): RepeatedWork {
  const out: RepeatedWork = { sideEffects: 0, steps: 0, retried: 0 };
  const effects = new Map<string, EffectTally>();
  const steps = new Set<string>();
  for (const entry of entries) {
    if (!belongsTo(entry, id)) continue;
    if ((entry.event === 'effect.started' || entry.event === 'effect.done') && typeof entry.data.key === 'string') {
      countEffect(effects, entry, out);
    } else if (entry.event === 'step.started' || entry.event === 'step.finished') {
      countStep(steps, entry, out);
    }
  }
  return out;
}
