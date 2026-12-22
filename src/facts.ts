import { costSummary } from './cost.js';
import { ZERO_HASH, type JournalEntry } from './journal.js';
import { isRecord, SHA40, type JsonRecord } from './json.js';
import { repeatedWork } from './night-state.js';
import { STEPS } from './steps.js';

/** Where the report links to; none of it changes a number. */
export interface ReportLinks {
  /** `owner/name` on GitHub. */
  repo: string;
  baseBranch: string;
  sonarHost: string;
  sonarProject: string;
}

export interface IssueRef {
  issue: string;
  rule: string;
  file: string;
  line: number | null;
  /** The issue on SonarQube; `null` without a host, a project or a key. */
  issueUrl: string | null;
}

export interface MergedFact extends IssueRef {
  pullRequest: number | null;
  url: string | null;
  analysisUrl: string | null;
  gate: string;
  mergeSha: string;
  commitUrl: string | null;
  /** Step `record` finished done with `fixed: true`. */
  confirmed: boolean;
  time: string;
}

export interface SkippedFact extends IssueRef {
  reason: string;
  time: string;
}

export interface NeedsYouFact extends IssueRef {
  step: string | null;
  reason: string;
  pullRequest: number | null;
  url: string | null;
  /** Its merge had landed before the task stopped. */
  merged: boolean;
  time: string;
}

export interface UndoneFact extends IssueRef {
  step: string;
  attempt: number | null;
  reason: string;
  time: string;
}

export interface DrillFact {
  n: number | null;
  signal: string | null;
  planned: boolean;
  time: string;
  resumed: boolean;
  resumedAt: string | null;
  /** 1-based step the task resumed from; `null` when the drill fell between two tasks. */
  step: number | null;
  of: number | null;
  stepName: string | null;
  task: string | null;
  repeated: number;
}

export interface NightFacts {
  started: boolean;
  startedAt: string | null;
  endedAt: string | null;
  hours: number;
  finished: boolean;
  stopReason: string | null;
  rootHash: string;
  lines: number;
  openTask: boolean;
  merged: MergedFact[];
  skipped: SkippedFact[];
  needsYou: NeedsYouFact[];
  dropped: number;
  undone: UndoneFact[];
  flakySuites: number;
  drills: DrillFact[];
  drillsPlanned: number | null;
  unplannedRestarts: number;
  repeated: number;
  issues: { before: number | null; after: number | null; afterAt: string | null; branch: string };
  cost: { usd: number; runs: number; unaccounted: number };
}

interface TaskTrack {
  ref: IssueRef;
  merge?: JournalEntry;
  record?: JournalEntry;
  stop?: JournalEntry;
  finished?: JournalEntry;
}

const HOUR_MS = 3_600_000;

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The value when it is an ISO-8601 date and time, else `null`. */
function isoDate(value: unknown): string | null {
  return typeof value === 'string' && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
}

