import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGatekeeper, Gatekeeper, GatekeeperError, type GatekeeperGitHub, type RefusalCode } from '../src/agents/gatekeeper.js';
import { createVerifier, type VerifierOptions } from '../src/agents/verifier.js';
import type { LamplighterConfig } from '../src/config.js';
import type { PullRequest } from '../src/github.js';
import { effectKey, Journal, type JsonObject, type OnceHandlers } from '../src/journal.js';
import type { GateReceipt } from '../src/sonar.js';
import type { StepContext, StepResults, Task } from '../src/steps.js';
import { testConfig } from './helpers.js';
import { issue, stepContext } from './target-repo.js';

const HEAD = 'a'.repeat(40);
const OTHER = 'c'.repeat(40);
const MERGE_SHA = 'd'.repeat(40);
const PR_URL = 'https://github.com/crew-owner/target/pull/7';
const FETCHED = '2026-12-23T01:00:00.000Z';
const FETCHED_MS = Date.parse(FETCHED);
const MERGED_AT = '2026-12-23T01:00:30Z';
const VERIFY: JsonObject = { pullRequest: 7, url: PR_URL, headSha: HEAD, taskId: 'TASK-1', analysis: 'AN-OLD', gate: 'OK' };

let cfg: LamplighterConfig;
let dir: string;
let journal: Journal;
let clock: number;
let task: Task;

interface FakeHub {
  github: GatekeeperGitHub;
  calls: string[][];
  pr: PullRequest;
}

function fakeGitHub(over: Partial<PullRequest> = {}, hooks: { onView?: () => void; onMerge?: () => void; lands?: boolean } = {}): FakeHub {
  const pr: PullRequest = { number: 7, url: PR_URL, state: 'OPEN', headSha: HEAD, ...over };
  const calls: string[][] = [];
  const github: GatekeeperGitHub = {
    assertOrigin: async () => {
      calls.push(['assertOrigin']);
    },
    viewPullRequest: async (n) => {
      calls.push(['view', String(n)]);
      hooks.onView?.();
      return structuredClone(pr);
    },
    gh: async (args) => {
      calls.push([...args]);
      if (args[0] === 'pr' && args[1] === 'merge') {
        hooks.onMerge?.();
        if (hooks.lands !== false) Object.assign(pr, { state: 'MERGED', mergeSha: MERGE_SHA, mergedAt: MERGED_AT });
      }
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false };
    },
  };
  return { github, calls, pr };
}

function merges(hub: FakeHub): string[][] {
  return hub.calls.filter((c) => c[0] === 'pr' && c[1] === 'merge');
}

function receipt(over: Partial<GateReceipt> = {}): GateReceipt {
  return { pullRequest: '7', analysisKey: 'AN-2', revision: HEAD, status: 'OK', fetchedAt: FETCHED, executedAt: '2026-12-23T00:59:00.000Z', ...over };
}

function gatekeeper(hub: FakeHub): Gatekeeper {
  return new Gatekeeper({ config: cfg, github: hub.github, now: () => new Date(clock) });
}

async function expectRefused(run: Promise<unknown>, code: RefusalCode, hub: FakeHub): Promise<GatekeeperError> {
  const error = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(GatekeeperError);
  expect((error as GatekeeperError).code).toBe(code);
  expect(merges(hub)).toEqual([]);
  return error as GatekeeperError;
}

function fakeSonar(over: Partial<GateReceipt> = {}) {
  const asked: string[][] = [];
  const sonar = {
    receipt: async (pullRequest: string, taskId: string) => {
      asked.push([pullRequest, taskId]);
      return receipt(over);
    },
  };
  return { sonar, asked };
}

function step(hub: FakeHub, sonar = fakeSonar().sonar, on: Journal = journal) {
  return createGatekeeper({ config: cfg, github: hub.github, sonar, journal: on, now: () => new Date(clock) });
}

function ctxOn(on: Journal, results: StepResults = { verify: VERIFY }): StepContext {
  return stepContext(on, task, 'merge', results);
}

