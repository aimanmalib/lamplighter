import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVerifier, type VerifierOptions } from '../src/agents/verifier.js';
import type { LamplighterConfig } from '../src/config.js';
import type { PullRequest } from '../src/github.js';
import { fillPin, pinFileFor } from '../src/guards.js';
import { Journal, type JsonObject } from '../src/journal.js';
import type { AnalysisScope } from '../src/scanner.js';
import type { GateReceipt, IssueState, SonarIssue } from '../src/sonar.js';
import type { StepResults } from '../src/steps.js';
import {
  FIXED_SOURCE,
  issue,
  journalText,
  makeTarget,
  passingRun,
  pinText,
  REAL_CLONE_LIMIT_MS,
  redSuite,
  seedTarget,
  stepContext,
  targetConfig,
  timeOutOnce,
  TOKEN,
  type Seed,
  type Target,
} from './target-repo.js';

vi.setConfig({ testTimeout: REAL_CLONE_LIMIT_MS, hookTimeout: REAL_CLONE_LIMIT_MS });

let seed: Seed;
/** The usual pin and fix, committed once in the seed: making two commits takes about 25 git processes. */
let usual: Committed;
let cfg: LamplighterConfig;
let t: Target;
let pinFile: string;

const BRIEF: JsonObject = { brief: 'Replace the index loop with for...of; test with [1, 2, 3] and [].', words: 13, reason: 'Safe.' };
const PR_URL = 'https://github.com/crew-owner/target/pull/7';

interface Committed {
  pin: string;
  fix: string;
  results: StepResults;
}

type Clone = Pick<Seed, 'dir' | 'baseSha' | 'workspace'>;

function put(clone: Clone, file: string, text: string): void {
  mkdirSync(join(clone.dir, file, '..'), { recursive: true });
  writeFileSync(join(clone.dir, file), text);
}

async function commits(clone: Clone, pinBody: string, fixed: string): Promise<Committed> {
  put(clone, pinFile, pinBody);
  const pin = (await clone.workspace.snapshot({ parent: clone.baseSha, ref: 'refs/lamplighter/test/pin', message: 'pin' }))!;
  put(clone, 'lib/a.js', fixed);
  const fix = (await clone.workspace.snapshot({ parent: pin, ref: 'refs/lamplighter/test/fix', message: 'fix' }))!;
  const results: StepResults = {
    brief: BRIEF,
    pin: { commit: pin, file: pinFile, sessionId: 'session-p', attempts: 1 },
    fix: { commit: fix, files: ['lib/a.js'], changedLines: 4, sessionId: 'session-f', attempts: 1 },
  };
  return { pin, fix, results };
}

function fakeGitHub(headOverride?: string) {
  const remote = new Map<string, string>();
  const prs: PullRequest[] = [];
  const calls = { push: 0, create: 0, title: '', body: '' };
  const github: VerifierOptions['github'] = {
    branchName: (key) => `crew/${key.toLowerCase()}`,
    ensurePushed: async (branch) => {
      calls.push += 1;
      const sha = t.git('rev-parse', 'HEAD');
      remote.set(branch, sha);
      return { sha, pushed: true };
    },
    remoteSha: async (branch) => remote.get(branch),
    findPullRequest: async () => prs[0],
    ensurePullRequest: async ({ branch, title, body }) => {
      calls.create += 1;
      calls.title = title;
      calls.body = body;
      const pr: PullRequest = { number: 7, url: PR_URL, state: 'OPEN', headSha: headOverride ?? remote.get(branch)! };
      prs.push(pr);
      return { ...pr, created: true };
    },
  };
  return { github, remote, calls };
}

function fakeSonar(revision: string, over: Partial<VerifierOptions['sonar']> = {}) {
  const receipt = (pullRequest: string): GateReceipt => ({
    pullRequest,
    analysisKey: 'AN-1',
    revision,
    status: 'OK',
    fetchedAt: '2026-12-23T01:00:00.000Z',
    executedAt: '2026-12-23T00:59:00.000Z',
  });
  const sonar: VerifierOptions['sonar'] = {
    receipt: async (pullRequest) => receipt(pullRequest),
    gate: async () => ({ status: 'ERROR', failed: [{ status: 'ERROR', metricKey: 'new_coverage' }] }),
    pullRequest: async (key) => ({ key, commitSha: revision }),
    openIssues: async () => [],
    issue: async () => undefined,
    waitForTask: async (id) => ({ id, status: 'SUCCESS' }),
    ...over,
  };
  return sonar;
}

