import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SubagentRunInput } from '@future-agi/omega-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { costSummary } from '../src/cost.js';
import { Journal, verifyChain } from '../src/journal.js';
import { checkMcp, denyHooks, mcpAddArgs, NOT_REPORTED, REFUSAL_MESSAGE, TirionFixer, type RunnerResult, type SubagentRunnerLike } from '../src/tirion.js';
import { fakeExec, testConfig } from './helpers.js';

const MODEL_KEY = 'sk-model-key-0001';
const SONAR_TOKEN = 'sq-sonar-token-0002';
const BRIEF = 'Fix issue AZ-1 in src/a.ts without touching tests.';
let root: string;
let worktree: string;
let journal: Journal;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-tirion-'));
  worktree = join(root, 'worktrees', 'az-1');
  mkdirSync(worktree, { recursive: true });
  journal = Journal.open(join(root, 'run'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function stream(opts: { outcome?: string; session?: boolean; cost?: number; toolStatus?: string; mcp?: string } = {}): string {
  const lines: unknown[] = [];
  if (opts.session !== false) lines.push({ type: 'stream_header', data: { session_id: 'sess_1', model: 'model-x' } });
  if (opts.mcp !== undefined) lines.push({ type: 'mcp_status', data: { servers: [{ name: 'sonar-test', state: opts.mcp }] } });
  if (opts.toolStatus !== undefined) lines.push({ type: 'tool_call_completed', data: { status: opts.toolStatus } });
  lines.push({ type: 'text_delta', data: 'Done.' });
  if (opts.cost !== undefined) lines.push({ type: 'session_usage', data: { cost: { input_tokens: 1, output_tokens: 1, estimated_usd_micros: opts.cost } } });
  if (opts.outcome !== undefined) lines.push({ type: 'run_outcome', data: { outcome: { status: opts.outcome } } });
  return `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`;
}

type Step = Partial<RunnerResult> | Error;

function fakeRunner(steps: Step[]): SubagentRunnerLike & { inputs: SubagentRunInput[] } {
  const inputs: SubagentRunInput[] = [];
  return {
    inputs,
    async run(input) {
      inputs.push(input);
      const step = steps.shift() ?? new Error('no more steps');
      if (step instanceof Error) throw step;
      return { exitCode: 0, stdout: '', timedOut: false, cancelled: false, ...step };
    },
  };
}

function fixer(steps: Step[]) {
  const runner = fakeRunner(steps);
  const f = new TirionFixer({
    config: testConfig(),
    tirionHome: join(root, 'tirion-home'),
    env: { PATH: 'p', HOME: 'h', LANG: 'C', OTHER: 'x', ANTHROPIC_API_KEY: 'host-key' },
    secrets: { modelKey: MODEL_KEY, sonarToken: SONAR_TOKEN },
    journal,
    runner,
  });
  return { f, runner };
}

const input = () => ({ label: 'AZ-1', brief: BRIEF, worktree, relativeWorktree: 'worktrees/az-1' });

function events() {
  return journal.entries().map((e) => ({ event: e.event, actor: e.actor, data: e.data }));
}

function assertSecretsKept(): void {
  const text = readFileSync(journal.file, 'utf8');
  for (const secret of [MODEL_KEY, SONAR_TOKEN, BRIEF, 'Done.', root]) expect(text).not.toContain(secret);
  expect(verifyChain(journal.file).ok).toBe(true);
}

describe('TirionFixer', () => {
  it('succeeds on exit 0 with a completed outcome', async () => {
    const { f, runner } = fixer([{ stdout: stream({ outcome: 'completed', cost: 1200, toolStatus: 'Error', mcp: 'ready' }) }]);
    const r = await f.run(input());
    expect(r).toEqual({ ok: true, needsYou: false, sessionId: 'sess_1', attempts: 1, costUsdMicros: 1200, toolErrors: 1, sonarqube: 'ready', finalText: 'Done.' });
    const run = runner.inputs[0]!;
    expect(run.stdin).toBe('');
    expect(run.traceValueFree).toBe(true);
    expect(run.parent?.agentId).toBe('fixer');
    expect(run.profile).toMatchObject({ id: 'tirion-fixer', runtime: 'code-agent', command: 'tirion-test' });
    expect(run.profile.args).toEqual([
      '--prompt', BRIEF, '--cd', worktree, '--format', 'jsonl', '--timeout', '60',
      '--prompt-permission-mode', 'fail-on-ask', '--hooks-config', denyHooks(), '--build-provider-profile', 'prov', '--build-base-model', 'model-x',
    ]);
    expect(run.profile.env).toEqual({
      PATH: 'p', HOME: 'h', LANG: 'C', TIRION_HOME: join(root, 'tirion-home'), TEST_MODEL_KEY: MODEL_KEY, TEST_SONAR_TOKEN: SONAR_TOKEN,
    });
    expect(run.timeoutMs).toBe(65_000);
    expect(run.sandbox.mode).toBe('local');
    for (const i of runner.inputs) expect(JSON.stringify(i.profile.args)).not.toMatch(/sk-model|sq-sonar/);
    const [started, finished] = events();
    expect(started).toEqual({ event: 'tirion.started', actor: 'fixer', data: { label: 'AZ-1', attempt: 1, worktree: 'worktrees/az-1' } });
    expect(finished!.data).toMatchObject({
      label: 'AZ-1', attempt: 1, sessionId: 'sess_1', model: 'model-x', exitCode: 0, outcome: 'completed', costUsdMicros: 1200,
      toolCalls: 1, toolErrors: 1, sonarqube: 'ready',
    });
    expect(finished!.data.briefSha256).toMatch(/^[0-9a-f]{64}$/);
    assertSecretsKept();
  });

  it('does not trust exit 0 without a run outcome or a session id', async () => {
    const noOutcome = await fixer([{ stdout: stream({ cost: 5 }) }]).f.run(input());
    expect(noOutcome).toMatchObject({ ok: false, needsYou: true, reason: 'tirion did not finish (outcome missing)', attempts: 1, sonarqube: NOT_REPORTED });
    const failed = await fixer([{ stdout: stream({ outcome: 'failed' }) }]).f.run(input());
    expect(failed.reason).toBe('tirion did not finish (outcome failed)');
    const noSession = await fixer([{ stdout: stream({ outcome: 'completed', session: false }) }]).f.run(input());
    expect(noSession.reason).toBe('tirion reported no session id');
    assertSecretsKept();
  });

  it('retries 75 once and adds the costs', async () => {
    const { f, runner } = fixer([
      { exitCode: 75, stdout: stream({ cost: 300 }) },
      { stdout: stream({ outcome: 'completed', cost: 700 }) },
    ]);
    const r = await f.run(input());
    expect(r).toMatchObject({ ok: true, attempts: 2, costUsdMicros: 1000 });
    expect(runner.inputs).toHaveLength(2);
    expect(events().map((e) => `${e.event}#${String(e.data.attempt)}`)).toEqual([
      'tirion.started#1', 'tirion.finished#1', 'tirion.started#2', 'tirion.finished#2',
    ]);
    expect(costSummary(journal.entries())).toEqual({ totalUsdMicros: 1000, runs: 2, unaccountedRuns: 0, byLabel: { 'AZ-1': 1000 } });
    assertSecretsKept();
  });

  it('stops after two attempts when 75 repeats', async () => {
    const { f, runner } = fixer([{ exitCode: 75 }, { exitCode: 75 }, { exitCode: 0 }]);
    const r = await f.run(input());
    expect(r).toMatchObject({ ok: false, needsYou: true, attempts: 2, reason: 'tirion exited 75 (after 2 attempts)' });
    expect(runner.inputs).toHaveLength(2);
  });

  it('does not retry 143, a timeout or a cancel', async () => {
    const killed = fixer([{ exitCode: 143, stdout: stream(), timedOut: false }]);
    expect(await killed.f.run(input())).toMatchObject({ ok: false, needsYou: true, attempts: 1, reason: 'tirion exited 143' });
    expect(killed.runner.inputs).toHaveLength(1);
    expect((await fixer([{ exitCode: 75, timedOut: true }]).f.run(input())).reason).toBe('tirion timed out');
    expect((await fixer([{ exitCode: 0, cancelled: true }]).f.run(input())).reason).toBe('tirion was cancelled');
  });

  it('journals a runner that throws, and the chain still verifies', async () => {
    const { f } = fixer([new Error(`spawn failed with ${SONAR_TOKEN} in ${root}`)]);
    const r = await f.run(input());
    expect(r).toMatchObject({ ok: false, needsYou: true, attempts: 1, reason: 'tirion could not be run', costUsdMicros: 0 });
    const finished = events().at(-1)!;
    expect(finished.event).toBe('tirion.finished');
    expect(finished.data).toMatchObject({ exitCode: null, sessionId: null, outcome: null, usage: null, costUsdMicros: null, sonarqube: NOT_REPORTED });
    expect(costSummary(journal.entries()).unaccountedRuns).toBe(1);
    assertSecretsKept();
  });

  it('runs through the real runner type by default', () => {
    const f = new TirionFixer({ config: testConfig(), tirionHome: 'th', secrets: { modelKey: 'k', sonarToken: 's' }, journal });
    expect(f.childEnv()).toMatchObject({ TIRION_HOME: 'th', TEST_MODEL_KEY: 'k', TEST_SONAR_TOKEN: 's' });
  });
});

interface HookDocument {
  hooks: { PermissionRequest: { matcher: string; hooks: { type: string; command: string }[] }[] };
}

function runHook(doc: string): unknown {
  const parsed = JSON.parse(doc) as HookDocument;
  const [entry] = parsed.hooks.PermissionRequest;
  expect(entry!.matcher).toBe('*');
  const [hook] = entry!.hooks;
  expect(hook!.type).toBe('command');
  return JSON.parse(execFileSync('/bin/sh', ['-c', hook!.command], { encoding: 'utf8' }));
}

describe('denyHooks', () => {
  const denial = (message: string) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } });

  it('denies with the refusal message when run by /bin/sh', () => {
    expect(runHook(denyHooks())).toEqual(denial(REFUSAL_MESSAGE));
  });

  it('keeps quotes, percent signs and backslashes intact', () => {
    const message = String.raw`it's "refused" 100% \n \ done`;
    expect(runHook(denyHooks(message))).toEqual(denial(message));
  });

  it('allows nothing', () => {
    expect(denyHooks()).not.toMatch(/allow/i);
  });

  it('stays in fail-on-ask with the hooks in the arguments', () => {
    const args = fixer([]).f.args(BRIEF, worktree);
    expect(args[args.indexOf('--prompt-permission-mode') + 1]).toBe('fail-on-ask');
    expect(args[args.indexOf('--hooks-config') + 1]).toBe(denyHooks());
  });
});

