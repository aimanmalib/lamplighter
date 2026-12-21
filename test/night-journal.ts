import { Journal, type JsonObject } from '../src/journal.js';
import type { ReportLinks } from '../src/facts.js';
import type { SonarIssue } from '../src/sonar.js';
import { STEP_ACTORS, STEPS, type StepName } from '../src/steps.js';
import { fakeIssue } from './crew-fakes.js';

/**
 * A real journal of one night, written with a fake clock:
 * - A (S1481) merged and confirmed; a refused fix attempt; drill 1 pulled during its fix step, one Tirion run cut off
 *   by it, and one side effect done again after the resume;
 * - drill 2 pulled between A and B;
 * - B (S1128) merged, but SonarQube still lists it: needs you at step record;
 * - a restart that was no drill;
 * - C (S1854) skipped by the planner; E dropped;
 * - D (S7741) needs you at step verify with pull request 14, not merged.
 */
export const LINKS: ReportLinks = {
  repo: 'crew-owner/target',
  baseBranch: 'main',
  sonarHost: 'https://sonar.example/',
  sonarProject: 'crew target',
};

export const T0 = '2026-12-21T14:00:00.000Z';
export const BASE = 'b'.repeat(40);
export const MERGE_A = '1a'.repeat(20);
export const MERGE_B = '2b'.repeat(20);
export const PULL = 'https://github.com/crew-owner/target/pull/';
export const ISSUES_BEFORE = 40;
export const COUNTED = 38;

export const A = fakeIssue('AZ-A', { rule: 'typescript:S1481', file: 'src/a.ts', startLine: 12 });
export const B = fakeIssue('AZ-B', { rule: 'typescript:S1128', file: 'src/b.ts', startLine: 3 });
export const C = fakeIssue('AZ-C', { rule: 'typescript:S1854', file: 'src/c.ts', startLine: 7 });
export const D = fakeIssue('AZ-D', { rule: 'typescript:S7741', file: 'src/d.ts', startLine: 20 });
export const E = fakeIssue('AZ-E', { rule: 'typescript:S1481', file: 'src/e.ts', startLine: 1 });

export const REASONS = {
  refused: 'the test suite fails with the fix',
  notClosed: 'merged, but SonarQube still lists the issue',
  skipped: 'The name may be an undeclared global.',
  gate: 'The quality gate is ERROR on the pull request (new_coverage).',
};

export function idOf(issue: SonarIssue): string {
  return `${issue.key}@${BASE}`;
}

export interface NightWriter {
  journal: Journal;
  /** Moves the clock to `minutes` after T0. */
  at: (minutes: number) => void;
}

export function openNight(dir: string): NightWriter {
  let now = Date.parse(T0);
  const journal = Journal.open(dir, { now: () => new Date(now) });
  return {
    journal,
    at: (minutes) => {
      now = Date.parse(T0) + minutes * 60_000;
    },
  };
}

function stepBase(issue: SonarIssue, step: StepName): JsonObject {
  return { task: idOf(issue), label: issue.key, issue: issue.key, step, number: STEPS.indexOf(step) + 1, of: STEPS.length };
}

export function stepDone(j: Journal, issue: SonarIssue, step: StepName, result: JsonObject = {}): void {
  j.append(STEP_ACTORS[step], 'step.started', stepBase(issue, step));
  j.append(STEP_ACTORS[step], 'step.finished', { ...stepBase(issue, step), status: 'done', result });
}

export function stepStop(j: Journal, issue: SonarIssue, step: StepName, outcome: string, reason: string, result: JsonObject = {}): void {
  j.append(STEP_ACTORS[step], 'step.started', stepBase(issue, step));
  j.append(STEP_ACTORS[step], 'step.finished', { ...stepBase(issue, step), status: 'stop', outcome, reason, result });
}

export function taskStarted(j: Journal, issue: SonarIssue, number: number): void {
  j.append('night', 'task.started', { task: idOf(issue), label: issue.key, issue: { ...issue }, baseSha: BASE, number });
}

export function taskFinished(j: Journal, issue: SonarIssue, outcome: string, reason: string | null, step: StepName | null): void {
  j.append('night', 'task.finished', { task: idOf(issue), label: issue.key, outcome, reason, step, failed: false });
}

function cost(j: Journal, event: string, label: string, micros: number): void {
  j.append(event.split('.')[0]!, event, { label, model: 'vendor:model', costUsdMicros: micros });
}

function mergeResult(pr: number, sha: string): JsonObject {
  return { pullRequest: pr, url: `${PULL}${pr}`, mergeSha: sha, mergedAt: null, revision: 'c'.repeat(40), analysis: 'AN', gate: 'OK' };
}

