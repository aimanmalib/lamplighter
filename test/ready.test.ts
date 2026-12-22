import { existsSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXIT_OK, EXIT_RESTART, EXIT_USAGE } from '../src/cli-shared.js';
import { main } from '../src/cli.js';
import type { LamplighterConfig } from '../src/config.js';
import { findAbsolutePath } from '../src/journal.js';
import { READY_PROMPT, runReady, type SonarLike } from '../src/ready.js';
import { tempDirs } from './crew-fakes.js';
import type { ExecResult } from '../src/exec.js';
import { fakeExec, testConfig, type RecordedCall } from './helpers.js';

const MODEL_KEY = 'sk-ready-model-key-1';
const SONAR_TOKEN = 'sq-ready-sonar-token-2';
const temp = tempDirs('lamplighter-ready-');
let root = '';
let tmpRoot = '';

beforeEach(() => {
  root = realpathSync(temp.make());
  tmpRoot = temp.make();
  vi.stubEnv('LAMPLIGHTER_STATE', root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  temp.cleanup();
});

function readyConfig(): LamplighterConfig {
  const cfg = testConfig();
  cfg.paths = { state: 'state', secretsFile: 'state/secrets.env', runs: 'runs', workspace: 'ws' };
  cfg.rules = { allow: ['typescript:S1481'], deny: [] };
  return cfg;
}

type Reply = Partial<ExecResult>;
/** Per kind of call: one reply, or one for the n-th call of that kind. */
type Answers = Partial<Record<'gh' | 'mcpTest' | 'mcpAdd' | 'model', Reply | ((n: number) => Reply)>>;

const TOOLS_OK = '{"tools":{"calls":1,"successes":1,"errors":0,"denials":0}}\n';

const isMcp = (call: RecordedCall, sub: string): boolean => call.args[0] === 'mcp' && call.args[1] === sub;

/** The files in the model run's folder, as seen during each model call. */
let modelFolders: string[][] = [];

function world(answers: Answers = {}) {
  modelFolders = [];
  const counts = new Map<string, number>();
  const pick = (kind: keyof Answers, fallback: Reply): Reply => {
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    const answer = answers[kind] ?? fallback;
    return typeof answer === 'function' ? answer(n) : answer;
  };
  return fakeExec((call) => {
    if (call.command === 'gh-test') return pick('gh', { stdout: 'true\n' });
    if (isMcp(call, 'test')) return pick('mcpTest', {});
    if (isMcp(call, 'add')) return pick('mcpAdd', {});
    modelFolders.push(readdirSync(call.opts.cwd));
    return pick('model', { stdout: TOOLS_OK });
  });
}

interface Run {
  code: number;
  lines: string[];
  calls: RecordedCall[];
}

async function ready(opts: { answers?: Answers; sonar?: SonarLike; env?: Record<string, string>; config?: LamplighterConfig } = {}): Promise<Run> {
  const { exec, calls } = world(opts.answers);
  const lines: string[] = [];
  const sonar: SonarLike = opts.sonar ?? { openIssues: async () => [1, 2, 3] };
  const env = opts.env ?? { PATH: '/usr/bin', HOME: '/home/x', OTHER: 'o', TEST_MODEL_KEY: MODEL_KEY, TEST_SONAR_TOKEN: SONAR_TOKEN };
  const code = await runReady({ config: opts.config ?? readyConfig(), out: (l) => lines.push(l), env, exec, sonar: () => sonar, tmpRoot });
  return { code, lines, calls };
}

function noLeaks(run: Run): void {
  for (const line of run.lines) {
    expect(line).not.toContain(MODEL_KEY);
    expect(line).not.toContain(SONAR_TOKEN);
    expect(findAbsolutePath(line), line).toBeUndefined();
    expect(line).toMatch(/^(?:ok {4}|FAIL {2})\S/);
  }
}

describe('lamplighter ready', () => {
  it('passes every check, one line each, and prints no secret and no path', async () => {
    const run = await ready();
    expect(run.code).toBe(EXIT_OK);
    expect(run.lines).toEqual([
      'ok    configuration is ready for a night',
      'ok    secrets TEST_MODEL_KEY and TEST_SONAR_TOKEN exist',
      'ok    SonarQube answers for crew_target: 3 open issues on main',
      'ok    GitHub: gh-test may push to crew-owner/target',
      "ok    Tirion's SonarQube server sonar-test",
      "ok    Tirion's model prov:model-x answers and runs a command",
    ]);
    noLeaks(run);
    expect(run.calls.some((c) => isMcp(c, 'add'))).toBe(false);
  });

  it('asks gh for the push permission of the target repository', async () => {
    const run = await ready();
    const gh = run.calls.find((c) => c.command === 'gh-test');
    expect(gh?.args).toEqual(['api', 'repos/crew-owner/target', '--jq', '.permissions.push']);
    expect(Object.values(gh?.opts.env ?? {})).not.toContain(SONAR_TOKEN);
    expect(Object.values(gh?.opts.env ?? {})).not.toContain(MODEL_KEY);
  });

  it('runs the model once headless in a folder holding only the ready test, removed afterwards, like the Fixer', async () => {
    const run = await ready();
    const model = run.calls.find((c) => c.args[0] === '--prompt');
    expect(model?.command).toBe('tirion-test');
    expect(model?.args.slice(0, 2)).toEqual(['--prompt', READY_PROMPT]);
    expect(model?.args).toContain('result-json');
    expect(model?.args.join(' ')).toContain('--prompt-permission-mode fail-on-ask');
    expect(model?.args.join(' ')).toContain('--build-provider-profile prov --build-base-model model-x');
    expect(model?.opts.cwd.startsWith(tmpRoot)).toBe(true);
    expect(model?.args[model.args.indexOf('--cd') + 1]).toBe(model?.opts.cwd);
    expect(model?.opts.env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/x',
      TIRION_HOME: join(root, 'tirion'),
      TEST_MODEL_KEY: MODEL_KEY,
      TEST_SONAR_TOKEN: SONAR_TOKEN,
    });
    expect(modelFolders).toEqual([['ready.test.mjs']]);
    expect(READY_PROMPT).toContain('node --test ready.test.mjs');
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it('registers the SonarQube server once when its test fails, then tests again', async () => {
    const run = await ready({ answers: { mcpTest: (n: number) => ({ code: n === 1 ? 1 : 0 }) } });
    expect(run.code).toBe(EXIT_OK);
    expect(run.lines).toContain("ok    Tirion's SonarQube server sonar-test (registered now)");
    const mcp = run.calls.filter((c) => c.args[0] === 'mcp').map((c) => c.args.slice(0, 3).join(' '));
    expect(mcp).toEqual(['mcp test sonar-test', 'mcp add sonar-test', 'mcp test sonar-test']);
    const add = run.calls.find((c) => isMcp(c, 'add'));
    expect(add?.args).toContain('--bearer-token-env-var');
    expect(Object.values(add?.opts.env ?? {})).not.toContain(SONAR_TOKEN);
    expect(add?.opts.env.TIRION_HOME).toBe(join(root, 'tirion'));
    expect(existsSync(join(root, 'tirion'))).toBe(true);
    noLeaks(run);
  });

  it('fails the server check when the test still fails after registering', async () => {
    const run = await ready({ answers: { mcpTest: { code: 1 }, mcpAdd: { code: 3 } } });
    expect(run.code).toBe(EXIT_RESTART);
    expect(run.lines[4]).toBe("FAIL  Tirion's SonarQube server sonar-test: registering it exited 3, but the test exits 1");
    expect(run.lines[5]).toMatch(/^ok {4}Tirion's model/);
  });

  it('fails the SonarQube check and still runs every other check', async () => {
    const sonar: SonarLike = {
      openIssues: async () => {
        throw new Error('GET api/issues/search failed: HTTP 401');
      },
    };
    const run = await ready({ sonar });
    expect(run.code).toBe(EXIT_RESTART);
    expect(run.lines[2]).toBe('FAIL  SonarQube answers for crew_target: GET api/issues/search failed: HTTP 401');
    expect(run.lines).toHaveLength(6);
    expect(run.lines.slice(3).every((l) => l.startsWith('ok'))).toBe(true);
  });

  it('fails the GitHub check without push permission and when gh fails', async () => {
    const denied = await ready({ answers: { gh: { stdout: 'false\n' } } });
    expect(denied.code).toBe(EXIT_RESTART);
    expect(denied.lines[3]).toBe('FAIL  GitHub: gh-test may push to crew-owner/target: push permission is "false"');
    const broken = await ready({ answers: { gh: { code: 1, stdout: '' } } });
    expect(broken.lines[3]).toBe('FAIL  GitHub: gh-test may push to crew-owner/target: gh api failed (exit 1)');
    noLeaks(broken);
  });

  it('fails the model check on a non-zero exit and on a timeout, and removes the folder', async () => {
    const exited = await ready({ answers: { model: { code: 1 } } });
    expect(exited.code).toBe(EXIT_RESTART);
    expect(exited.lines[5]).toBe("FAIL  Tirion's model prov:model-x answers and runs a command: tirion exited 1");
    const slow = await ready({ answers: { model: { code: null, signal: 'SIGKILL', timedOut: true } } });
    expect(slow.lines[5]).toBe("FAIL  Tirion's model prov:model-x answers and runs a command: timed out");
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it('fails the model check when its tool call failed although tirion exited 0', async () => {
    const stdout = '{"tools":{"calls":1,"successes":0,"errors":1,"denials":0}}\n';
    const run = await ready({ answers: { model: { code: 0, stdout } } });
    expect(run.code).toBe(EXIT_RESTART);
    expect(run.lines[5]).toBe(
      "FAIL  Tirion's model prov:model-x answers and runs a command: its shell tool did not run a command (0 successes, 1 errors)",
    );
    const none = await ready({ answers: { model: { code: 0, stdout: '{"tools":{"calls":0,"successes":0,"errors":0,"denials":0}}' } } });
    expect(none.lines[5]).toBe(
      "FAIL  Tirion's model prov:model-x answers and runs a command: its shell tool did not run a command (0 successes, 0 errors)",
    );
    noLeaks(run);
  });

  it('fails the model check when its stdout is no result-json document', async () => {
    for (const stdout of ['ready\n', '', '{"tools":{"successes":"1","errors":0}}', '[1]']) {
      const run = await ready({ answers: { model: { code: 0, stdout } } });
      expect(run.code).toBe(EXIT_RESTART);
      expect(run.lines[5]).toBe("FAIL  Tirion's model prov:model-x answers and runs a command: it gave no readable result");
    }
  });

  it('gives both Tirion checks the real path of a linked tirion folder as TIRION_HOME', async () => {
    const target = realpathSync(temp.make());
    symlinkSync(target, join(root, 'tirion'));
    const run = await ready();
    expect(run.code).toBe(EXIT_OK);
    const mcp = run.calls.find((c) => isMcp(c, 'test'));
    const model = run.calls.find((c) => c.args[0] === '--prompt');
    expect(mcp?.opts.env.TIRION_HOME).toBe(target);
    expect(model?.opts.env.TIRION_HOME).toBe(target);
    noLeaks(run);
  });

  it('fails both Tirion checks when the tirion folder cannot be made, and runs the other checks', async () => {
    writeFileSync(join(root, 'tirion'), 'no folder\n');
    const run = await ready();
    expect(run.code).toBe(EXIT_RESTART);
    expect(run.lines).toHaveLength(6);
    expect(run.lines.slice(0, 4).every((l) => l.startsWith('ok'))).toBe(true);
    expect(run.lines[4]).toMatch(/^FAIL {2}Tirion's SonarQube server sonar-test: \S/);
    expect(run.lines[5]).toMatch(/^FAIL {2}Tirion's model prov:model-x answers and runs a command: \S/);
    expect(run.calls.some((c) => c.command === 'tirion-test')).toBe(false);
    noLeaks(run);
  });

  it('adds the first line of the model run\'s stderr, with the home folder as ~ and no other path', async () => {
    const refused = 'tirion: refusing TIRION_HOME /home/x/state/tirion: /home/x may be written by others';
    const run = await ready({ answers: { model: { code: 1, stderr: `\n  ${refused}\nsecond line\n` } } });
    expect(run.lines[5]).toBe("FAIL  Tirion's model prov:model-x answers and runs a command: tirion exited 1: tirion: refusing TIRION_HOME ~/state/tirion: ~ may be written by others");
    noLeaks(run);
    const long = await ready({ answers: { model: { code: 1, stderr: `${'y'.repeat(300)}\n` } } });
    expect(long.lines[5]).toBe(`FAIL  Tirion's model prov:model-x answers and runs a command: tirion exited 1: ${'y'.repeat(200)}`);
    const other = await ready({ answers: { model: { code: 1, stderr: 'cannot write /tmp/elsewhere or /home/xy\n' } } });
    expect(other.lines[5]).toBe("FAIL  Tirion's model prov:model-x answers and runs a command: tirion exited 1: (message withheld: contains an absolute path)");
    noLeaks(other);
  });

  it('adds the first line of the server test\'s stderr when the server check fails', async () => {
    const stderr = 'error: server sonar-test in /home/x/state/tirion/mcp.json does not answer\n';
    const run = await ready({ answers: { mcpTest: { code: 1, stderr }, mcpAdd: { code: 0 } } });
    expect(run.lines[4]).toBe(
      "FAIL  Tirion's SonarQube server sonar-test: registered, but the test exits 1: error: server sonar-test in ~/state/tirion/mcp.json does not answer",
    );
    noLeaks(run);
  });

  it('reads the secrets from the secrets file below the state folder', async () => {
    writeFileSync(join(root, 'secrets.env'), `TEST_MODEL_KEY=${MODEL_KEY}\nTEST_SONAR_TOKEN="${SONAR_TOKEN}"\n`);
    const run = await ready({ env: { PATH: '/usr/bin', HOME: '/home/x' } });
    expect(run.code).toBe(EXIT_OK);
    noLeaks(run);
  });

  it('names missing secrets and says which checks need them', async () => {
    const run = await ready({ env: { PATH: '/usr/bin', HOME: '/home/x', TEST_MODEL_KEY: MODEL_KEY } });
    expect(run.code).toBe(EXIT_RESTART);
    expect(run.lines[1]).toBe('FAIL  secrets TEST_MODEL_KEY and TEST_SONAR_TOKEN exist: TEST_SONAR_TOKEN not set in the environment or in the secrets file');
    expect(run.lines[2]).toBe('FAIL  SonarQube answers for crew_target: needs TEST_SONAR_TOKEN');
    expect(run.lines[3]).toMatch(/^ok {4}GitHub/);
    expect(run.lines[4]).toBe("FAIL  Tirion's SonarQube server sonar-test: needs TEST_SONAR_TOKEN");
    expect(run.lines[5]).toBe("FAIL  Tirion's model prov:model-x answers and runs a command: needs both secrets");
    expect(run.calls.some((c) => c.command === 'tirion-test')).toBe(false);
    noLeaks(run);
  });

  it('exits 2 when the configuration is not ready for a night, after running the other checks', async () => {
    const config = readyConfig();
    config.target.sonarProject = '';
    const run = await ready({ config });
    expect(run.code).toBe(EXIT_USAGE);
    expect(run.lines[0]).toBe('FAIL  configuration is ready for a night: /target/sonarProject: must not be empty');
    expect(run.lines).toHaveLength(6);
  });

  it('is a command of the cli that takes no arguments', async () => {
    const err: string[] = [];
    const io = { out: () => undefined, err: (l: string) => err.push(l) };
    expect(await main(['ready', 'now'], io, { loadConfig: () => readyConfig() })).toBe(EXIT_USAGE);
    expect(err[0]).toBe('error: ready takes no arguments');
  });
});
