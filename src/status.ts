import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { LamplighterConfig } from './config.js';
import { crewAlive, readCrew, type CrewRecord } from './crew-lock.js';
import { readDrillRecords } from './drill.js';
import { nightFacts, type DrillFact } from './facts.js';
import { readJournal } from './journal-file.js';
import { LOG_FILE, type JournalEntry } from './journal.js';
import { reportLinks } from './night-paths.js';
import { nextStep, replayNight } from './night-state.js';
import { STEPS, taskId } from './steps.js';

export type NightRunState = 'running' | 'crew down' | 'finished';

export interface OpenTaskStatus {
  issue: string;
  rule: string;
  file: string;
  line: number | null;
  step: number;
  of: number;
  stepName: string;
}

export interface DrillStatus {
  n: number;
  plannedAt: string;
  state: 'pulled' | 'failed' | 'waiting';
  pulledAt: string | null;
  resumed: boolean;
  /** 1-based step the task resumed from; `null` between two tasks or before the resume. */
  resumedFromStep: number | null;
}

export interface NightStatus {
  night: string;
  state: NightRunState;
  stopReason: string | null;
  startedAt: string | null;
  deadline: string | null;
  /** Hours so far, rounded down to 0.1. */
  hours: number;
  tasks: { merged: number; skipped: number; needsYou: number; dropped: number };
  openTask: OpenTaskStatus | null;
  drills: DrillStatus[];
  unplannedRestarts: number;
  repeated: number;
  costUsd: number;
  chain: { ok: boolean; lines: number; torn: boolean; firstBadLine: number | null; reason: string | null };
  lastLog: string | null;
}

export interface StatusOptions {
  alive?: (record: CrewRecord) => boolean;
}

const HOUR_MS = 3_600_000;

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function lastLogLine(dir: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(dir, LOG_FILE), 'utf8');
  } catch {
    return null;
  }
  return text.split('\n').findLast((line) => line.trim() !== '') ?? null;
}

function openTaskOf(entries: readonly JournalEntry[]): OpenTaskStatus | null {
  const task = replayNight(entries).openTask;
  if (task === undefined) return null;
  const of = STEPS.length;
  const step = Math.min(nextStep(entries, taskId(task)), of);
  return {
    issue: task.issue.key,
    rule: task.issue.rule,
    file: task.issue.file,
    line: task.issue.startLine ?? null,
    step,
    of,
    stepName: STEPS[step - 1] ?? '',
  };
}

function drillStatus(dir: string, planned: unknown, facts: readonly DrillFact[]): DrillStatus[] {
  const moments = Array.isArray(planned) ? planned.filter((p): p is string => typeof p === 'string') : [];
  const records = readDrillRecords(dir);
  const failed = new Set(records.filter((r) => r.phase === 'failed').map((r) => r.n));
  // A plug the drill pulled while the crew is down: the crew journals it only when it is back.
  const pulled = new Map(records.filter((r) => r.phase === 'pulled').map((r) => [r.n, r.at]));
  return moments.map((plannedAt, i): DrillStatus => {
    const n = i + 1;
    const fact = facts.find((d) => d.n === n);
    if (fact !== undefined) {
      return { n, plannedAt, state: 'pulled', pulledAt: fact.time, resumed: fact.resumed, resumedFromStep: fact.step };
    }
    const pulledAt = pulled.get(n);
    if (pulledAt !== undefined) return { n, plannedAt, state: 'pulled', pulledAt, resumed: false, resumedFromStep: null };
    return { n, plannedAt, state: failed.has(n) ? 'failed' : 'waiting', pulledAt: null, resumed: false, resumedFromStep: null };
  });
}

function runState(dir: string, finished: boolean, opts: StatusOptions): NightRunState {
  if (finished) return 'finished';
  const crew = readCrew(dir);
  const alive = opts.alive ?? ((record: CrewRecord) => crewAlive(record));
  return crew !== undefined && alive(crew) ? 'running' : 'crew down';
}

