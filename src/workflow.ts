import {
  AgentWorkflowRunner,
  defineWorkflow,
  inputStep,
  OmegaRuntime,
  outputStep,
  ProviderRegistry,
  tool,
  ToolRegistry,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowRunOutput,
  type AgentWorkflowStreamEvent,
  type OmegaWorkflowStepLike,
} from '@future-agi/omega-core';
import type { CheckpointStore, SavedCheckpoint } from './checkpoint.js';
import { effectKey, type Journal, type JournalEntry, type JsonObject, type OnceHandlers } from './journal.js';
import { isRecord } from './json.js';
import {
  safeMessage,
  STEP_ACTORS,
  stepNumber,
  STEPS,
  taskId,
  type StepHandlers,
  type StepName,
  type StepOutcome,
  type StepResults,
  type StopOutcome,
  type Task,
} from './steps.js';

/** What one step hands to the next on Omega's edges. */
export interface HandOver {
  status: 'continue' | 'stopped';
  results: StepResults;
  stoppedAt?: StepName;
  outcome?: StopOutcome;
  reason?: string;
}

export type TaskOutcome = 'merged' | StopOutcome | 'error';

export interface TaskResult {
  outcome: TaskOutcome;
  reason?: string;
  step?: StepName;
  results: StepResults;
}

export interface RunTaskOptions {
  task: Task;
  handlers: StepHandlers;
  journal: Journal;
  checkpoints: CheckpointStore;
}

/** The journal events written around each step. */
export const STEP_EVENTS = { started: 'step.started', finished: 'step.finished', failed: 'step.failed' } as const;

const WORKFLOW_NAME = 'lamplighter-task';
const STEP_SET: ReadonlySet<string> = new Set(STEPS);

interface Failure {
  step: StepName;
  message: string;
  results: StepResults;
}

/** input, the six tool steps named as `STEPS`, output; each tool gets the previous node's hand-over. */
export function buildTaskWorkflow(): AgentWorkflow {
  const steps: OmegaWorkflowStepLike[] = [inputStep('input')];
  let from = '{{input}}';
  for (const step of STEPS) {
    steps.push(toolStep(step, step, { arguments: { handover: from } }));
    from = `{{nodes.${step}.content}}`;
  }
  steps.push(outputStep('output'));
  return defineWorkflow({ name: WORKFLOW_NAME, steps }).workflow;
}

export function initialHandOver(): HandOver {
  return { status: 'continue', results: {} };
}

/** Reads a hand-over from a tool argument or a node output; `undefined` when it is not one. */
export function readHandOver(value: unknown): HandOver | undefined {
  if (!isRecord(value) || !isRecord(value.results)) return undefined;
  if (value.status !== 'continue' && value.status !== 'stopped') return undefined;
  return value as unknown as HandOver;
}

function isStepName(value: unknown): value is StepName {
  return typeof value === 'string' && STEP_SET.has(value);
}

function stepData(task: Task, step: StepName): JsonObject {
  return { task: taskId(task), label: task.issue.key, issue: task.issue.key, step, number: stepNumber(step), of: STEPS.length };
}

function outcomeFields(outcome: StepOutcome): JsonObject {
  if (outcome.status === 'done') return { status: 'done', result: outcome.data };
  return { status: 'stop', outcome: outcome.outcome, reason: outcome.reason, result: outcome.data ?? {} };
}

/** The outcome a `step.finished` line recorded for this task and step, if there is one. */
export function recordedOutcome(entries: readonly JournalEntry[], id: string, step: StepName): StepOutcome | undefined {
  const entry = entries.findLast((e) => e.event === STEP_EVENTS.finished && e.data.task === id && e.data.step === step);
  if (entry === undefined) return undefined;
  const data = isRecord(entry.data.result) ? (entry.data.result as JsonObject) : {};
  if (entry.data.status === 'done') return { status: 'done', data };
  const outcome: StopOutcome = entry.data.outcome === 'skipped' ? 'skipped' : 'needs-you';
  const reason = typeof entry.data.reason === 'string' ? entry.data.reason : '';
  return { status: 'stop', outcome, reason, data };
}

function checkOutcome(value: unknown, step: StepName): StepOutcome {
  if (!isRecord(value)) throw new Error(`step ${step} returned no outcome`);
  if (value.status === 'done' && isRecord(value.data)) return value as unknown as StepOutcome;
  if (value.status === 'stop' && (value.outcome === 'skipped' || value.outcome === 'needs-you')) {
    return value as unknown as StepOutcome;
  }
  throw new Error(`step ${step} returned an outcome of the wrong shape`);
}

async function runHandler(opts: RunTaskOptions, step: StepName, results: StepResults, failure: { value?: Failure }): Promise<StepOutcome> {
  const { task, journal } = opts;
  const actor = STEP_ACTORS[step];
  const base = stepData(task, step);
  journal.append(actor, STEP_EVENTS.started, base);
  const effect = async <T>(name: string, handlers: OnceHandlers<T>): Promise<T> => {
    const key = effectKey(task.issue.key, task.baseSha, `${step}.${name}`);
    return (await journal.once(actor, key, handlers)).result;
  };
  let outcome: StepOutcome;
  try {
    outcome = checkOutcome(await opts.handlers[step]({ task, step, results: structuredClone(results), effect }), step);
  } catch (err) {
    const error = safeMessage(err);
    journal.append(actor, STEP_EVENTS.failed, { ...base, error });
    failure.value = { step, message: error, results };
    throw new Error(`step ${step} failed`);
  }
  journal.append(actor, STEP_EVENTS.finished, { ...base, ...outcomeFields(outcome) });
  return outcome;
}

