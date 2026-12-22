import type { LamplighterConfig } from '../config.js';
import type { GitHub, PullRequest } from '../github.js';
import { fillPin, pinFileFor } from '../guards.js';
import type { Journal, JsonObject } from '../journal.js';
import { SHA40 } from '../json.js';
import { reportedTask, type AnalysisResult, type AnalysisScope } from '../scanner.js';
import type { SonarClient } from '../sonar.js';
import type { StepContext, StepHandler, StepOutcome } from '../steps.js';
import { runInTime, runSuite, type Problem } from '../suite.js';
import type { Workspace } from '../workspace.js';
import { fixDiffProblem, handedCommit, issueRange, pinCheck, type CheckWorkspace } from './fixer.js';

export interface VerifierOptions {
  config: LamplighterConfig;
  workspace: CheckWorkspace & Pick<Workspace, 'fetchBase'>;
  github: Pick<GitHub, 'branchName' | 'ensurePushed' | 'remoteSha' | 'ensurePullRequest' | 'findPullRequest'>;
  sonar: Pick<SonarClient, 'receipt' | 'gate' | 'pullRequest' | 'openIssues' | 'issue' | 'waitForTask'>;
  /** `runAnalysis` with everything but the scope bound. */
  analyse: (scope: AnalysisScope) => Promise<AnalysisResult>;
  journal: Pick<Journal, 'append' | 'logLine'>;
}

/** The first failed check, and the red suite runs that passed when repeated. */
interface Checked {
  problem?: Problem;
  flakyRuns: number;
}

interface Opened {
  number: number;
  url: string;
  headSha: string;
}