function analyser(taskId = 'TASK-1', fail?: string) {
  const scopes: AnalysisScope[] = [];
  const analyse = async (scope: AnalysisScope) => {
    scopes.push(scope);
    if (fail !== undefined) throw new Error(fail);
    return { taskId, project: cfg.target.sonarProject, dashboardUrl: 'https://sonar.example/dashboard' };
  };
  return { analyse, scopes };
}

function verifier(github: VerifierOptions['github'], sonar: VerifierOptions['sonar'], analyse = analyser().analyse) {
  return createVerifier({ config: cfg, workspace: t.workspace, github, sonar, analyse, journal: t.journal });
}

function expectCleanJournal(): void {
  const text = journalText(t);
  expect(text).not.toContain(t.root);
  expect(text).not.toContain(TOKEN);
  expect(text).not.toContain('analysisKey');
}

beforeAll(async () => {
  cfg = targetConfig();
  pinFile = pinFileFor(cfg, issue());
  seed = await seedTarget(cfg);
  usual = await commits(seed, pinText(3, 5), FIXED_SOURCE);
  await seed.workspace.checkout(seed.baseSha);
});

afterAll(() => seed.cleanup());

beforeEach(async () => {
  cfg = targetConfig();
  t = await makeTarget(cfg, seed);
});

afterEach(() => t.cleanup());

