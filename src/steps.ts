import { findAbsolutePath, type JsonObject, type OnceHandlers } from './journal.js';
import type { SonarIssue } from './sonar.js';

/** The six steps every issue goes through, in order. */
export const STEPS = ['brief', 'pin', 'fix', 'verify', 'merge', 'record'] as const;

export type StepName = (typeof STEPS)[number];

/** Which crew member owns each step; it is the journal actor of the step's events. */
export const STEP_ACTORS: Record<StepName, string> = {
  brief: 'planner',
  pin: 'fixer',
  fix: 'fixer',
  verify: 'verifier',
  merge: 'gatekeeper',
  record: 'verifier',
};

/** 1-based position of `step` among the six steps. */
export function stepNumber(step: StepName): number {
  return STEPS.indexOf(step) + 1;
}

export interface Task {
  issue: SonarIssue;
  baseSha: string;
}

/** `<issue key>@<base sha>`: one issue worked on from one base commit. */
export function taskId(task: Task): string {
  return `${task.issue.key}@${task.baseSha}`;
}

export type StopOutcome = 'skipped' | 'needs-you';

export type StepOutcome =
  | { status: 'done'; data: JsonObject }
  | { status: 'stop'; outcome: StopOutcome; reason: string; data?: JsonObject };

export type StepResults = Partial<Record<StepName, JsonObject>>;

export interface StepContext {
  task: Task;
  step: StepName;
  /** What the earlier steps handed over, by step. */
  results: StepResults;
  /**
   * Runs one side effect at most once, across crashes: `journal.once` with the step's actor and the key
   * `effectKey(issue.key, baseSha, '<step>.<name>')`. The only way a handler may act outside the process.
   */
  effect<T>(name: string, handlers: OnceHandlers<T>): Promise<T>;
}

export type StepHandler = (ctx: StepContext) => Promise<StepOutcome>;

export type StepHandlers = Record<StepName, StepHandler>;

export const WITHHELD_MESSAGE = '(message withheld: contains an absolute path)';

const TOKEN_SEPARATORS = /[\s'"`()[\]{}<>,;=]+/;

/** The error's message, or a fixed text when any part of it looks like an absolute host path. */
export function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  for (const token of message.split(TOKEN_SEPARATORS)) {
    if (token.length > 1 && findAbsolutePath(token) !== undefined) return WITHHELD_MESSAGE;
  }
  return message;
}
