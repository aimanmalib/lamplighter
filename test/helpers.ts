import { readFileSync } from 'node:fs';
import type { LamplighterConfig } from '../src/config.js';
import type { Exec, ExecOptions, ExecResult } from '../src/exec.js';

/** A copy of the shipped config with test values, so no test locks an operator value. */
export function testConfig(): LamplighterConfig {
  const cfg = structuredClone(JSON.parse(readFileSync('lamplighter.config.json', 'utf8'))) as LamplighterConfig;
  cfg.target.repo = 'crew-owner/target';
  cfg.target.sonarProject = 'crew_target';
  cfg.target.baseBranch = 'main';
  cfg.sonar.host = 'https://sonar.example';
  cfg.sonar.organization = 'crew-org';
  cfg.sonar.tokenEnv = 'TEST_SONAR_TOKEN';
  cfg.sonar.mcp = { name: 'sonar-test', url: 'https://mcp.example/mcp', readOnly: true };
  cfg.github = {
    command: 'gh-test',
    branchPrefix: 'crew/',
    timeoutSeconds: 5,
    committer: { name: 'Crew Test', email: 'crew@test.invalid' },
  };
  cfg.target = {
    ...cfg.target,
    commandTimeoutSeconds: 30,
    sources: ['lib/'],
    lcov: 'cov/lcov.info',
    pinFile: 'test/pin-{slug}.test.mjs',
    pinTest: 'node --test {pinFile}',
    pinCoverage: 'cover {pinFile}',
  };
  cfg.limits = { ...cfg.limits, maxPinLines: 50, maxBriefWords: 100, excerptLines: 20, feedbackLines: 20 };
  cfg.paths = { ...cfg.paths, workspace: 'ws' };
  cfg.tirion = { command: 'tirion-test', timeoutSeconds: 60, killGraceSeconds: 5, permissionMode: 'fail-on-ask', retryExitCodes: [75] };
  cfg.models.tirion = { provider: 'prov', model: 'model-x', keyEnv: 'TEST_MODEL_KEY' };
  cfg.night = { ...cfg.night, maxUsd: 10, maxUsdPerTask: 2 };
  return cfg;
}

export interface RecordedCall {
  command: string;
  args: string[];
  opts: ExecOptions;
}

export type FakeAnswer = Partial<ExecResult> | ((call: RecordedCall) => Partial<ExecResult> | Promise<Partial<ExecResult>>);

/** A fake `Exec` that records every call and answers through `answer`. */
export function fakeExec(answer: (call: RecordedCall) => FakeAnswer | undefined): { exec: Exec; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const exec: Exec = async (command, args, opts) => {
    const call = { command, args: [...args], opts };
    calls.push(call);
    let reply = answer(call) ?? {};
    if (typeof reply === 'function') reply = await reply(call);
    return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, ...reply };
  };
  return { exec, calls };
}