describe('verify', () => {
  it('re-checks both commits, pushes, opens the pull request and reads the receipt', async () => {
    const { fix, results } = usual;
    const hub = fakeGitHub();
    const { analyse, scopes } = analyser();
    const out = await verifier(hub.github, fakeSonar(fix), analyse).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toEqual({
      status: 'done',
      data: {
        pullRequest: 7,
        url: PR_URL,
        branch: 'crew/az-issue-1',
        headSha: fix,
        taskId: 'TASK-1',
        analysis: 'AN-1',
        gate: 'OK',
        revision: fix,
        fetchedAt: '2026-12-23T01:00:00.000Z',
        executedAt: '2026-12-23T00:59:00.000Z',
        testRuns: cfg.limits.testRuns,
        flakyRuns: 0,
      },
    });
    expect(hub.remote.get('crew/az-issue-1')).toBe(fix);
    expect(scopes).toEqual([{ pullRequest: '7', branch: 'crew/az-issue-1', base: cfg.target.baseBranch }]);
    expect(hub.calls.title).toBe(`Fix ${t.task.issue.rule} in lib/a.js`);
    for (const part of [t.task.issue.message, t.task.issue.rule, 'lib/a.js lines 3-5', BRIEF.brief as string, pinFile, 'pin session-p', 'fix session-f']) {
      expect(hub.calls.body).toContain(part);
    }
    expect(hub.calls.body).toContain(`passed ${cfg.limits.testRuns} times`);
    expect(hub.calls.body).not.toContain('failed and passed when repeated');
    expectCleanJournal();
  });

  it('pushes nothing when the pin does not reach the lines on the old code', async () => {
    const { fix, results } = await commits(t, pinText(9, 10), FIXED_SOURCE);
    const hub = fakeGitHub();
    const out = await verifier(hub.github, fakeSonar(fix)).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you' });
    expect((out as { reason: string }).reason).toContain('Nothing was pushed: the pin commit fails its check again: the pin test does not execute');
    expect(hub.calls.push).toBe(0);
  });

  it('pushes nothing when the pin fails on the new code', async () => {
    const { fix, results } = await commits(t, pinText(3, 5), FIXED_SOURCE.replace('sum += item;', 'sum += item * 2;'));
    const hub = fakeGitHub();
    const out = await verifier(hub.github, fakeSonar(fix)).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: 'Nothing was pushed: the pin test fails on the fixed code.' });
    expect(hub.calls.push).toBe(0);
  });

  it('pushes nothing when the full suite fails', async () => {
    redSuite(t, cfg.target.test, 2, 'AssertionError');
    const { fix, results } = usual;
    const hub = fakeGitHub();
    const out = await verifier(hub.github, fakeSonar(fix)).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toEqual({
      status: 'stop',
      outcome: 'needs-you',
      reason: `Nothing was pushed: the test suite failed in run 1 of ${cfg.limits.testRuns}.`,
    });
    expect(hub.calls.push).toBe(0);
  });

  it('pushes a fix whose suite is red once and green when repeated, and says so', async () => {
    const commands = redSuite(t, cfg.target.test, 1);
    const { fix, results } = usual;
    const hub = fakeGitHub();
    const out = await verifier(hub.github, fakeSonar(fix)).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toMatchObject({ status: 'done', data: { headSha: fix, testRuns: cfg.limits.testRuns, flakyRuns: 1 } });
    expect(commands.filter((c) => c === cfg.target.test)).toHaveLength(cfg.limits.testRuns + 2); // the coverage command is the same line
    expect(hub.calls.body).toContain('\n- 1 run(s) of the suite failed and passed when repeated on the same commit.\n');
    const flaky = t.journal.entries().filter((e) => e.event === 'suite.flaky');
    expect(flaky.map((e) => ({ actor: e.actor, ...e.data }))).toEqual([{ actor: 'verifier', label: t.task.issue.key, tests: ['adds up'], repeats: 1 }]);
    expectCleanJournal();
  });

  it('pushes nothing when the suite is red twice, and names the failing test', async () => {
    redSuite(t, cfg.target.test, 2, '✖ adds up (3.2ms)\n');
    const { fix, results } = usual;
    const hub = fakeGitHub();
    const out = await verifier(hub.github, fakeSonar(fix)).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toEqual({
      status: 'stop',
      outcome: 'needs-you',
      reason: `Nothing was pushed: the test suite failed in run 1 of ${cfg.limits.testRuns} (adds up).`,
    });
    expect(hub.calls.push).toBe(0);
    expect(t.journal.entries().filter((e) => e.event === 'suite.flaky')).toEqual([]);
  });

  it('pushes nothing when the fix commit breaks the diff rules', async () => {
    passingRun(t);
    const { fix, results } = await commits(t, pinText(3, 5), FIXED_SOURCE.replace('(const item of items) {', '(const item of items) { // NOSONAR'));
    const hub = fakeGitHub();
    const out = await verifier(hub.github, fakeSonar(fix)).verify(stepContext(t.journal, t.task, 'verify', results));
    expect((out as { reason: string }).reason).toContain('the fix commit fails its check again: the fix adds a NOSONAR comment');
    expect(hub.calls.push).toBe(0);
  });

  it('throws on a receipt for another commit', async () => {
    passingRun(t);
    const { pin, results } = usual;
    const hub = fakeGitHub();
    const run = verifier(hub.github, fakeSonar(pin)).verify(stepContext(t.journal, t.task, 'verify', results));
    await expect(run).rejects.toThrow(`SonarQube analysed ${pin.slice(0, 12)}, not the fix commit`);
  });

  it('names the failed metrics of a red gate and hands over the pull request', async () => {
    passingRun(t);
    const { fix, results } = usual;
    const sonar = fakeSonar(fix);
    const red = sonar.receipt;
    sonar.receipt = async (pr, id) => ({ ...(await red(pr, id)), status: 'ERROR' });
    const out = await verifier(fakeGitHub().github, sonar).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toEqual({
      status: 'stop',
      outcome: 'needs-you',
      reason: 'The quality gate is ERROR on the pull request (new_coverage).',
      data: { pullRequest: 7, url: PR_URL },
    });
  });

  it('never takes an absent issue key as proof', async () => {
    passingRun(t);
    const { fix, results } = usual;
    const other: SonarIssue = issue({ key: 'AZ-other', startLine: 4, endLine: 4 });
    const sonar = fakeSonar(fix, { openIssues: async () => [other] });
    const out = await verifier(fakeGitHub().github, sonar).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toEqual({
      status: 'stop',
      outcome: 'needs-you',
      reason: `The pull request still has 1 open ${t.task.issue.rule} issue(s) in lib/a.js.`,
      data: { pullRequest: 7, url: PR_URL },
    });
  });

  it('stops when the pull request head is not the fix commit', async () => {
    passingRun(t);
    const { pin, fix, results } = usual;
    const out = await verifier(fakeGitHub(pin).github, fakeSonar(fix)).verify(stepContext(t.journal, t.task, 'verify', results));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you', data: { pullRequest: 7, url: PR_URL } });
  });

  it('reuses an analysis that landed before a crash', async () => {
    passingRun(t);
    const { fix, results } = usual;
    const hub = fakeGitHub();
    const crashing = async (): Promise<never> => {
      put(t, '.scannerwork/report-task.txt', [
        `projectKey=${cfg.target.sonarProject}`,
        'ceTaskId=TASK-9',
        `dashboardUrl=https://sonar.example/dashboard?id=${cfg.target.sonarProject}&pullRequest=7`,
        '',
      ].join('\n'));
      throw new Error('plug pulled');
    };
    await expect(verifier(hub.github, fakeSonar(fix), crashing).verify(stepContext(t.journal, t.task, 'verify', results))).rejects.toThrow('plug pulled');
    const reopened = Journal.open(t.journalDir);
    const { analyse, scopes } = analyser('TASK-NEW');
    const out = await verifier(hub.github, fakeSonar(fix), analyse).verify(stepContext(reopened, t.task, 'verify', results));
    expect(out).toMatchObject({ status: 'done', data: { taskId: 'TASK-9', pullRequest: 7 } });
    expect(scopes).toEqual([]);
    expect(hub.calls).toMatchObject({ push: 1, create: 1 });
    expectCleanJournal();
  });

  const slow: Array<[string, (c: LamplighterConfig) => string]> = [
    ['the pin test', (c) => fillPin(c.target.pinTest, pinFile)],
    ['the test suite', (c) => c.target.test],
    ['the coverage run', (c) => c.target.coverage],
  ];

  it.each(slow)('throws when %s runs out of time; a new process checks the same commit and pushes', async (name, commandOf) => {
    passingRun(t);
    cfg.target.coverage = 'node test/a.test.mjs --coverage';
    const { fix, results } = usual;
    const heads = timeOutOnce(t, commandOf(cfg));
    const hub = fakeGitHub();
    const run = (journal: Journal) => verifier(hub.github, fakeSonar(fix)).verify(stepContext(journal, t.task, 'verify', results));
    await expect(run(t.journal)).rejects.toThrow(`${name} did not finish within ${cfg.target.commandTimeoutSeconds} s`);
    expect(hub.calls.push).toBe(0);
    expect(await run(Journal.open(t.journalDir))).toMatchObject({ status: 'done', data: { headSha: fix } });
    expect(heads.length).toBeGreaterThanOrEqual(2);
    expect(new Set(heads)).toEqual(new Set([fix]));
  });
});

