import type { CheckpointStore } from './checkpoint.js';
import type { LamplighterConfig } from './config.js';
import { budgetLeft } from './cost.js';
import { JournalError, type Journal, type JsonObject } from './journal.js';
import { nextStep, nightDeadline, repeatedWork, replayNight, stepFailures, type NightState } from './night-state.js';
import type { SonarIssue } from './sonar.js';
import { safeMessage, STEPS, taskId, type StepHandlers, type StepName, type Task } from './steps.js';
import { runTask, type TaskOutcome } from './workflow.js';

export interface NightDeps {
  config: LamplighterConfig;
  journal: Journal;
  checkpoints: CheckpointStore;
  handlers: StepHandlers;
  /** The allowed open issues, in the order they should be worked on. */
  scout(): Promise<SonarIssue[]>;
  /** The issue as it is now (line numbers move after each merge); `undefined` when it is no longer open. */
  current(key: string): Promise<SonarIssue | undefined>;
  baseSha(): Promise<string>;
  stopRequested(): boolean;
  /** Extra fields for `night.started`. */
  header?: JsonObject;
  now(): Date;
  sleep(ms: number): Promise<void>;
}

export type NightStopReason = 'stopped' | 'deadline' | 'budget' | 'max-tasks' | 'queue-empty';

interface Night {
  deps: NightDeps;
  startedAt: number;
  deadline: number;
}

interface TaskEnd {
  outcome: Exclude<TaskOutcome, 'error'>;
  reason?: string;
  step?: StepName;
  failed: boolean;
}

const ACTOR = 'night';
const SLICE_SECONDS = 30;
const HOUR_MS = 3_600_000;

function log(deps: NightDeps, message: string): void {
  try {
    deps.journal.logLine(ACTOR, message);
  } catch (err) {
    if (!(err instanceof JournalError)) throw err;
    deps.journal.logLine(ACTOR, '(line withheld: contains an absolute path)');
  }
}

/** Sleeps `seconds` in pieces of at most 30 s, waking early on a stop request or at the deadline. */
async function nap(night: Night, seconds: number): Promise<void> {
  const { deps } = night;
  let left = seconds;
  while (left > 0 && !deps.stopRequested() && deps.now().getTime() < night.deadline) {
    const piece = Math.min(SLICE_SECONDS, left);
    await deps.sleep(piece * 1000);
    left -= piece;
  }
}

/** Runs `fn`; a throw is journalled as `night.error`, waited out, and gives `undefined`. */
async function guarded<T>(night: Night, where: string, fn: () => Promise<T>): Promise<{ value: T } | undefined> {
  try {
    return { value: await fn() };
  } catch (err) {
    const error = safeMessage(err);
    const seconds = night.deps.config.night.retryDelaySeconds;
    night.deps.journal.append(ACTOR, 'night.error', { where, error });
    log(night.deps, `${where} failed: ${error}; trying again in ${seconds} s`);
    await nap(night, seconds);
    return undefined;
  }
}

function begin(deps: NightDeps, state: NightState): Night {
  const { night } = deps.config;
  if (state.startedAt === undefined || state.deadline === undefined) {
    const start = deps.now();
    const deadline = nightDeadline(start, night);
    deps.journal.append(ACTOR, 'night.started', {
      startedAt: start.toISOString(),
      deadline: deadline.toISOString(),
      minHours: night.minHours,
      maxTasks: night.maxTasks,
      maxUsd: night.maxUsd,
      ...deps.header,
    });
    log(deps, `night started, deadline ${deadline.toISOString()}`);
  } else {
    deps.journal.append(ACTOR, 'night.resumed', { startedAt: state.startedAt, tasksStarted: state.tasksStarted });
    log(deps, `night resumed after ${state.tasksStarted} started tasks`);
  }
  // The deadline is read back from the journal, never recomputed.
  const replayed = replayNight(deps.journal.entries());
  return { deps, startedAt: Date.parse(replayed.startedAt ?? ''), deadline: Date.parse(replayed.deadline ?? '') };
}

function stopReason(night: Night, state: NightState): NightStopReason | undefined {
  const { deps } = night;
  if (deps.stopRequested()) return 'stopped';
  if (deps.now().getTime() >= night.deadline) return 'deadline';
  if (budgetLeft(deps.journal.entries(), deps.config.night).exhausted) return 'budget';
  if (state.tasksStarted >= deps.config.night.maxTasks) return 'max-tasks';
  return undefined;
}

async function refill(night: Night, state: NightState): Promise<NightStopReason | undefined> {
  const { deps } = night;
  const scanned = await guarded(night, 'scout', () => deps.scout());
  if (scanned === undefined) return undefined;
  const fresh = scanned.value.filter((issue) => !state.attempted.has(issue.key));
  if (fresh.length > 0) {
    deps.journal.append(ACTOR, 'queue.filled', { total: fresh.length, issues: fresh });
    log(deps, `queue filled with ${fresh.length} issues`);
    return undefined;
  }
  if (deps.now().getTime() >= night.startedAt + deps.config.night.minHours * HOUR_MS) return 'queue-empty';
  const seconds = deps.config.night.rescanSeconds;
  deps.journal.append(ACTOR, 'night.waiting', { reason: 'queue empty', seconds });
  log(deps, `queue empty, scanning again in ${seconds} s`);
  await nap(night, seconds);
  return undefined;
}

function where(issue: SonarIssue): string {
  return issue.startLine === undefined ? issue.file : `${issue.file} line ${issue.startLine}`;
}