function needsYou(reason: string, data?: JsonObject): StepOutcome {
  return data === undefined ? { status: 'stop', outcome: 'needs-you', reason } : { status: 'stop', outcome: 'needs-you', reason, data };
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

async function command(opts: VerifierOptions, line: string, name: string, failure: string): Promise<Problem | undefined> {
  const result = await runInTime(opts, line, name);
  return result.ok ? undefined : { reason: failure };
}

/** `limits.testRuns` green runs of the full suite; a red run that passed when repeated is flaky, not one of them. */
async function suiteRuns(opts: VerifierOptions, ctx: StepContext): Promise<Checked> {
  const runs = opts.config.limits.testRuns;
  let flakyRuns = 0;
  for (let run = 1; run <= runs; run++) {
    const failure = `the test suite failed in run ${run} of ${runs}`;
    const result = await runSuite(opts, { label: ctx.task.issue.key, actor: 'verifier', failure });
    flakyRuns += result.flaky;
    if (result.problem !== undefined) return { problem: { reason: result.problem.reason }, flakyRuns };
  }
  return { flakyRuns };
}

/** Every check before a push, from the two commit ids alone; the first failure, if any. */
async function checkCommits(opts: VerifierOptions, ctx: StepContext, pin: string, fix: string): Promise<Checked> {
  const { config, workspace } = opts;
  const { issue } = ctx.task;
  const pinProblem = await pinCheck(opts, ctx.task, pin);
  if (pinProblem !== undefined) return { problem: { reason: `the pin commit fails its check again: ${pinProblem.reason}` }, flakyRuns: 0 };
  const fixProblem = await fixDiffProblem(opts, issue, pin, fix);
  if (fixProblem !== undefined) return { problem: { reason: `the fix commit fails its check again: ${fixProblem.reason}` }, flakyRuns: 0 };
  await workspace.checkout(fix);
  const pinTest = fillPin(config.target.pinTest, pinFileFor(config, issue));
  const pinFailed = await command(opts, pinTest, 'the pin test', 'the pin test fails on the fixed code');
  if (pinFailed !== undefined) return { problem: pinFailed, flakyRuns: 0 };
  const suite = await suiteRuns(opts, ctx);
  if (suite.problem !== undefined) return suite;
  const problem = await command(opts, config.target.coverage, 'the coverage run', 'the coverage run fails on the fixed code');
  return { problem, flakyRuns: suite.flakyRuns };
}

function sessionsOf(ctx: StepContext): string {
  const sessions: string[] = [];
  for (const step of ['pin', 'fix'] as const) {
    const id = ctx.results[step]?.sessionId;
    if (typeof id === 'string') sessions.push(`${step} ${id}`);
  }
  return sessions.length === 0 ? 'not reported' : sessions.join(', ');
}

export function pullRequestBody(config: LamplighterConfig, ctx: StepContext, flakyRuns = 0): string {
  const { issue } = ctx.task;
  const range = issueRange(issue);
  const brief = ctx.results.brief?.brief;
  const runs = config.limits.testRuns;
  return [
    `SonarQube issue: ${issue.message}`,
    '',
    `- Rule: ${issue.rule}`,
    `- Location: ${issue.file} lines ${range.start}-${range.end}`,
    `- Pin test: ${pinFileFor(config, issue)}`,
    `- Tirion sessions: ${sessionsOf(ctx)}`,
    '',
    '## Brief',
    '',
    typeof brief === 'string' ? brief : '(none)',
    '',
    '## How it was checked',
    '',
    '- The pin test is a separate commit; run alone, it passes on the old code and executes every line of the range.',
    '- The fix touches the issue\'s lines, stays inside the diff limits and adds no suppression comment.',
    `- The pin test passes on the new code; the full suite passed ${runs} times; the coverage run passed.`,
    ...(flakyRuns > 0 ? [`- ${flakyRuns} run(s) of the suite failed and passed when repeated on the same commit.`] : []),
    '',
    'Opened by Lamplighter.',
  ].join('\n');
}

function toOpened(pr: PullRequest): Opened {
  return { number: pr.number, url: pr.url, headSha: pr.headSha };
}

async function pushAndOpen(opts: VerifierOptions, ctx: StepContext, branch: string, fix: string, flakyRuns: number): Promise<Opened> {
  const { config, workspace, github } = opts;
  const { issue } = ctx.task;
  await ctx.effect<JsonObject>('push', {
    act: async () => {
      await workspace.checkout(fix);
      const pushed = await github.ensurePushed(branch);
      return { branch, sha: pushed.sha };
    },
    reconcile: async () => ((await github.remoteSha(branch)) === fix ? { branch, sha: fix } : undefined),
  });
  return ctx.effect<Opened>('pull-request', {
    act: async () => {
      const title = `Fix ${issue.rule} in ${issue.file}`;
      return toOpened(await github.ensurePullRequest({ branch, title, body: pullRequestBody(config, ctx, flakyRuns) }));
    },
    reconcile: async () => {
      const found = await github.findPullRequest(branch);
      return found === undefined ? undefined : toOpened(found);
    },
  });
}

function analysisEffect(opts: VerifierOptions, ctx: StepContext, scope: AnalysisScope, landed: () => Promise<boolean>): Promise<{ taskId: string }> {
  const { config, workspace, sonar, analyse } = opts;
  return ctx.effect<{ taskId: string }>('analysis', {
    act: async () => ({ taskId: (await analyse(scope)).taskId }),
    reconcile: async () => {
      const found = reportedTask(workspace.dir, scope, config.target.sonarProject);
      if (found === undefined) return undefined;
      await sonar.waitForTask(found.taskId);
      return (await landed()) ? { taskId: found.taskId } : undefined;
    },
  });
}

async function gateProblem(opts: VerifierOptions, ctx: StepContext, key: string, status: string): Promise<string | undefined> {
  const { issue } = ctx.task;
  if (status !== 'OK') {
    const gate = await opts.sonar.gate({ pullRequest: key });
    const metrics = gate.failed.map((c) => c.metricKey);
    const named = metrics.length === 0 ? '' : ` (${metrics.join(', ')})`;
    return `The quality gate is ${status} on the pull request${named}.`;
  }
  const open = await opts.sonar.openIssues({ pullRequest: key }, { rules: [issue.rule] });
  const left = open.filter((found) => found.rule === issue.rule && found.file === issue.file).length;
  if (left > 0) return `The pull request still has ${left} open ${issue.rule} issue(s) in ${issue.file}.`;
  return undefined;
}

async function verify(opts: VerifierOptions, ctx: StepContext): Promise<StepOutcome> {
  const { config, workspace, github, sonar } = opts;
  const pin = handedCommit(ctx, 'pin');
  const fix = handedCommit(ctx, 'fix');
  const { problem, flakyRuns } = await checkCommits(opts, ctx, pin, fix);
  if (problem !== undefined) return needsYou(`Nothing was pushed: ${problem.reason}.`);
  await workspace.checkout(fix);
  const branch = github.branchName(ctx.task.issue.key);
  const pr = await pushAndOpen(opts, ctx, branch, fix, flakyRuns);
  const handOver: JsonObject = { pullRequest: pr.number, url: pr.url };
  if (pr.headSha !== fix) return needsYou(`The head of pull request ${pr.number} is ${short(pr.headSha)}, not the fix commit.`, handOver);
  const key = String(pr.number);
  const scope: AnalysisScope = { pullRequest: key, branch, base: config.target.baseBranch };
  const { taskId } = await analysisEffect(opts, ctx, scope, async () => (await sonar.pullRequest(key))?.commitSha === fix);
  const receipt = await sonar.receipt(key, taskId);
  if (receipt.revision !== fix) {
    throw new Error(`SonarQube analysed ${short(receipt.revision)}, not the fix commit ${short(fix)}`);
  }
  const gate = await gateProblem(opts, ctx, key, receipt.status);
  if (gate !== undefined) return needsYou(gate, handOver);
  const data: JsonObject = {
    pullRequest: pr.number,
    url: pr.url,
    branch,
    headSha: pr.headSha,
    taskId,
    analysis: receipt.analysisKey,
    gate: receipt.status,
    revision: receipt.revision,
    fetchedAt: receipt.fetchedAt,
    executedAt: receipt.executedAt,
    testRuns: config.limits.testRuns,
    flakyRuns,
  };
  return { status: 'done', data };
}

async function record(opts: VerifierOptions, ctx: StepContext): Promise<StepOutcome> {
  const { config, workspace, sonar } = opts;
  const mergeSha = ctx.results.merge?.mergeSha;
  if (typeof mergeSha !== 'string' || !SHA40.test(mergeSha)) throw new Error('step merge handed over no merge commit');
  const base = { branch: config.target.baseBranch };
  await workspace.fetchBase();
  await workspace.checkout(mergeSha);
  const coverage = await runInTime(opts, config.target.coverage, 'the coverage run');
  if (!coverage.ok) return needsYou('Merged, but the coverage run fails on the merged code.');
  const { taskId } = await analysisEffect(opts, ctx, base, async () => true);
  await sonar.waitForTask(taskId);
  const state = await sonar.issue(ctx.task.issue.key, base);
  if (state?.open !== false) return needsYou('merged, but SonarQube still lists the issue');
  const openIssues = (await sonar.openIssues(base)).length;
  return { status: 'done', data: { fixed: true, resolution: state.resolution ?? null, taskId, openIssues } };
}

/** The handlers of steps `verify` and `record`. */
export function createVerifier(opts: VerifierOptions): { verify: StepHandler; record: StepHandler } {
  return { verify: (ctx) => verify(opts, ctx), record: (ctx) => record(opts, ctx) };
}
