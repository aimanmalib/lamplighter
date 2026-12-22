import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, normalize, sep } from 'node:path';
import type { LamplighterConfig } from './config.js';
import { nightFacts, type NightFacts } from './facts.js';
import { readJournal, type JournalRead } from './journal-file.js';
import type { JournalEntry } from './journal.js';
import { isRecord } from './json.js';
import { repeatedWork } from './night-state.js';
import { REPORT_BASE } from './report-files.js';
import { remoteChecks, skippedRemote, type RemoteDeps } from './verify-remote.js';

export type CheckStatus = 'pass' | 'fail' | 'note' | 'skipped';

/** One check of `npm run verify`. */
export interface Check {
  id: string;
  status: CheckStatus;
  text: string;
}

/** A merge the journal records: step `merge` finished done. */
export interface MergeRecord {
  seq: number;
  task: string;
  /** The issue key. */
  issue: string;
  pullRequest: number | null;
  revision: string | null;
  mergeSha: string | null;
  mergedAt: string | null;
  /** Step `record` of the task finished done with `fixed: true`: the report counts the issue as fixed. */
  confirmed: boolean;
}

/** From the night's start to its last line. */
export interface NightWindow {
  start: string | null;
  end: string | null;
}

export interface Verdict {
  checks: Check[];
  merges: number;
  /** SonarQube and GitHub were asked. */
  asked: boolean;
}

export const SUMS_FILE = 'SHA256SUMS';
const HOUR_MS = 3_600_000;
/** GitHub's times have whole seconds. */
const SLACK_MS = 1000;
const SUM_LINE = /^([0-9a-f]{64}) {2}(.+)$/;
const LABELS: Readonly<Record<CheckStatus, string>> = { pass: 'pass', fail: 'FAIL', note: 'note', skipped: 'skip' };