async function maybePause(night: Night): Promise<void> {
  const { deps } = night;
  const state = replayNight(deps.journal.entries());
  if (state.consecutiveErrors < deps.config.night.maxConsecutiveFailures) return;
  const seconds = deps.config.night.pauseSeconds;
  deps.journal.append(ACTOR, 'night.paused', { seconds });
  log(deps, `${state.consecutiveErrors} tasks in a row failed, pausing for ${seconds} s`);
  await nap(night, seconds);
}

async function endTask(night: Night, task: Task, end: TaskEnd): Promise<void> {
  const { deps } = night;
  const id = taskId(task);
  const repeated = repeatedWork(deps.journal.entries(), id);
  deps.journal.append(ACTOR, 'task.finished', {
    task: id,
    label: task.issue.key,
    outcome: end.outcome,
    reason: end.reason ?? null,
    step: end.step ?? null,
    repeated: { ...repeated },
    failed: end.failed,
  });
  log(deps, `task finished: ${end.outcome} · ${repeated.sideEffects} repeated side effects`);
  if (end.failed) await maybePause(night);
}

async function workTask(night: Night, task: Task): Promise<void> {
  const { deps } = night;
  const id = taskId(task);
  const attempts = deps.config.night.stepAttempts;
  for (;;) {
    const result = await runTask({ task, handlers: deps.handlers, journal: deps.journal, checkpoints: deps.checkpoints });
    if (result.outcome !== 'error') {
      return endTask(night, task, { outcome: result.outcome, reason: result.reason, step: result.step, failed: false });
    }
    const reason = result.reason ?? 'workflow failed';
    if (result.step === undefined) return endTask(night, task, { outcome: 'needs-you', reason, failed: true });
    const failures = stepFailures(deps.journal.entries(), id, result.step);
    if (failures >= attempts) {
      const message = `step ${result.step} failed ${failures} times: ${reason}`;
      return endTask(night, task, { outcome: 'needs-you', reason: message, step: result.step, failed: true });
    }
    const seconds = deps.config.night.retryDelaySeconds;
    log(deps, `step ${result.step} failed (${failures} of ${attempts}): ${reason}; trying again in ${seconds} s`);
    await nap(night, seconds);
  }
}

async function resumeTask(night: Night, task: Task): Promise<void> {
  const { deps } = night;
  const id = taskId(task);
  const of = STEPS.length;
  // nextStep gives of + 1 when every step finished; the journal and the log never name a step past the last.
  const next = nextStep(deps.journal.entries(), id);
  const stepsFinished = next - 1;
  const step = Math.min(next, of);
  deps.journal.append(ACTOR, 'task.resumed', { task: id, label: task.issue.key, step, stepsFinished, of });
  const name = STEPS[next - 1];
  if (name === undefined) log(deps, `resumed after step ${of} of ${of} (all steps finished)`);
  else log(deps, `resumed from step ${next} of ${of} (${name})`);
  await workTask(night, task);
}

async function startNext(night: Night, state: NightState, queued: SonarIssue): Promise<void> {
  const { deps } = night;
  const now = await guarded(night, 'current', () => deps.current(queued.key));
  if (now === undefined) return;
  if (now.value === undefined) {
    deps.journal.append(ACTOR, 'task.dropped', { label: queued.key, reason: 'no longer open' });
    log(deps, `dropped ${queued.key}: no longer open`);
    return;
  }
  const sha = await guarded(night, 'baseSha', () => deps.baseSha());
  if (sha === undefined) return;
  const task: Task = { issue: now.value, baseSha: sha.value };
  const number = state.tasksStarted + 1;
  deps.journal.append(ACTOR, 'task.started', { task: taskId(task), label: queued.key, issue: now.value, baseSha: sha.value, number });
  log(deps, `picked up ${now.value.rule} in ${where(now.value)} (${number} of ${state.tasksStarted + state.queue.length})`);
  await workTask(night, task);
}

async function loop(night: Night): Promise<NightStopReason> {
  for (;;) {
    const state = replayNight(night.deps.journal.entries());
    // An open task goes first, before any stop check: a merge may be half way.
    if (state.openTask !== undefined) {
      await resumeTask(night, state.openTask);
      continue;
    }
    const stop = stopReason(night, state);
    if (stop !== undefined) return stop;
    const next = state.queue[0];
    if (next === undefined) {
      const end = await refill(night, state);
      if (end !== undefined) return end;
    } else {
      await startNext(night, state, next);
    }
  }
}

function finishNight(deps: NightDeps, reason: string): void {
  const tasks = { merged: 0, skipped: 0, needsYou: 0 };
  for (const e of deps.journal.entries()) {
    if (e.event !== 'task.finished') continue;
    if (e.data.outcome === 'merged') tasks.merged += 1;
    else if (e.data.outcome === 'skipped') tasks.skipped += 1;
    else tasks.needsYou += 1;
  }
  deps.journal.append(ACTOR, 'night.finished', { reason, tasks });
  log(deps, `night finished: ${reason} · merged ${tasks.merged}, skipped ${tasks.skipped}, needs you ${tasks.needsYou}`);
}

/** Runs (or resumes) one night: picks issues, works them through the six steps, and stops for the first stop reason. */
export async function runNight(deps: NightDeps): Promise<{ reason: string }> {
  const entries = deps.journal.entries();
  const finished = entries.findLast((e) => e.event === 'night.finished');
  if (finished !== undefined) {
    const reason = finished.data.reason;
    return { reason: typeof reason === 'string' ? reason : 'finished' };
  }
  const night = begin(deps, replayNight(entries));
  const reason = await loop(night);
  finishNight(deps, reason);
  return { reason };
}
