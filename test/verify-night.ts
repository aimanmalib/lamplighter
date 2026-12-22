import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LamplighterConfig } from '../src/config.js';
import type { MergedPullRequest, PullRequest } from '../src/github.js';
import { GitHubError } from '../src/github.js';
import { Journal, type JsonObject } from '../src/journal.js';
import { writeReport } from '../src/report-files.js';
import { SonarError, type IssueState, type PullRequestAnalysis, type SonarIssue } from '../src/sonar.js';
import type { RemoteDeps } from '../src/verify-remote.js';
import { fakeIssue } from './crew-fakes.js';
import { testConfig } from './helpers.js';
import { LINKS, stepDone, stepStop, T0, taskFinished, taskStarted } from './night-journal.js';

/**
 * A good night, written with the real `Journal` and a fake clock: A merged as pull request 11 and confirmed; drill 1
 * pulled and resumed; B merged as pull request 12, but SonarQube still lists it (not confirmed); drill 2 pulled and
 * resumed; six hours long; report and SHA256SUMS written.
 */
export const A = fakeIssue('AZ-A', { file: 'src/a.ts', startLine: 12 });
export const B = fakeIssue('AZ-B', { rule: 'typescript:S1128', file: 'src/b.ts', startLine: 3 });
export const HEAD_A = 'a1'.repeat(20);
export const HEAD_B = 'b2'.repeat(20);
export const MERGE_A = '1a'.repeat(20);
export const MERGE_B = '2b'.repeat(20);
export const OTHER = 'ee'.repeat(20);
export const MIN_HOURS = 6;
export const MAX_RECEIPT_AGE = 60;

const T0_MS = Date.parse(T0);

export function iso(minutes: number, seconds = 0): string {
  return new Date(T0_MS + minutes * 60_000 + seconds * 1000).toISOString();
}

/** GitHub's form: whole seconds. */
export function githubTime(minutes: number, seconds = 0): string {
  return iso(minutes, seconds).replace('.000Z', 'Z');
}

export const MERGED_AT_A = githubTime(40, 30);
export const MERGED_AT_B = githubTime(110, 20);

export interface NightOptions {
  /** Minutes after T0 of `night.finished`; 360 by default. */
  endMinutes?: number;
  /** Extra fields of `night.started`. */
  header?: JsonObject;
  /** Fields that replace those of A's receipt; `null` writes none. */
  receiptA?: JsonObject | null;
  /** Called before `night.finished`. */
  before?: (journal: Journal) => void;
}

interface TaskSpec {
  issue: SonarIssue;
  number: number;
  start: number;
  pr: number;
  head: string;
  mergeSha: string;
  mergedAt: string;
  fixed: boolean;
  receipt?: JsonObject | null;
}

function writeTask(j: Journal, at: (minutes: number) => void, s: TaskSpec): void {
  at(s.start);
  taskStarted(j, s.issue, s.number);
  stepDone(j, s.issue, 'brief', { brief: 'b' });
  stepDone(j, s.issue, 'pin', { commit: 'd'.repeat(40) });
  stepDone(j, s.issue, 'fix', { commit: s.head });
  at(s.start + 30);
  const url = `https://github.com/crew-owner/target/pull/${s.pr}`;
  stepDone(j, s.issue, 'verify', { pullRequest: s.pr, url, headSha: s.head, taskId: 'T'.concat(String(s.pr)) });
  at(s.start + 38);
  const fetchedAt = iso(s.start + 38);
  if (s.receipt !== null) {
    const receipt = { label: s.issue.key, pullRequest: s.pr, analysis: 'AN', revision: s.head, status: 'OK', fetchedAt, executedAt: fetchedAt };
    j.append('gatekeeper', 'gate.receipt', { ...receipt, ...s.receipt });
  }
  const result = { pullRequest: s.pr, url, mergeSha: s.mergeSha, mergedAt: s.mergedAt, revision: s.head, analysis: 'AN', gate: 'OK', fetchedAt };
  stepDone(j, s.issue, 'merge', { ...result, executedAt: fetchedAt });
  at(s.start + 45);
  if (s.fixed) {
    stepDone(j, s.issue, 'record', { fixed: true, openIssues: 1 });
    taskFinished(j, s.issue, 'merged', null, null);
  } else {
    stepStop(j, s.issue, 'record', 'needs-you', 'merged, but SonarQube still lists the issue');
    taskFinished(j, s.issue, 'needs-you', 'merged, but SonarQube still lists the issue', 'record');
  }
}