function taskA(w: NightWriter): void {
  const j = w.journal;
  const fixKey = `${idOf(A)}#fix.tirion-1`;
  w.at(2);
  taskStarted(j, A, 1);
  w.at(3);
  j.append('planner', 'step.started', stepBase(A, 'brief'));
  cost(j, 'planner.finished', 'AZ-A', 120_000);
  j.append('planner', 'step.finished', { ...stepBase(A, 'brief'), status: 'done', result: { brief: 'b' } });
  w.at(5);
  stepDone(j, A, 'pin', { commit: 'd'.repeat(40) });
  w.at(10);
  j.append('fixer', 'step.started', stepBase(A, 'fix'));
  j.append('fixer', 'effect.started', { key: fixKey });
  j.append('tirion', 'tirion.started', { label: 'AZ-A' });
  cost(j, 'tirion.finished', 'AZ-A', 400_000);
  j.append('fixer', 'effect.done', { key: fixKey, result: { commit: null } });
  j.append('fixer', 'attempt.refused', { label: 'AZ-A', step: 'fix', attempt: 1, reason: REASONS.refused });
  j.append('tirion', 'tirion.started', { label: 'AZ-A' });
  w.at(20);
  j.append('drill', 'drill.pulled', { n: 1, signal: 'SIGKILL', planned: true });
  w.at(25);
  j.append('night', 'night.resumed', { startedAt: T0, tasksStarted: 1 });
  j.append('night', 'task.resumed', { task: idOf(A), label: 'AZ-A', step: 3, stepsFinished: 2, of: 6 });
  j.append('fixer', 'effect.done', { key: fixKey, result: { commit: null }, reconciled: true });
  w.at(30);
  j.append('tirion', 'tirion.started', { label: 'AZ-A' });
  cost(j, 'tirion.finished', 'AZ-A', 400_000);
  j.append('fixer', 'step.finished', { ...stepBase(A, 'fix'), status: 'done', result: { commit: 'e'.repeat(40) } });
  w.at(35);
  stepDone(j, A, 'verify', { pullRequest: 11, url: `${PULL}11` });
  w.at(40);
  stepDone(j, A, 'merge', mergeResult(11, MERGE_A));
  w.at(45);
  stepDone(j, A, 'record', { fixed: true, openIssues: 39 });
  w.at(46);
  taskFinished(j, A, 'merged', null, null);
}

function taskB(w: NightWriter): void {
  const j = w.journal;
  w.at(60);
  taskStarted(j, B, 2);
  cost(j, 'planner.finished', 'AZ-B', 90_000);
  stepDone(j, B, 'brief');
  stepDone(j, B, 'pin');
  w.at(80);
  j.append('tirion', 'tirion.started', { label: 'AZ-B' });
  cost(j, 'tirion.finished', 'AZ-B', 650_000);
  stepDone(j, B, 'fix');
  w.at(100);
  stepDone(j, B, 'verify', { pullRequest: 12, url: `${PULL}12` });
  w.at(110);
  stepDone(j, B, 'merge', mergeResult(12, MERGE_B));
  w.at(118);
  stepStop(j, B, 'record', 'needs-you', REASONS.notClosed);
  w.at(120);
  taskFinished(j, B, 'needs-you', REASONS.notClosed, 'record');
}

function laterTasks(w: NightWriter): void {
  const j = w.journal;
  w.at(130);
  taskStarted(j, C, 3);
  cost(j, 'planner.finished', 'AZ-C', 80_000);
  stepStop(j, C, 'brief', 'skipped', REASONS.skipped);
  taskFinished(j, C, 'skipped', REASONS.skipped, 'brief');
  w.at(140);
  j.append('night', 'task.dropped', { label: 'AZ-E', reason: 'no longer open' });
  w.at(150);
  taskStarted(j, D, 4);
  cost(j, 'planner.finished', 'AZ-D', 100_000);
  stepDone(j, D, 'brief');
  stepDone(j, D, 'pin');
  stepDone(j, D, 'fix');
  w.at(200);
  stepStop(j, D, 'verify', 'needs-you', REASONS.gate, { pullRequest: 14, url: `${PULL}14` });
  taskFinished(j, D, 'needs-you', REASONS.gate, 'verify');
}

/** Writes the night described above; `finish: false` leaves it unfinished, D open. */
export function writeNight(dir: string, opts: { finish?: boolean } = {}): NightWriter {
  const w = openNight(dir);
  const j = w.journal;
  j.append('night', 'night.started', {
    startedAt: T0,
    deadline: '2026-12-22T00:00:00.000Z',
    openIssues: ISSUES_BEFORE,
    drills: ['2026-12-21T14:20:00.000Z', '2026-12-21T14:50:00.000Z'],
  });
  w.at(1);
  j.append('night', 'queue.filled', { total: 5, issues: [A, B, C, D, E] as unknown as JsonObject[] });
  taskA(w);
  w.at(50);
  j.append('drill', 'drill.pulled', { n: 2, signal: 'SIGKILL', planned: true });
  w.at(52);
  j.append('night', 'night.resumed', { startedAt: T0, tasksStarted: 1 });
  taskB(w);
  w.at(125);
  j.append('night', 'night.resumed', { startedAt: T0, tasksStarted: 2 });
  if (opts.finish === false) {
    w.at(150);
    taskStarted(j, D, 4);
    return w;
  }
  laterTasks(w);
  w.at(390);
  j.append('night', 'night.finished', { reason: 'deadline', tasks: { merged: 1, skipped: 1, needsYou: 2 } });
  return w;
}

/** What the Reporter would journal after the night: the open issues on the base branch. */
export function appendCounted(w: NightWriter, open = COUNTED): void {
  w.at(395);
  w.journal.append('reporter', 'issues.counted', { open, branch: 'main' });
}
