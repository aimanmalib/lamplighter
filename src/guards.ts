import { createHash } from 'node:crypto';
import type { LamplighterConfig } from './config.js';
import type { LineRange } from './lcov.js';
import type { SonarIssue } from './sonar.js';
import type { FileChange } from './workspace.js';

type Limits = LamplighterConfig['limits'];

export interface PinRules {
  pinFile: string;
  limits: Pick<Limits, 'maxPinLines'>;
}

export interface FixRules {
  issue: Pick<SonarIssue, 'file' | 'startLine' | 'endLine'>;
  pinFile: string;
  /** Repository-relative path prefixes a fix may touch. */
  sources: readonly string[];
  limits: Pick<Limits, 'maxChangedFiles' | 'maxChangedLines'>;
}

/** Why the pin step's changes are not exactly one new, small, text pin file; `undefined` when they are. */
export function pinProblem(changes: readonly FileChange[], rules: PinRules): string | undefined {
  if (changes.length === 0) return `the pin test ${rules.pinFile} was not written`;
  const other = changes.find((c) => c.file !== rules.pinFile);
  if (other !== undefined) return `${other.file} changed; only the pin test ${rules.pinFile} may change`;
  const pin = changes[0]!;
  if (pin.status !== 'A') return `${pin.file} must be a new file (status ${pin.status})`;
  if (pin.binary) return `${pin.file} is binary`;
  if (pin.added > rules.limits.maxPinLines) return `${pin.file} has ${pin.added} lines; at most ${rules.limits.maxPinLines} are allowed`;
  return undefined;
}

/** `file` lies below the repository-relative prefix `prefix`. */
export function isUnder(file: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return file.startsWith(prefix);
  return file === prefix || file.startsWith(`${prefix}/`);
}

/** Why one changed file may not be part of a fix; `undefined` when it may. */
function fileProblem(change: FileChange, rules: FixRules): string | undefined {
  if (change.file === rules.pinFile) return `${change.file} is the pin test; a fix may not change it`;
  if (!rules.sources.some((prefix) => isUnder(change.file, prefix))) {
    return `${change.file} is outside the source folders (${rules.sources.join(', ')})`;
  }
  if (change.binary) return `${change.file} is binary`;
  if (change.status !== 'M') return `${change.file} must be modified, not added, deleted or retyped (status ${change.status})`;
  return undefined;
}

function overlaps(range: LineRange, start: number, end: number): boolean {
  return range.start <= end && range.end >= start;
}

/** Why the issue's own lines are not changed; `undefined` when one old hunk overlaps them. */
function rangeProblem(oldRanges: readonly LineRange[], issue: FixRules['issue']): string | undefined {
  if (issue.startLine === undefined) return `the issue in ${issue.file} has no line range to change`;
  const start = issue.startLine;
  const end = issue.endLine ?? start;
  if (oldRanges.some((range) => overlaps(range, start, end))) return undefined;
  return `no changed line in ${issue.file} lines ${start}-${end}`;
}

/**
 * Why the fix's changes break the rules; `undefined` when they keep them. `oldRanges` are the old-side hunks of
 * `issue.file`.
 */
export function fixProblem(changes: readonly FileChange[], oldRanges: readonly LineRange[], rules: FixRules): string | undefined {
  if (changes.length === 0) return 'the fix changed no file';
  for (const change of changes) {
    const problem = fileProblem(change, rules);
    if (problem !== undefined) return problem;
  }
  const { maxChangedFiles, maxChangedLines } = rules.limits;
  if (changes.length > maxChangedFiles) return `${changes.length} files changed; at most ${maxChangedFiles} are allowed`;
  const lines = changes.reduce((sum, c) => sum + c.added + c.deleted, 0);
  if (lines > maxChangedLines) return `${lines} lines changed; at most ${maxChangedLines} are allowed`;
  if (!changes.some((c) => c.file === rules.issue.file)) return `${rules.issue.file} is not changed`;
  return rangeProblem(oldRanges, rules.issue);
}

/** `<rule key in lower case>-<first 8 hex digits of SHA-256 of the issue key>`, only `[a-z0-9-]`. */
export function pinSlug(issue: Pick<SonarIssue, 'key' | 'rule'>): string {
  const rule = issue.rule.slice(issue.rule.indexOf(':') + 1).toLowerCase().replaceAll(/[^a-z0-9-]/g, '-');
  const hash = createHash('sha256').update(issue.key, 'utf8').digest('hex').slice(0, 8);
  return `${rule}-${hash}`;
}

/** The repository-relative pin test file of `issue`. */
export function pinFileFor(config: Pick<LamplighterConfig, 'target'>, issue: Pick<SonarIssue, 'key' | 'rule'>): string {
  return config.target.pinFile.replaceAll('{slug}', pinSlug(issue));
}

/** `command` with every `{pinFile}` replaced by `pinFile`. */
export function fillPin(command: string, pinFile: string): string {
  return command.replaceAll('{pinFile}', pinFile);
}