function nextHandOver(handOver: HandOver, step: StepName, outcome: StepOutcome): HandOver {
  if (outcome.status === 'done') return { status: 'continue', results: { ...handOver.results, [step]: outcome.data } };
  const results = outcome.data === undefined ? handOver.results : { ...handOver.results, [step]: outcome.data };
  return { status: 'stopped', results, stoppedAt: step, outcome: outcome.outcome, reason: outcome.reason };
}

async function runStep(opts: RunTaskOptions, step: StepName, args: unknown, failure: { value?: Failure }): Promise<HandOver> {
  const handOver = readHandOver(isRecord(args) ? args.handover : undefined);
  if (handOver === undefined) throw new Error(`step ${step} received no hand-over`);
  if (handOver.status === 'stopped') return handOver;
  // Omega saves its checkpoint after our step.finished: a kill between the two runs the step again. Reuse the record.
  const recorded = recordedOutcome(opts.journal.entries(), taskId(opts.task), step);
  const outcome = recorded ?? (await runHandler(opts, step, handOver.results, failure));
  return nextHandOver(handOver, step, outcome);
}

function stepTools(opts: RunTaskOptions, failure: { value?: Failure }): ToolRegistry {
  const tools = new ToolRegistry();
  for (const step of STEPS) {
    tools.register(
      tool({
        name: step,
        description: `Lamplighter step ${stepNumber(step)} of ${STEPS.length}: ${step}.`,
        inputSchema: { type: 'object' },
        execute: async (args: JsonObject) => (await runStep(opts, step, args, failure)) as unknown as JsonObject,
      }),
    );
  }
  return tools;
}

function saveCheckpoint(store: CheckpointStore, id: string, event: AgentWorkflowStreamEvent): void {
  if (event.kind !== 'workflow.checkpointed' || (event.path?.length ?? 0) > 0) return;
  const checkpoint = event.checkpoint;
  if (checkpoint?.phase !== 'after_superstep') return;
  store.save(id, { workflowRunId: event.workflowRunId, checkpoint });
}

function resumable(saved: SavedCheckpoint | undefined): saved is SavedCheckpoint {
  if (saved === undefined) return false;
  const next: unknown = saved.checkpoint.nextNodeIds;
  return saved.checkpoint.phase === 'after_superstep' && Array.isArray(next) && next.length > 0;
}

async function tryResume(
  runner: AgentWorkflowRunner,
  workflow: AgentWorkflow,
  saved: SavedCheckpoint,
  failure: { value?: Failure },
): Promise<AgentWorkflowRunOutput | undefined> {
  try {
    const output = await runner.resume(workflow, { input: initialHandOver() as unknown as JsonObject }, {
      checkpoint: saved.checkpoint,
      runId: saved.workflowRunId,
    });
    // A resume Omega refused for its own reasons: run from the start, the journal replays the finished steps.
    return output.status !== 'succeeded' && failure.value === undefined ? undefined : output;
  } catch {
    return undefined;
  }
}

function toResult(output: AgentWorkflowRunOutput, failure: Failure | undefined): TaskResult {
  if (failure !== undefined) return { outcome: 'error', reason: failure.message, step: failure.step, results: failure.results };
  const content = isRecord(output.output) ? output.output.content : undefined;
  const handOver = readHandOver(content);
  if (output.status !== 'succeeded' || handOver === undefined) {
    return { outcome: 'error', reason: safeMessage(output.statusReason ?? `workflow ${output.status}`), results: {} };
  }
  if (handOver.status === 'continue') return { outcome: 'merged', results: handOver.results };
  const result: TaskResult = { outcome: handOver.outcome ?? 'needs-you', results: handOver.results };
  if (handOver.reason !== undefined) result.reason = handOver.reason;
  if (isStepName(handOver.stoppedAt)) result.step = handOver.stoppedAt;
  return result;
}

/**
 * Runs the six steps of one task as an Omega workflow, resuming from the saved checkpoint when there is one.
 * A step the journal already holds as finished is never run again.
 */
export async function runTask(opts: RunTaskOptions): Promise<TaskResult> {
  const id = taskId(opts.task);
  const failure: { value?: Failure } = {};
  const runtime = new OmegaRuntime({ tools: stepTools(opts, failure), providers: new ProviderRegistry() });
  // Omega's own tool journal stays off (ADR 0003): side effects go through the crew journal instead.
  const runner = new AgentWorkflowRunner({
    runtime,
    journal: false,
    onEvent: (event) => saveCheckpoint(opts.checkpoints, id, event),
  });
  const workflow = buildTaskWorkflow();
  const saved = opts.checkpoints.load(id);
  let output = resumable(saved) ? await tryResume(runner, workflow, saved, failure) : undefined;
  output ??= await runner.run(workflow, { input: initialHandOver() as unknown as JsonObject });
  return toResult(output, failure.value);
}