/** Writes `SHA256SUMS` for `names` in `dir`. */
export function writeSums(dir: string, names: readonly string[] = ['run.jsonl', 'MORNING-REPORT.md']): void {
  const lines = names.map((name) => `${createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')}  ${name}`);
  writeFileSync(join(dir, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

export function writeGoodNight(dir: string, opts: NightOptions = {}): void {
  let now = T0_MS;
  const at = (minutes: number): void => {
    now = T0_MS + minutes * 60_000;
  };
  const j = Journal.open(dir, { now: () => new Date(now) });
  j.append('night', 'night.started', {
    night: 'test-night',
    startedAt: T0,
    openIssues: 2,
    drills: [iso(50), iso(130)],
    target: { repo: 'crew-owner/target', branch: 'main', baseSha: 'b'.repeat(40) },
    ...opts.header,
  });
  at(1);
  j.append('night', 'queue.filled', { total: 2, issues: [A, B] as unknown as JsonObject[] });
  writeTask(j, at, { issue: A, number: 1, start: 2, pr: 11, head: HEAD_A, mergeSha: MERGE_A, mergedAt: MERGED_AT_A, fixed: true, receipt: opts.receiptA });
  at(50);
  j.append('drill', 'drill.pulled', { n: 1, signal: 'SIGKILL', planned: true, plannedAt: iso(50), pulledAt: iso(50) });
  at(52);
  j.append('night', 'night.resumed', { startedAt: T0, tasksStarted: 1 });
  writeTask(j, at, { issue: B, number: 2, start: 72, pr: 12, head: HEAD_B, mergeSha: MERGE_B, mergedAt: MERGED_AT_B, fixed: false });
  at(130);
  j.append('drill', 'drill.pulled', { n: 2, signal: 'SIGKILL', planned: true, plannedAt: iso(130), pulledAt: iso(130) });
  at(132);
  j.append('night', 'night.resumed', { startedAt: T0, tasksStarted: 2 });
  opts.before?.(j);
  at(opts.endMinutes ?? 360);
  j.append('night', 'night.finished', { reason: 'deadline', tasks: { merged: 1, needsYou: 1 } });
  writeReport(dir, { links: LINKS, locale: 'en', defaultLocale: 'en', timeZone: 'UTC' });
  writeSums(dir);
}

/** The settings verify reads, set here and not taken from the shipped file. */
export function verifyConfig(): LamplighterConfig {
  const cfg = testConfig();
  cfg.target.baseBranch = 'main';
  cfg.night = { ...cfg.night, minHours: MIN_HOURS };
  cfg.limits = { ...cfg.limits, maxReceiptAgeSeconds: MAX_RECEIPT_AGE };
  return cfg;
}

function view(number: number, headSha: string, mergeSha: string, mergedAt: string): PullRequest {
  return { number, url: `https://github.com/crew-owner/target/pull/${number}`, state: 'MERGED', headSha, mergeSha, mergedAt };
}

function issueState(issue: SonarIssue, open: boolean): IssueState {
  return open ? { issue, open, status: 'OPEN' } : { issue, open, status: 'CLOSED', resolution: 'FIXED' };
}

export interface FakeRemote {
  deps: RemoteDeps;
  sonarPrs: Map<string, PullRequestAnalysis>;
  sonarDown: boolean;
  issues: Map<string, IssueState>;
  views: Map<number, PullRequest>;
  merged: MergedPullRequest[];
  calls: number;
  maxInFlight: number;
}

/** SonarQube and GitHub agreeing with the good night; each answer comes a moment later. */
export function fakeRemote(): FakeRemote {
  let inFlight = 0;
  const fake: FakeRemote = {
    deps: undefined as unknown as RemoteDeps,
    sonarPrs: new Map([
      ['11', { key: '11', qualityGateStatus: 'OK', commitSha: HEAD_A }],
      ['12', { key: '12', qualityGateStatus: 'OK', commitSha: HEAD_B }],
    ]),
    sonarDown: false,
    issues: new Map([
      ['AZ-A', issueState(A, false)],
      ['AZ-B', issueState(B, true)],
    ]),
    views: new Map([
      [11, view(11, HEAD_A, MERGE_A, MERGED_AT_A)],
      [12, view(12, HEAD_B, MERGE_B, MERGED_AT_B)],
    ]),
    merged: [
      { number: 11, headBranch: 'crew/az-a', mergedAt: MERGED_AT_A },
      { number: 12, headBranch: 'crew/az-b', mergedAt: MERGED_AT_B },
    ],
    calls: 0,
    maxInFlight: 0,
  };
  const answer = async <T>(value: () => T): Promise<T> => {
    fake.calls += 1;
    inFlight += 1;
    fake.maxInFlight = Math.max(fake.maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 2));
    inFlight -= 1;
    return value();
  };
  fake.deps = {
    sonar: {
      pullRequest: (key) =>
        answer(() => {
          if (fake.sonarDown) throw new SonarError('GET api/project_pull_requests/list failed: HTTP 503', 503);
          return fake.sonarPrs.get(key);
        }),
      issue: (key) => answer(() => fake.issues.get(key)),
    },
    github: {
      viewPullRequest: (number) =>
        answer(() => {
          const found = fake.views.get(number);
          if (found === undefined) throw new GitHubError('gh pr view failed (exit 1)');
          return found;
        }),
      mergedPullRequests: () => answer(() => fake.merged),
    },
  };
  return fake;
}
