import type { LamplighterConfig } from './config.js';
import type { Journal } from './journal.js';
import { safeMessage } from './steps.js';
import type { CommandResult, Workspace } from './workspace.js';

export interface RunOptions {
  config: LamplighterConfig;
  workspace: Pick<Workspace, 'run'>;
}

/** Why a commit is refused; `output` is command output and only ever goes into the next prompt. */
export interface Problem {
  reason: string;
  output?: string;
}

export interface SuiteOptions extends RunOptions {
  journal: Pick<Journal, 'append' | 'logLine'>;
}

export interface SuiteRun {
  /** For whom the suite runs: the issue key. */
  label: string;
  actor: string;
  /** The reason when every run is red. */
  failure: string;
}

export interface SuiteResult {
  /** Red runs that passed when repeated on the same commit. */
  flaky: number;
  problem?: Problem;
}

/** The first line of a refused suite's output; `feedbackText` keeps it. */
export const FAILING_TESTS = 'Failing tests: ';
export const NO_TEST_NAMED = 'no test named';
const MAX_NAME = 80;
const SUITE_NAME = 'the test suite';

/**
 * Runs one of the target's commands, called `name` in the error. A run that ran out of time says nothing about the
 * code: it throws, so the step fails and is retried instead of refusing an attempt.
 */
export async function runInTime(opts: RunOptions, command: string, name: string): Promise<CommandResult> {
  const result = await opts.workspace.run(command);
  if (result.timedOut) throw new Error(`${name} did not finish within ${opts.config.target.commandTimeoutSeconds} s`);
  return result;
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

/** Index of the first `#` after a space, where a TAP directive starts, or -1. */
function directiveStart(text: string): number {
  for (let i = 1; i < text.length; i++) {
    if (text[i] === '#' && text[i - 1] === ' ') return i;
  }
  return -1;
}

/** The test name of a TAP line `not ok 3 - name # directive`; `undefined` for any other line or a line whose directive excuses the failure. */
function tapName(line: string): string | undefined {
  if (!line.startsWith('not ok')) return undefined;
  let rest = line.slice('not ok'.length);
  if (rest !== '' && !rest.startsWith(' ')) return undefined;
  rest = rest.trimStart();
  let digits = 0;
  while (isDigit(rest[digits])) digits++;
  rest = rest.slice(digits).trimStart();
  if (rest.startsWith('- ')) rest = rest.slice(2);
  else if (rest === '-') rest = '';
  const hash = directiveStart(rest);
  if (hash >= 0) {
    const directive = rest.slice(hash + 1).trimStart().slice(0, 4).toUpperCase();
    if (directive === 'TODO' || directive === 'SKIP') return undefined;
    rest = rest.slice(0, hash);
  }
  return rest.trim();
}

/** The test name of a spec line `✖ name (12.3ms)`; `undefined` for any other line. */
function specName(line: string): string | undefined {
  if (!line.startsWith('✖ ') || !line.endsWith('ms)')) return undefined;
  const open = line.lastIndexOf(' (');
  if (open < 0) return undefined;
  const duration = line.slice(open + 2, -3);
  if (duration === '' || ![...duration].every((c) => isDigit(c) || c === '.')) return undefined;
  return line.slice(2, open).trim();
}

/** Names of the failed tests in TAP or spec output, at most `max`, each at most 80 characters, without duplicates. */
export function failingTests(output: string, max = 5): string[] {
  const names: string[] = [];
  for (const raw of output.split('\n')) {
    if (names.length >= max) break;
    const line = raw.trim();
    const name = tapName(line) ?? specName(line);
    if (name === undefined || name === '') continue;
    const safe = safeMessage(name.length > MAX_NAME ? name.slice(0, MAX_NAME) : name);
    if (!names.includes(safe)) names.push(safe);
  }
  return names;
}

function namesText(names: readonly string[]): string {
  return names.length === 0 ? NO_TEST_NAMED : names.join(', ');
}

/**
 * Runs the target's test suite on the checked-out commit. A red run is repeated up to `limits.suiteReruns` times on
 * the same checkout; a green repeat is journalled as `suite.flaky` and counts as green.
 */
export async function runSuite(opts: SuiteOptions, run: SuiteRun): Promise<SuiteResult> {
  const { config, journal } = opts;
  const first = await runInTime(opts, config.target.test, SUITE_NAME);
  if (first.ok) return { flaky: 0 };
  const red = [first.output];
  for (let repeat = 1; repeat <= config.limits.suiteReruns; repeat++) {
    const again = await runInTime(opts, config.target.test, SUITE_NAME);
    if (again.ok) {
      const tests = failingTests(red.join('\n'));
      journal.append(run.actor, 'suite.flaky', { label: run.label, tests, repeats: repeat });
      journal.logLine(run.actor, `suite failed ${red.length} of ${red.length + 1} runs on the same commit: ${namesText(tests)}`);
      return { flaky: red.length };
    }
    red.push(again.output);
  }
  const tests = failingTests(red.join('\n'));
  const reason = tests.length === 0 ? run.failure : `${run.failure} (${tests.join(', ')})`;
  const output = `${FAILING_TESTS}${namesText(tests)}\n${red.at(-1) ?? ''}`;
  return { flaky: 0, problem: { reason, output } };
}