function check(id: string, status: CheckStatus, text: string): Check {
  return { id, status, text };
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function int(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/** Every merge in the journal, in journal order. */
export function collectMerges(entries: readonly JournalEntry[]): MergeRecord[] {
  const merges: MergeRecord[] = [];
  const confirmed = new Set<string>();
  for (const e of entries) {
    if (e.event !== 'step.finished' || e.data.status !== 'done') continue;
    const result = isRecord(e.data.result) ? e.data.result : {};
    const task = str(e.data.task) ?? '';
    if (e.data.step === 'record' && result.fixed === true) confirmed.add(task);
    if (e.data.step !== 'merge') continue;
    merges.push({
      seq: e.seq,
      task,
      issue: str(e.data.label) ?? str(e.data.issue) ?? '',
      pullRequest: int(result.pullRequest),
      revision: str(result.revision),
      mergeSha: str(result.mergeSha),
      mergedAt: str(result.mergedAt),
      confirmed: false,
    });
  }
  for (const merge of merges) merge.confirmed = confirmed.has(merge.task);
  return merges;
}

function chainCheck(read: JournalRead): Check {
  const { check: chain, torn, entries } = read;
  if (!chain.ok) {
    const at = chain.firstBadSeq ?? 0;
    return check('chain', 'fail', `broken at line ${at + 1}: ${chain.reason ?? 'unknown'}; the other checks read the ${entries.length} good lines`);
  }
  if (torn) return check('chain', 'fail', `${chain.lines} complete lines, but the last line is torn`);
  return check('chain', 'pass', `${chain.lines} lines, root hash ${chain.rootHash}`);
}

function hoursCheck(entries: readonly JournalEntry[], facts: NightFacts, minHours: number): Check {
  const finished = entries.find((e) => e.event === 'night.finished');
  if (finished === undefined) return check('hours', 'fail', 'the night has no night.finished');
  const ms = Date.parse(finished.t) - Date.parse(facts.startedAt ?? '');
  if (!Number.isFinite(ms)) return check('hours', 'fail', 'the start of the night cannot be read');
  // Rounded down: 5.999 hours is shown as 5.99, never as 6.00.
  const hours = (Math.floor(ms / (HOUR_MS / 100)) / 100).toFixed(2);
  const text = `${hours} hours from ${facts.startedAt ?? ''} to ${finished.t}; at least ${minHours} required`;
  return check('hours', ms >= minHours * HOUR_MS ? 'pass' : 'fail', text);
}

function silenceCheck(entries: readonly JournalEntry[]): Check {
  let longest: { ms: number; from: string; to: string } | undefined;
  let previous: JournalEntry | undefined;
  for (const entry of entries) {
    if (previous !== undefined) {
      const ms = Date.parse(entry.t) - Date.parse(previous.t);
      if (longest === undefined || ms > longest.ms) longest = { ms, from: previous.t, to: entry.t };
    }
    previous = entry;
  }
  if (longest === undefined) return check('silence', 'note', 'fewer than two journal lines');
  const minutes = (longest.ms / 60_000).toFixed(1);
  return check('silence', 'note', `longest time without a journal line: ${minutes} minutes, from ${longest.from} to ${longest.to}`);
}

function handsCheck(entries: readonly JournalEntry[]): Check {
  const human = entries.find((e) => e.event.startsWith('human') || e.actor.startsWith('human'));
  if (human === undefined) return check('hands', 'pass', 'no event or actor starts with human');
  return check('hands', 'fail', `line ${human.seq + 1}: actor ${human.actor}, event ${human.event}`);
}

function repeatsCheck(entries: readonly JournalEntry[]): Check {
  const work = repeatedWork(entries);
  const text = `side effects repeated ${work.sideEffects}, steps repeated ${work.steps}`;
  return check('repeats', work.sideEffects + work.steps === 0 ? 'pass' : 'fail', text);
}

function drillsCheck(facts: NightFacts): Check {
  const pulled = facts.drills.length;
  const planned = facts.drillsPlanned ?? 0;
  const unresumed = facts.drills.filter((d) => !d.resumed).length;
  const problems: string[] = [];
  if (pulled === 0) problems.push('no drill was pulled');
  if (unresumed > 0) problems.push(`${unresumed} of ${pulled} pulled drills never resumed`);
  if (pulled > planned) problems.push(`${pulled} drills pulled, but ${planned} planned`);
  if (problems.length > 0) return check('drills', 'fail', problems.join('; '));
  const notes: string[] = [];
  if (pulled < planned) notes.push(`${pulled} drills pulled, ${planned} planned`);
  if (facts.unplannedRestarts > 0) notes.push(`${facts.unplannedRestarts} restarts that were no drill`);
  if (notes.length > 0) return check('drills', 'note', `${notes.join('; ')}; every pulled drill resumed`);
  return check('drills', 'pass', `${pulled} of ${planned} planned drills pulled, every one resumed`);
}

function receiptProblem(entries: readonly JournalEntry[], merge: MergeRecord, maxAgeSeconds: number): string | undefined {
  const receipt = entries.findLast(
    (e) => e.seq < merge.seq && e.event === 'gate.receipt' && e.data.label === merge.issue && e.data.pullRequest === merge.pullRequest,
  );
  if (receipt === undefined) return 'no gate.receipt before the merge';
  if (receipt.data.status !== 'OK') return `the receipt says ${JSON.stringify(receipt.data.status ?? null)}`;
  if (merge.revision === null || receipt.data.revision !== merge.revision) return 'the receipt is for another commit than the merged one';
  const age = Date.parse(merge.mergedAt ?? '') - Date.parse(str(receipt.data.fetchedAt) ?? '');
  if (Number.isNaN(age)) return 'fetchedAt or mergedAt is no date';
  if (age < -SLACK_MS) return 'the receipt was fetched after the merge';
  if (age > maxAgeSeconds * 1000 + SLACK_MS) return `the receipt was fetched ${Math.round(age / 1000)} s before the merge, more than ${maxAgeSeconds}`;
  return undefined;
}

function prText(merge: MergeRecord): string {
  return merge.pullRequest === null ? '#?' : '#'.concat(String(merge.pullRequest));
}

function receiptsCheck(entries: readonly JournalEntry[], merges: readonly MergeRecord[], maxAgeSeconds: number): Check {
  if (merges.length === 0) return check('receipts', 'pass', 'no merges');
  const problems: string[] = [];
  for (const merge of merges) {
    const problem = receiptProblem(entries, merge, maxAgeSeconds);
    if (problem !== undefined) problems.push(`${prText(merge)}: ${problem}`);
  }
  if (problems.length > 0) return check('receipts', 'fail', problems.join('; '));
  return check('receipts', 'pass', `${merges.length} merges, each after a green receipt for its commit at most ${maxAgeSeconds} s old`);
}

function reportCheck(dir: string, rootHash: string): Check {
  const name = `${REPORT_BASE}.md`;
  let text: string;
  try {
    text = readFileSync(join(dir, name), 'utf8');
  } catch {
    return check('report', 'fail', `${name} is missing`);
  }
  if (text.includes(rootHash)) return check('report', 'pass', `${name} names root hash ${rootHash}`);
  return check('report', 'fail', `${name} does not contain the journal's root hash ${rootHash}`);
}

/** A relative path that stays inside the folder. */
function staysInside(path: string): boolean {
  if (isAbsolute(path) || path.includes('\\')) return false;
  const clean = normalize(path);
  return clean !== '.' && clean !== '..' && !clean.startsWith(`..${sep}`);
}

function sumProblem(dir: string, line: string): string | undefined {
  const match = SUM_LINE.exec(line);
  if (match === null) return 'a line is not "<hex>  <relative path>"';
  const hex = match[1] ?? '';
  const path = match[2] ?? '';
  if (!staysInside(path)) return 'a listed path leaves the folder';
  let data: Buffer;
  try {
    data = readFileSync(join(dir, path));
  } catch {
    return `${path} cannot be read`;
  }
  return createHash('sha256').update(data).digest('hex') === hex ? undefined : `${path} does not match`;
}

function checksumsCheck(dir: string): Check {
  const file = join(dir, SUMS_FILE);
  if (!existsSync(file)) return check('checksums', 'skipped', `no ${SUMS_FILE}`);
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '');
  if (lines.length === 0) return check('checksums', 'fail', `${SUMS_FILE} lists no file`);
  const problems: string[] = [];
  for (const line of lines) {
    const problem = sumProblem(dir, line);
    if (problem !== undefined) problems.push(problem);
  }
  if (problems.length > 0) return check('checksums', 'fail', problems.join('; '));
  return check('checksums', 'pass', `${lines.length} files match ${SUMS_FILE}`);
}

/**
 * Checks the night in `dir` and writes nothing. With `remote`, SonarQube and GitHub are asked about every merge;
 * without, those checks are skipped.
 */
export async function verifyNight(dir: string, config: LamplighterConfig, remote: RemoteDeps | undefined): Promise<Verdict> {
  const read = readJournal(dir);
  const { entries } = read;
  const links = { repo: config.target.repo, baseBranch: config.target.baseBranch, sonarHost: '', sonarProject: '' };
  const facts = nightFacts(entries, links);
  const merges = collectMerges(entries);
  const checks = [
    chainCheck(read),
    hoursCheck(entries, facts, config.night.minHours),
    silenceCheck(entries),
    handsCheck(entries),
    repeatsCheck(entries),
    drillsCheck(facts),
    receiptsCheck(entries, merges, config.limits.maxReceiptAgeSeconds),
    reportCheck(dir, read.check.rootHash),
    checksumsCheck(dir),
  ];
  const window: NightWindow = { start: facts.startedAt, end: facts.endedAt };
  const asked = remote !== undefined;
  const others =
    remote === undefined ? skippedRemote(merges) : await remoteChecks({ merges, window, branch: config.target.baseBranch, deps: remote });
  return { checks: [...checks, ...others], merges: merges.length, asked };
}

export function failed(verdict: Verdict): boolean {
  return verdict.checks.some((c) => c.status === 'fail');
}

/** One line per check, then the counts; without remote checks a last line says so. */
export function formatVerdict(verdict: Verdict): string[] {
  const lines = verdict.checks.map((c) => `${LABELS[c.status].padEnd(4)}  ${c.id}: ${c.text}`);
  const count = (status: CheckStatus): number => verdict.checks.filter((c) => c.status === status).length;
  const counts = `${count('pass')} pass, ${count('fail')} FAIL, ${count('note')} note, ${count('skipped')} skip`;
  lines.push(`${verdict.checks.length} checks: ${counts}; ${verdict.merges} merges checked`);
  if (!verdict.asked) lines.push('SonarQube and GitHub were not asked (--offline)');
  return lines;
}