function int(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function resultOf(entry: JournalEntry | undefined): JsonRecord {
  const result = entry?.data.result;
  return isRecord(result) ? result : {};
}

function trimSlash(text: string): string {
  return text.endsWith('/') ? text.slice(0, -1) : text;
}

function issueUrl(links: ReportLinks, key: string): string | null {
  if (key === '' || links.sonarHost === '' || links.sonarProject === '') return null;
  const id = encodeURIComponent(links.sonarProject);
  const issue = encodeURIComponent(key);
  return `${trimSlash(links.sonarHost)}/project/issues?id=${id}&issues=${issue}&open=${issue}`;
}

function refOf(issue: unknown, label: string, links: ReportLinks): IssueRef {
  const rec = isRecord(issue) ? issue : {};
  const key = str(rec.key) ?? label;
  return { issue: key, rule: str(rec.rule) ?? '', file: str(rec.file) ?? '', line: int(rec.startLine), issueUrl: issueUrl(links, key) };
}

function trackOf(tracks: Map<string, TaskTrack>, entry: JournalEntry): TaskTrack | undefined {
  const id = str(entry.data.task);
  return id === null ? undefined : tracks.get(id);
}

function noteStep(track: TaskTrack, entry: JournalEntry): void {
  const { step, status } = entry.data;
  if (status === 'stop') track.stop = entry;
  if (status !== 'done') return;
  if (step === 'merge') track.merge = entry;
  else if (step === 'record') track.record = entry;
}

function noteFinished(tracks: Map<string, TaskTrack>, entry: JournalEntry, links: ReportLinks): void {
  const known = trackOf(tracks, entry);
  if (known !== undefined) {
    known.finished = entry;
    return;
  }
  const label = str(entry.data.label) ?? '';
  tracks.set(str(entry.data.task) ?? `#${entry.seq}`, { ref: refOf(undefined, label, links), finished: entry });
}

/** Every task of the night by task id, in the order they started, with the entries the report needs. */
function collectTasks(
  entries: readonly JournalEntry[],
  links: ReportLinks,
): { tasks: Map<string, TaskTrack>; byLabel: Map<string, IssueRef> } {
  const tasks = new Map<string, TaskTrack>();
  const byLabel = new Map<string, IssueRef>();
  for (const entry of entries) {
    if (entry.event === 'task.started') {
      const label = str(entry.data.label) ?? '';
      const ref = refOf(entry.data.issue, label, links);
      tasks.set(str(entry.data.task) ?? `#${entry.seq}`, { ref });
      byLabel.set(label, ref);
    } else if (entry.event === 'step.finished') {
      const track = trackOf(tasks, entry);
      if (track !== undefined) noteStep(track, entry);
    } else if (entry.event === 'task.finished') {
      noteFinished(tasks, entry, links);
    }
  }
  return { tasks, byLabel };
}

function analysisUrl(links: ReportLinks, pullRequest: number | null): string | null {
  if (pullRequest === null || links.sonarHost === '' || links.sonarProject === '') return null;
  const id = encodeURIComponent(links.sonarProject);
  return `${trimSlash(links.sonarHost)}/dashboard?id=${id}&pullRequest=${encodeURIComponent(String(pullRequest))}`;
}

function commitUrl(links: ReportLinks, sha: string): string | null {
  if (!SHA40.test(sha) || !links.repo.includes('/')) return null;
  const repo = links.repo.split('/').map((part) => encodeURIComponent(part)).join('/');
  return `https://github.com/${repo}/commit/${sha}`;
}

function mergedFact(track: TaskTrack, merge: JournalEntry, links: ReportLinks): MergedFact {
  const result = resultOf(merge);
  const pullRequest = int(result.pullRequest);
  const mergeSha = str(result.mergeSha) ?? '';
  return {
    ...track.ref,
    pullRequest,
    url: str(result.url),
    analysisUrl: analysisUrl(links, pullRequest),
    gate: str(result.gate) ?? '',
    mergeSha,
    commitUrl: commitUrl(links, mergeSha),
    confirmed: resultOf(track.record).fixed === true,
    time: merge.t,
  };
}

function needsYouFact(track: TaskTrack, finished: JournalEntry): NeedsYouFact {
  const stop = resultOf(track.stop);
  const merge = resultOf(track.merge);
  return {
    ...track.ref,
    step: str(finished.data.step),
    reason: str(finished.data.reason) ?? '',
    pullRequest: int(stop.pullRequest) ?? int(merge.pullRequest),
    url: str(stop.url) ?? str(merge.url),
    merged: track.merge !== undefined,
    time: finished.t,
  };
}

interface Outcomes {
  merged: MergedFact[];
  skipped: SkippedFact[];
  needsYou: NeedsYouFact[];
  openTask: boolean;
}

function outcomes(tasks: Map<string, TaskTrack>, links: ReportLinks): Outcomes {
  const out: Outcomes = { merged: [], skipped: [], needsYou: [], openTask: false };
  for (const track of tasks.values()) {
    // A merge that landed is listed even when the journal ends before its task finished.
    if (track.merge !== undefined) out.merged.push(mergedFact(track, track.merge, links));
    const { finished } = track;
    if (finished === undefined) {
      out.openTask = true;
      continue;
    }
    const outcome = finished.data.outcome;
    if (outcome === 'skipped') out.skipped.push({ ...track.ref, reason: str(finished.data.reason) ?? '', time: finished.t });
    else if (outcome !== 'merged') out.needsYou.push(needsYouFact(track, finished));
  }
  return out;
}

function undoneFacts(entries: readonly JournalEntry[], byLabel: Map<string, IssueRef>, links: ReportLinks): UndoneFact[] {
  const out: UndoneFact[] = [];
  for (const entry of entries) {
    if (entry.event !== 'attempt.refused') continue;
    const label = str(entry.data.label) ?? '';
    out.push({
      ...(byLabel.get(label) ?? refOf(undefined, label, links)),
      step: str(entry.data.step) ?? '',
      attempt: int(entry.data.attempt),
      reason: str(entry.data.reason) ?? '',
      time: entry.t,
    });
  }
  return out;
}

/** Indexes of the entries with this event. */
function indexesOf(entries: readonly JournalEntry[], event: string): number[] {
  const out: number[] = [];
  for (const [i, entry] of entries.entries()) if (entry.event === event) out.push(i);
  return out;
}

function firstAfter(list: readonly number[], index: number, claimed: ReadonlySet<number> = new Set()): number | undefined {
  return list.find((i) => i > index && !claimed.has(i));
}

function drillOf(entries: readonly JournalEntry[], at: number, resume: number | undefined, resumes: readonly number[]): DrillFact {
  const pulled = entries[at]!;
  const drill: DrillFact = {
    n: int(pulled.data.n),
    signal: str(pulled.data.signal),
    planned: pulled.data.planned === true,
    time: isoDate(pulled.data.pulledAt) ?? pulled.t,
    resumed: resume !== undefined,
    resumedAt: null,
    step: null,
    of: null,
    stepName: null,
    task: null,
    repeated: 0,
  };
  if (resume === undefined) return drill;
  drill.resumedAt = entries[resume]!.t;
  const next = firstAfter(resumes, resume) ?? entries.length;
  const taskResumed = entries.slice(resume + 1, next).find((e) => e.event === 'task.resumed');
  if (taskResumed === undefined) return drill;
  drill.step = int(taskResumed.data.step);
  drill.of = int(taskResumed.data.of);
  drill.stepName = drill.step === null ? null : (STEPS[drill.step - 1] ?? null);
  drill.task = str(taskResumed.data.task);
  if (drill.task !== null) {
    const work = repeatedWork(entries, drill.task);
    drill.repeated = work.sideEffects + work.steps;
  }
  return drill;
}

/** Each drill answered by the first `night.resumed` after it that answers no earlier drill. */
function drillFacts(entries: readonly JournalEntry[]): { drills: DrillFact[]; unplannedRestarts: number } {
  const resumes = indexesOf(entries, 'night.resumed');
  const claimed = new Set<number>();
  const drills: DrillFact[] = [];
  for (const at of indexesOf(entries, 'drill.pulled')) {
    const resume = firstAfter(resumes, at, claimed);
    if (resume !== undefined) claimed.add(resume);
    drills.push(drillOf(entries, at, resume, resumes));
  }
  return { drills, unplannedRestarts: resumes.length - claimed.size };
}

function issueCounts(entries: readonly JournalEntry[], started: JournalEntry | undefined, links: ReportLinks): NightFacts['issues'] {
  const before = num(started?.data.openIssues);
  const counted = entries.findLast((e) => e.event === 'issues.counted' && num(e.data.open) !== null);
  if (counted !== undefined) {
    return { before, after: num(counted.data.open), afterAt: counted.t, branch: str(counted.data.branch) ?? links.baseBranch };
  }
  const recorded = entries.findLast(
    (e) => e.event === 'step.finished' && e.data.step === 'record' && e.data.status === 'done' && num(resultOf(e).openIssues) !== null,
  );
  if (recorded === undefined) return { before, after: null, afterAt: null, branch: links.baseBranch };
  return { before, after: num(resultOf(recorded).openIssues), afterAt: recorded.t, branch: links.baseBranch };
}

function hoursBetween(start: string | null, end: string | null): number {
  const ms = Date.parse(end ?? '') - Date.parse(start ?? '');
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  // Rounded down: a night of 5.99 hours is no six-hour night.
  return Math.floor(ms / (HOUR_MS / 10)) / 10;
}

function drillsPlanned(started: JournalEntry | undefined): number | null {
  const planned = started?.data.drills;
  return Array.isArray(planned) ? planned.length : null;
}

/** Everything the morning report says, from the journal entries alone. */
export function nightFacts(entries: readonly JournalEntry[], links: ReportLinks): NightFacts {
  const started = entries.find((e) => e.event === 'night.started');
  const finished = entries.find((e) => e.event === 'night.finished');
  const startedAt = str(started?.data.startedAt) ?? started?.t ?? entries[0]?.t ?? null;
  const endedAt = finished?.t ?? entries.at(-1)?.t ?? null;
  const { tasks, byLabel } = collectTasks(entries, links);
  const { merged, skipped, needsYou, openTask } = outcomes(tasks, links);
  const { drills, unplannedRestarts } = drillFacts(entries);
  const work = repeatedWork(entries);
  const cost = costSummary(entries);
  return {
    started: started !== undefined,
    startedAt,
    endedAt,
    hours: hoursBetween(startedAt, endedAt),
    finished: finished !== undefined,
    stopReason: str(finished?.data.reason),
    rootHash: entries.at(-1)?.hash ?? ZERO_HASH,
    lines: entries.length,
    openTask,
    merged,
    skipped,
    needsYou,
    dropped: entries.filter((e) => e.event === 'task.dropped').length,
    undone: undoneFacts(entries, byLabel, links),
    flakySuites: entries.filter((e) => e.event === 'suite.flaky').length,
    drills,
    drillsPlanned: drillsPlanned(started),
    unplannedRestarts,
    repeated: work.sideEffects + work.steps,
    issues: issueCounts(entries, started, links),
    cost: { usd: Math.round(cost.totalUsdMicros / 10_000) / 100, runs: cost.runs, unaccounted: cost.unaccountedRuns },
  };
}
