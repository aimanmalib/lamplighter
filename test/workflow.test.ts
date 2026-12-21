import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckpointStore, type SavedCheckpoint } from '../src/checkpoint.js';
import { effectKey, findAbsolutePath, Journal } from '../src/journal.js';
import { repeatedWork } from '../src/night-state.js';
import { STEP_ACTORS, STEPS, taskId, WITHHELD_MESSAGE, type StepName, type Task } from '../src/steps.js';
import { buildTaskWorkflow, runTask } from '../src/workflow.js';
import { fakeCrew, fakeIssue, tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-workflow-');
afterEach(() => temp.cleanup());

const task: Task = { issue: fakeIssue('AX-1'), baseSha: 'a'.repeat(40) };

function setup(): { dir: string; journal: Journal; checkpoints: CheckpointStore } {
  const dir = temp.make();
  return { dir, journal: Journal.open(join(dir, 'journal')), checkpoints: new CheckpointStore(dir) };
}

function events(journal: Journal, name: string) {
  return journal.entries().filter((e) => e.event === name);
}

describe('buildTaskWorkflow', () => {
  it('has an input step, the six steps in order and an output step', () => {
    const wf = buildTaskWorkflow();
    expect(wf.nodes.map((n) => n.id)).toEqual(['input', ...STEPS, 'output']);
    expect(wf.nodes.slice(1, 7).every((n) => n.kind === 'tool')).toBe(true);
  });
});

describe('runTask', () => {
  it('runs all six steps, journals them with their actors and merges', async () => {
    const { journal, checkpoints } = setup();
    const crew = fakeCrew();
    const result = await runTask({ task, handlers: crew.handlers, journal, checkpoints });
    expect(result.outcome).toBe('merged');
    expect(Object.keys(result.results)).toEqual([...STEPS]);
    expect(crew.calls).toEqual(STEPS.map((s) => `AX-1:${s}`));
    const started = events(journal, 'step.started');
    const finished = events(journal, 'step.finished');
    expect(started.map((e) => e.data.step)).toEqual([...STEPS]);
    expect(finished.map((e) => e.actor)).toEqual(STEPS.map((s) => STEP_ACTORS[s]));
    expect(started[2]?.data).toEqual({ task: taskId(task), label: 'AX-1', issue: 'AX-1', step: 'fix', number: 3, of: 6 });
    expect(finished[0]?.data.status).toBe('done');
    expect(finished[0]?.data.result).toMatchObject({ step: 'brief' });
    expect(finished[0]?.data.costUsdMicros).toBeUndefined();
    const effects = events(journal, 'effect.done').map((e) => e.data.key);
    expect(effects).toEqual(STEPS.map((s) => effectKey('AX-1', task.baseSha, `${s}.land`)));
    expect(events(journal, 'effect.started')[3]?.actor).toBe('verifier');
    expect(checkpoints.load(taskId(task))?.checkpoint.phase).toBe('after_superstep');
  });

  it('hands each step what the earlier steps returned, types and 30 kB intact', async () => {
    const { journal, checkpoints } = setup();
    const big = 'x'.repeat(30_000);
    const seen: unknown[] = [];
    const crew = fakeCrew({
      brief: async () => ({ status: 'done', data: { plan: big, count: 3, ok: true, list: [1, 'two', null], nested: { deep: { n: 1.5 } } } }),
      record: async (ctx, base) => {
        seen.push(ctx.results.brief, Object.keys(ctx.results));
        return base(ctx);
      },
    });
    const result = await runTask({ task, handlers: crew.handlers, journal, checkpoints });
    expect(result.outcome).toBe('merged');
    expect(seen[0]).toEqual({ plan: big, count: 3, ok: true, list: [1, 'two', null], nested: { deep: { n: 1.5 } } });
    expect((seen[0] as { plan: string }).plan).toHaveLength(30_000);
    expect(seen[1]).toEqual(['brief', 'pin', 'fix', 'verify', 'merge']);
    expect(result.results.verify).toMatchObject({ seen: ['brief', 'pin', 'fix'] });
  });

  const stops: Array<[StepName, 'skipped' | 'needs-you']> = STEPS.flatMap((s) => [
    [s, 'skipped'] as [StepName, 'skipped'],
    [s, 'needs-you'] as [StepName, 'needs-you'],
  ]);

  it.each(stops)('a %s step that stops with %s ends the task there', async (step, outcome) => {
    const { journal, checkpoints } = setup();
    const crew = fakeCrew({ [step]: async () => ({ status: 'stop', outcome, reason: `no luck in ${step}`, data: { why: 'test' } }) });
    const result = await runTask({ task, handlers: crew.handlers, journal, checkpoints });
    expect(result).toMatchObject({ outcome, reason: `no luck in ${step}`, step });
    expect(result.results[step]).toEqual({ why: 'test' });
    const k = STEPS.indexOf(step);
    expect(crew.calls).toEqual(STEPS.slice(0, k + 1).map((s) => `AX-1:${s}`));
    expect(events(journal, 'step.started').map((e) => e.data.step)).toEqual(STEPS.slice(0, k + 1));
    const last = events(journal, 'step.finished').at(-1);
    expect(last?.data).toMatchObject({ step, status: 'stop', outcome, reason: `no luck in ${step}` });
  });

  it('a throwing handler fails the task at its step; the next run resumes there', async () => {
    const { journal, checkpoints } = setup();
    let fail = true;
    const crew = fakeCrew({
      fix: async (ctx, base) => {
        if (fail) throw new Error("ENOENT: no such file, open '/srv/x/y.ts'");
        return base(ctx);
      },
    });
    const first = await runTask({ task, handlers: crew.handlers, journal, checkpoints });
    expect(first).toMatchObject({ outcome: 'error', step: 'fix', reason: WITHHELD_MESSAGE });
    expect(Object.keys(first.results)).toEqual(['brief', 'pin']);
    const failed = events(journal, 'step.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.data).toMatchObject({ step: 'fix', error: WITHHELD_MESSAGE, task: taskId(task) });
    expect(checkpoints.load(taskId(task))?.checkpoint.nextNodeIds).toEqual(['fix']);
    fail = false;
    const second = await runTask({ task, handlers: crew.handlers, journal, checkpoints });
    expect(second.outcome).toBe('merged');
    expect(crew.countOf('brief')).toBe(1);
    expect(crew.countOf('pin')).toBe(1);
    expect(crew.countOf('fix')).toBe(2);
    expect(repeatedWork(journal.entries(), taskId(task))).toEqual({ sideEffects: 0, steps: 0, retried: 0 });
  });

  it('resumes from the saved checkpoint alone when the journal is new and empty', async () => {
    const { dir, journal, checkpoints } = setup();
    const failing = fakeCrew({
      fix: async () => {
        throw new Error('flaky');
      },
    });
    const first = await runTask({ task, handlers: failing.handlers, journal, checkpoints });
    expect(first.outcome).toBe('error');
    expect(Object.keys(first.results)).toEqual(['brief', 'pin']);
    expect(checkpoints.load(taskId(task))?.checkpoint.nextNodeIds).toEqual(['fix']);
    const fresh = Journal.open(join(dir, 'journal-2'));
    expect(fresh.entries()).toHaveLength(0);
    const seen: unknown[] = [];
    const crew = fakeCrew({
      fix: async (ctx, base) => {
        seen.push(structuredClone(ctx.results));
        return base(ctx);
      },
    });
    const again = await runTask({ task, handlers: crew.handlers, journal: fresh, checkpoints });
    expect(again.outcome).toBe('merged');
    expect(crew.countOf('brief')).toBe(0);
    expect(crew.countOf('pin')).toBe(0);
    expect(crew.countOf('fix')).toBe(1);
    const startedSteps = events(fresh, 'step.started').map((e) => e.data.step);
    expect(startedSteps).not.toContain('brief');
    expect(startedSteps).not.toContain('pin');
    expect(seen).toEqual([first.results]);
    expect(first.results.brief).toMatchObject({ step: 'brief' });
    expect(first.results.pin).toMatchObject({ step: 'pin', seen: ['brief'] });
  });

  it('never repeats a finished step when the checkpoint is older than the journal', async () => {
    const { dir, journal } = setup();
    const real = new CheckpointStore(dir);
    let saves = 0;
    // Keep only the checkpoint after `brief`: as if every later save was lost to a kill.
    const lossy = Object.assign(Object.create(real) as CheckpointStore, {
      save: (id: string, saved: SavedCheckpoint) => {
        saves += 1;
        if (saves <= 2) real.save(id, saved);
      },
    });
    const crew = fakeCrew();
    expect((await runTask({ task, handlers: crew.handlers, journal, checkpoints: lossy })).outcome).toBe('merged');
    expect(real.load(taskId(task))?.checkpoint.nextNodeIds).toEqual(['pin']);
    const lines = journal.entries().length;
    const again = await runTask({ task, handlers: crew.handlers, journal, checkpoints: real });
    expect(again.outcome).toBe('merged');
    expect(Object.keys(again.results)).toEqual([...STEPS]);
    expect(crew.calls).toHaveLength(6);
    expect(journal.entries()).toHaveLength(lines);
  });

  it.each([
    ['corrupt', 'not json {'],
    ['foreign', JSON.stringify({ taskId: 'other@sha', workflowRunId: 'r', checkpoint: {} })],
    ['malformed', JSON.stringify({ taskId: taskId(task), workflowRunId: 'r', checkpoint: { phase: 'after_superstep', nextNodeIds: ['verify'] } })],
  ])('a %s checkpoint file falls back to the journal without repeating a handler', async (_name, text) => {
    const { journal, checkpoints } = setup();
    let fail = true;
    const crew = fakeCrew({
      verify: async (ctx, base) => {
        if (fail) throw new Error('flaky');
        return base(ctx);
      },
    });
    expect((await runTask({ task, handlers: crew.handlers, journal, checkpoints })).outcome).toBe('error');
    writeFileSync(checkpoints.fileOf(taskId(task)), text);
    fail = false;
    expect((await runTask({ task, handlers: crew.handlers, journal, checkpoints })).outcome).toBe('merged');
    for (const step of ['brief', 'pin', 'fix'] as const) expect(crew.countOf(step)).toBe(1);
    expect(crew.countOf('verify')).toBe(2);
    expect(repeatedWork(journal.entries()).steps).toBe(0);
  });

  it('matches recorded steps by task id, not by issue key', async () => {
    const { journal, checkpoints } = setup();
    const crew = fakeCrew();
    await runTask({ task, handlers: crew.handlers, journal, checkpoints });
    const other: Task = { issue: task.issue, baseSha: 'b'.repeat(40) };
    expect((await runTask({ task: other, handlers: crew.handlers, journal, checkpoints })).outcome).toBe('merged');
    expect(crew.calls).toHaveLength(12);
  });

  it('writes no absolute path into checkpoint files or the journal', async () => {
    const { dir, journal, checkpoints } = setup();
    const crew = fakeCrew({ pin: async () => { throw new Error('cannot read /home/someone/x'); } });
    await runTask({ task, handlers: crew.handlers, journal, checkpoints });
    await runTask({ task, handlers: fakeCrew().handlers, journal, checkpoints });
    const files = readdirSync(join(dir, 'checkpoints'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{16}\.json$/);
    const text = readFileSync(join(dir, 'checkpoints', files[0]!), 'utf8');
    expect(findAbsolutePath(JSON.parse(text))).toBeUndefined();
    expect(text).not.toContain(dir);
    const journalText = readFileSync(journal.file, 'utf8');
    expect(journalText).not.toContain(dir);
    expect(journalText).not.toContain('/home/');
  });
});