function hoursSoFar(startedAt: string | null, until: number): number {
  const ms = until - Date.parse(startedAt ?? '');
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.floor(ms / (HOUR_MS / 10)) / 10;
}

/** The night in `dir` as it is now, from its files only; nothing is written. */
export function nightStatus(dir: string, config: LamplighterConfig, now: Date, opts: StatusOptions = {}): NightStatus {
  const { entries, check, torn } = readJournal(dir);
  const facts = nightFacts(entries, reportLinks(config));
  const started = entries.find((e) => e.event === 'night.started');
  return {
    night: basename(resolve(dir)),
    state: runState(dir, facts.finished, opts),
    stopReason: facts.stopReason,
    startedAt: facts.startedAt,
    deadline: str(started?.data.deadline),
    hours: facts.finished ? facts.hours : hoursSoFar(facts.startedAt, now.getTime()),
    tasks: { merged: facts.merged.length, skipped: facts.skipped.length, needsYou: facts.needsYou.length, dropped: facts.dropped },
    openTask: openTaskOf(entries),
    drills: drillStatus(dir, started?.data.drills, facts.drills),
    unplannedRestarts: facts.unplannedRestarts,
    repeated: facts.repeated,
    costUsd: facts.cost.usd,
    chain: { ok: check.ok, lines: check.lines, torn, firstBadLine: check.firstBadSeq ?? null, reason: check.reason ?? null },
    lastLog: lastLogLine(dir),
  };
}

function stateLine(status: NightStatus): string {
  if (status.state !== 'finished') return status.state;
  return `finished: ${status.stopReason ?? 'unknown'}`;
}

function openTaskLine(task: OpenTaskStatus | null): string {
  if (task === null) return 'open task: none';
  const where = task.line === null ? task.file : `${task.file} line ${task.line}`;
  return `open task: ${task.rule} in ${where}, step ${task.step} of ${task.of} (${task.stepName})`;
}

function drillLine(drill: DrillStatus): string {
  const head = `drill ${drill.n}: planned ${drill.plannedAt}`;
  if (drill.state === 'waiting') return `${head}, waiting`;
  if (drill.state === 'failed') return `${head}, failed (the crew outlived the signal)`;
  const pulled = `${head}, pulled ${drill.pulledAt ?? ''}`;
  if (!drill.resumed) return `${pulled}, not resumed yet`;
  if (drill.resumedFromStep === null) return `${pulled}, resumed between tasks`;
  return `${pulled}, resumed from step ${drill.resumedFromStep}`;
}

function chainLine(chain: NightStatus['chain']): string {
  const torn = chain.torn ? ' and a line being written' : '';
  if (chain.ok) return `chain: ok, ${chain.lines} lines${torn}`;
  if (chain.lines === 0 && chain.reason === 'file cannot be read') return 'chain: no journal yet';
  return `chain: broken at line ${chain.firstBadLine ?? 0}: ${chain.reason ?? 'unknown'}`;
}

/** The status as text, one fact per line. */
export function statusLines(status: NightStatus): string[] {
  const t = status.tasks;
  const drills = status.drills.length === 0 ? ['drills: none planned'] : status.drills.map((d) => drillLine(d));
  return [
    `night: ${status.night}`,
    `state: ${stateLine(status)}`,
    `started: ${status.startedAt ?? 'not yet'}`,
    `deadline: ${status.deadline ?? 'unknown'}`,
    `hours so far: ${status.hours.toFixed(1)}`,
    `tasks: merged ${t.merged}, skipped ${t.skipped}, needs you ${t.needsYou}, dropped ${t.dropped}`,
    openTaskLine(status.openTask),
    ...drills,
    `restarts that were no drill: ${status.unplannedRestarts}`,
    `side effects repeated: ${status.repeated}`,
    `cost: ${status.costUsd.toFixed(2)} USD`,
    chainLine(status.chain),
    `last log: ${status.lastLog ?? 'none'}`,
  ];
}