/** A context whose effect appends `effect.started`, maybe runs `act`, and dies before `effect.done`. */
function crashing(on: Journal, runAct: boolean, landed: { result?: unknown }): StepContext {
  return {
    ...ctxOn(on),
    effect: async <T>(name: string, handlers: OnceHandlers<T>): Promise<T> => {
      on.append('gatekeeper', 'effect.started', { key: effectKey(task.issue.key, task.baseSha, `merge.${name}`) });
      if (runAct) landed.result = await handlers.act();
      throw new Error('plug pulled');
    },
  };
}

const MERGED_DATA: JsonObject = {
  pullRequest: 7,
  url: PR_URL,
  mergeSha: MERGE_SHA,
  mergedAt: MERGED_AT,
  revision: HEAD,
  analysis: 'AN-2',
  gate: 'OK',
  fetchedAt: FETCHED,
  executedAt: '2026-12-23T00:59:00.000Z',
};

beforeEach(() => {
  cfg = testConfig();
  cfg.limits.maxReceiptAgeSeconds = 60;
  dir = mkdtempSync(join(tmpdir(), 'gatekeeper-'));
  journal = Journal.open(dir);
  clock = FETCHED_MS + 10_000;
  task = { issue: issue(), baseSha: 'b'.repeat(40) };
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('Gatekeeper.merge', () => {
  it.each([
    ['undefined', undefined],
    ['an empty object', {}],
    ['a receipt for another pull request', receipt({ pullRequest: '8' })],
    ['a short revision', receipt({ revision: 'abc123' })],
    ['an empty analysis key', receipt({ analysisKey: '' })],
    ['no date', receipt({ fetchedAt: 'yesterday' })],
  ])('refuses %s as no receipt', async (_name, raw) => {
    const hub = fakeGitHub();
    await expectRefused(gatekeeper(hub).merge(7, raw as GateReceipt), 'receipt', hub);
    expect(hub.calls).toEqual([]);
  });

  it.each(['ERROR', 'NONE'] as const)('refuses gate status %s', async (status) => {
    const hub = fakeGitHub();
    const error = await expectRefused(gatekeeper(hub).merge(7, receipt({ status })), 'gate', hub);
    expect(error.message).toBe(`The quality gate of pull request 7 is ${status}, so it was not merged.`);
  });

  it('refuses a receipt 61 seconds old', async () => {
    clock = FETCHED_MS + 61_000;
    const hub = fakeGitHub();
    const error = await expectRefused(gatekeeper(hub).merge(7, receipt()), 'stale', hub);
    expect(error.message).toBe('The gate receipt of pull request 7 is 61 seconds old, more than 60, so it was not merged.');
  });

  it('refuses a receipt from the future', async () => {
    clock = FETCHED_MS - 1000;
    const hub = fakeGitHub();
    await expectRefused(gatekeeper(hub).merge(7, receipt()), 'stale', hub);
  });

  it('accepts a receipt exactly 60 seconds old', async () => {
    clock = FETCHED_MS + 60_000;
    const hub = fakeGitHub();
    await expect(gatekeeper(hub).merge(7, receipt())).resolves.toMatchObject({ mergeSha: MERGE_SHA });
    expect(merges(hub)).toHaveLength(1);
  });

  it('counts the time spent viewing the pull request', async () => {
    clock = FETCHED_MS + 30_000;
    const hub = fakeGitHub({}, { onView: () => (clock += 31_000) });
    await expectRefused(gatekeeper(hub).merge(7, receipt()), 'stale', hub);
  });

  it('refuses when the head is not the analysed revision', async () => {
    const hub = fakeGitHub({ headSha: OTHER });
    const error = await expectRefused(gatekeeper(hub).merge(7, receipt()), 'revision', hub);
    expect(error.message).toBe(`The head of pull request 7 is ${OTHER.slice(0, 12)}, not the analysed commit ${HEAD.slice(0, 12)}, so it was not merged.`);
  });

  it('refuses a closed pull request', async () => {
    const hub = fakeGitHub({ state: 'CLOSED' });
    await expectRefused(gatekeeper(hub).merge(7, receipt()), 'state', hub);
  });

  it('merges with exactly these arguments, after checking origin', async () => {
    const hub = fakeGitHub();
    const merged = await gatekeeper(hub).merge(7, receipt());
    expect(merged).toEqual({ pullRequest: 7, url: PR_URL, mergeSha: MERGE_SHA, mergedAt: MERGED_AT, revision: HEAD });
    expect(hub.calls).toEqual([
      ['assertOrigin'],
      ['view', '7'],
      ['pr', 'merge', '7', '--repo', 'crew-owner/target', '--squash', '--match-head-commit', HEAD],
      ['view', '7'],
    ]);
    for (const flag of ['--admin', '--auto', '--delete-branch']) expect(hub.calls.flat()).not.toContain(flag);
  });

  it('throws a plain error when the merge reports success but nothing is merged', async () => {
    const hub = fakeGitHub({}, { lands: false });
    const error = await gatekeeper(hub).merge(7, receipt()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(GatekeeperError);
    expect((error as Error).message).toContain('pull request 7');
  });
});

describe('step merge', () => {
  it('reads a fresh receipt, journals it before the merge and hands over the merge', async () => {
    let journalledFirst = false;
    const hub = fakeGitHub({}, { onMerge: () => (journalledFirst = journal.entries().some((e) => e.event === 'gate.receipt')) });
    const { sonar, asked } = fakeSonar();
    const out = await step(hub, sonar).merge(ctxOn(journal));
    expect(out).toEqual({ status: 'done', data: MERGED_DATA });
    expect(asked).toEqual([['7', 'TASK-1']]);
    expect(journalledFirst).toBe(true);
    const entry = journal.entries().find((e) => e.event === 'gate.receipt');
    expect(entry).toMatchObject({
      actor: 'gatekeeper',
      data: { label: task.issue.key, pullRequest: 7, analysis: 'AN-2', revision: HEAD, status: 'OK', fetchedAt: FETCHED },
    });
    expect(readFileSync(journal.file, 'utf8')).not.toContain('analysisKey');
  });

  it('hands over a merge sha that step record accepts', async () => {
    const out = await step(fakeGitHub()).merge(ctxOn(journal));
    const data = (out as { data: JsonObject }).data;
    expect(data.mergeSha).toMatch(/^[0-9a-f]{40}$/);
    const workspace = { fetchBase: async () => { throw new Error('reached the merged code'); } } as unknown as VerifierOptions['workspace'];
    const record = createVerifier({ config: cfg, workspace, github: {} as VerifierOptions['github'], sonar: {} as VerifierOptions['sonar'], analyse: async () => { throw new Error('unused'); }, journal: {} as VerifierOptions['journal'] }).record;
    await expect(record(stepContext(journal, task, 'record', { merge: data }))).rejects.toThrow('reached the merged code');
  });

  it('throws on a stale receipt so the night reads a fresh one', async () => {
    const hub = fakeGitHub();
    const run = step(hub, fakeSonar({ fetchedAt: '2026-12-23T00:58:00.000Z' }).sonar).merge(ctxOn(journal));
    await expectRefused(run, 'stale', hub);
    expect(journal.entries().at(-1)).toMatchObject({ event: 'effect.failed' });
  });

  it('stops with needs-you on a red gate', async () => {
    const hub = fakeGitHub();
    const out = await step(hub, fakeSonar({ status: 'ERROR' }).sonar).merge(ctxOn(journal));
    expect(out).toEqual({
      status: 'stop',
      outcome: 'needs-you',
      reason: 'The quality gate of pull request 7 is ERROR, so it was not merged.',
      data: { pullRequest: 7, url: PR_URL },
    });
    expect(merges(hub)).toEqual([]);
    expect(journal.entries().some((e) => e.event === 'effect.failed')).toBe(true);
  });

  it('stops with needs-you when the fresh receipt is for another commit', async () => {
    const hub = fakeGitHub();
    const out = await step(hub, fakeSonar({ revision: OTHER }).sonar).merge(ctxOn(journal));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you', data: { pullRequest: 7, url: PR_URL } });
    expect(merges(hub)).toEqual([]);
    expect(journal.entries().some((e) => e.event === 'gate.receipt')).toBe(false);
  });

  it('stops with needs-you on a closed pull request', async () => {
    const hub = fakeGitHub({ state: 'CLOSED' });
    const out = await step(hub).merge(ctxOn(journal));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you', reason: 'Pull request 7 is CLOSED, not open, so it was not merged.' });
  });

  it.each([
    ['no pull request', { ...VERIFY, pullRequest: '7' }],
    ['no task id', { ...VERIFY, taskId: undefined }],
    ['no head sha', { ...VERIFY, headSha: 'abc' }],
  ])('throws when verify handed over %s', async (_name, verify) => {
    const hub = fakeGitHub();
    await expect(step(hub).merge(ctxOn(journal, { verify: JSON.parse(JSON.stringify(verify)) as JsonObject }))).rejects.toThrow('step verify handed over');
    expect(hub.calls).toEqual([]);
  });

  it('does not merge twice after a crash between the merge and effect.done', async () => {
    const hub = fakeGitHub();
    const landed: { result?: unknown } = {};
    await expect(step(hub).merge(crashing(journal, true, landed))).rejects.toThrow('plug pulled');
    expect(merges(hub)).toHaveLength(1);
    const reopened = Journal.open(dir);
    const out = await step(hub, fakeSonar().sonar, reopened).merge(ctxOn(reopened));
    expect(out).toEqual({ status: 'done', data: MERGED_DATA });
    expect(landed.result).toEqual(MERGED_DATA);
    expect(merges(hub)).toHaveLength(1);
    expect(reopened.entries().at(-1)).toMatchObject({ event: 'effect.done', data: { reconciled: true } });
  });

  it('merges once after a crash before the merge', async () => {
    const hub = fakeGitHub();
    await expect(step(hub).merge(crashing(journal, false, {}))).rejects.toThrow('plug pulled');
    const reopened = Journal.open(dir);
    const out = await step(hub, fakeSonar().sonar, reopened).merge(ctxOn(reopened));
    expect(out).toEqual({ status: 'done', data: MERGED_DATA });
    expect(merges(hub)).toHaveLength(1);
  });

  it('reconciles with the last green receipt of this pull request and head', async () => {
    const hub = fakeGitHub({ state: 'MERGED', mergeSha: MERGE_SHA, mergedAt: MERGED_AT });
    const base = { label: task.issue.key, pullRequest: 7, revision: HEAD, status: 'OK', fetchedAt: FETCHED, executedAt: 'X' };
    journal.append('gatekeeper', 'gate.receipt', { ...base, analysis: 'AN-1' });
    journal.append('gatekeeper', 'gate.receipt', { ...base, analysis: 'AN-3' });
    journal.append('gatekeeper', 'gate.receipt', { ...base, analysis: 'AN-4', status: 'ERROR' });
    journal.append('gatekeeper', 'gate.receipt', { ...base, analysis: 'AN-5', revision: OTHER });
    journal.append('gatekeeper', 'gate.receipt', { ...base, analysis: 'AN-6', pullRequest: 8 });
    journal.append('gatekeeper', 'gate.receipt', { ...base, analysis: 'AN-7', label: 'other' });
    await expect(step(hub).merge(crashing(journal, false, {}))).rejects.toThrow('plug pulled');
    const reopened = Journal.open(dir);
    const out = await step(hub, fakeSonar().sonar, reopened).merge(ctxOn(reopened));
    expect(out).toEqual({ status: 'done', data: { ...MERGED_DATA, analysis: 'AN-3', executedAt: 'X' } });
    expect(merges(hub)).toEqual([]);
  });

  it('stops with needs-you when someone else merged it', async () => {
    const hub = fakeGitHub({ state: 'MERGED', mergeSha: MERGE_SHA, mergedAt: MERGED_AT });
    await expect(step(hub).merge(crashing(journal, false, {}))).rejects.toThrow('plug pulled');
    const reopened = Journal.open(dir);
    const out = await step(hub, fakeSonar().sonar, reopened).merge(ctxOn(reopened));
    expect(out).toEqual({
      status: 'stop',
      outcome: 'needs-you',
      reason: 'Pull request 7 was merged by someone else, without a gate receipt from this night.',
      data: { pullRequest: 7, url: PR_URL },
    });
    expect(merges(hub)).toEqual([]);
  });
});

describe('the merge command', () => {
  it('appears only in src/agents/gatekeeper.ts', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(10);
    const found: string[] = [];
    for (const file of files) {
      const text = readFileSync(join('src', file), 'utf8');
      if (text.includes("'pr', 'merge'") || text.includes('pr merge') || text.includes('/merge')) found.push(file.replaceAll('\\', '/'));
    }
    expect(found).toEqual(['agents/gatekeeper.ts']);
  });
});