describe('record', () => {
  const closed: IssueState = { issue: issue(), open: false, status: 'CLOSED', resolution: 'FIXED' };

  function recordResults(): StepResults {
    return { merge: { mergeSha: t.baseSha } };
  }

  beforeEach(() => {
    passingRun(t);
  });

  it('counts a closed issue on the base branch as fixed', async () => {
    const { analyse, scopes } = analyser('TASK-B');
    const sonar = fakeSonar(t.baseSha, { issue: async () => closed, openIssues: async () => [issue({ key: 'x' }), issue({ key: 'y' })] });
    const out = await verifier(fakeGitHub().github, sonar, analyse).record(stepContext(t.journal, t.task, 'record', recordResults()));
    expect(out).toEqual({ status: 'done', data: { fixed: true, resolution: 'FIXED', taskId: 'TASK-B', openIssues: 2 } });
    expect(scopes).toEqual([{ branch: cfg.target.baseBranch }]);
    expectCleanJournal();
  });

  it('does not count a merged issue that is still open', async () => {
    const sonar = fakeSonar(t.baseSha, { issue: async () => ({ ...closed, open: true, status: 'OPEN', resolution: undefined }) });
    const out = await verifier(fakeGitHub().github, sonar).record(stepContext(t.journal, t.task, 'record', recordResults()));
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: 'merged, but SonarQube still lists the issue' });
  });

  it('does not count an absent issue key as fixed', async () => {
    const out = await verifier(fakeGitHub().github, fakeSonar(t.baseSha)).record(stepContext(t.journal, t.task, 'record', recordResults()));
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: 'merged, but SonarQube still lists the issue' });
  });

  it('throws when the coverage run runs out of time, and the retry records', async () => {
    const heads = timeOutOnce(t, cfg.target.coverage);
    const sonar = fakeSonar(t.baseSha, { issue: async () => closed });
    const run = () => verifier(fakeGitHub().github, sonar).record(stepContext(t.journal, t.task, 'record', recordResults()));
    await expect(run()).rejects.toThrow(`the coverage run did not finish within ${cfg.target.commandTimeoutSeconds} s`);
    expect(await run()).toMatchObject({ status: 'done', data: { fixed: true } });
    expect(heads).toEqual([t.baseSha, t.baseSha]);
  });

  it('stops when the coverage run really fails on the merged code', async () => {
    t.workspace.run = async () => ({ ok: false, output: 'boom', timedOut: false });
    const out = await verifier(fakeGitHub().github, fakeSonar(t.baseSha)).record(stepContext(t.journal, t.task, 'record', recordResults()));
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: 'Merged, but the coverage run fails on the merged code.' });
  });

  it('throws without a merge commit', async () => {
    const run = verifier(fakeGitHub().github, fakeSonar(t.baseSha)).record(stepContext(t.journal, t.task, 'record', { merge: {} }));
    await expect(run).rejects.toThrow('no merge commit');
  });
});