describe('MCP helpers', () => {
  it('builds the ADR 0008 arguments from the config', () => {
    expect(mcpAddArgs(testConfig())).toEqual([
      'mcp', 'add', 'sonar-test', '--user', '--transport', 'http', '--url', 'https://mcp.example/mcp',
      '--bearer-token-env-var', 'TEST_SONAR_TOKEN', '--http-header', 'SONARQUBE_ORG=crew-org',
      '--http-header', 'SONARQUBE_READ_ONLY=true', '--permission-default', 'allow',
    ]);
  });

  it('tests the server with the token in the environment only', async () => {
    const { exec, calls } = fakeExec(() => ({ code: 0 }));
    const ok = await checkMcp({ config: testConfig(), tirionHome: root, env: { PATH: 'p', SECRET: 'x' }, sonarToken: SONAR_TOKEN, exec });
    expect(ok).toEqual({ ok: true, exitCode: 0 });
    expect(calls[0]!.command).toBe('tirion-test');
    expect(calls[0]!.args).toEqual(['mcp', 'test', 'sonar-test']);
    expect(calls[0]!.opts.env).toEqual({ PATH: 'p', TIRION_HOME: root, TEST_SONAR_TOKEN: SONAR_TOKEN });
    expect(calls[0]!.opts.secrets).toEqual([SONAR_TOKEN]);
    const failing = fakeExec(() => ({ code: 1 }));
    expect(await checkMcp({ config: testConfig(), tirionHome: root, sonarToken: SONAR_TOKEN, exec: failing.exec })).toEqual({ ok: false, exitCode: 1 });
  });
});
