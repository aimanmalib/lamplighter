import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LamplighterConfig } from '../src/config.js';
import { runCommand } from '../src/exec.js';
import { effectKey, Journal, type OnceHandlers } from '../src/journal.js';
import type { SonarIssue } from '../src/sonar.js';
import { STEP_ACTORS, type StepContext, type StepName, type StepResults, type Task } from '../src/steps.js';
import type { TirionResult, TirionRunInput } from '../src/tirion.js';
import { Workspace } from '../src/workspace.js';
import { testConfig } from './helpers.js';

/** A token the workspace sees in its environment; it must never reach the journal. */
export const TOKEN = 'gh-secret-token-123';

/** `lib/a.js`; the issue is the loop on lines 3-5. */
export const SOURCE = [
  'export function total(items) {',
  '  let sum = 0;',
  '  for (let i = 0; i < items.length; i++) {',
  '    sum += items[i];',
  '  }',
  '  return sum;',
  '}',
  '',
  'export function half(n) {',
  '  return n / 2;',
  '}',
  '',
].join('\n');

/** A fake coverage tool: runs the pin, then marks as executed the lines its `covers: a-b` comment names. */
const COVER = `import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const pin = process.argv[2];
const run = spawnSync(process.execPath, [pin], { stdio: 'inherit' });
if (run.status !== 0) process.exit(1);
const m = /covers: (\\d+)-(\\d+)/.exec(readFileSync(pin, 'utf8'));
const s = m ? Number(m[1]) : 0;
const e = m ? Number(m[2]) : -1;
const count = readFileSync('lib/a.js', 'utf8').split('\\n').length - 1;
const out = ['SF:lib/a.js'];
for (let i = 1; i <= count; i++) out.push('DA:' + i + ',' + (i >= s && i <= e ? 1 : 0));
out.push('end_of_record', '');
mkdirSync('cov', { recursive: true });
writeFileSync('cov/lcov.info', out.join('\\n'));
`;

const SUITE = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { total, half } from '../lib/a.js';
test('total', () => assert.equal(total([1, 2, 3]), 6));
test('half', () => assert.equal(half(4), 2));
`;

/** A pin test that passes on `lib/a.js` and claims lines `from`-`to`. */
export function pinText(from: number, to: number, extra = ''): string {
  return [
    `// covers: ${from}-${to}`,
    "import assert from 'node:assert/strict';",
    "import { total } from '../lib/a.js';",
    'assert.equal(total([1, 2, 3]), 6);',
    'assert.equal(total([]), 0);',
    extra,
    '',
  ].join('\n');
}

export const FIXED_SOURCE = SOURCE.replace(
  '  for (let i = 0; i < items.length; i++) {\n    sum += items[i];\n  }',
  '  for (const item of items) {\n    sum += item;\n  }',
);

export function issue(overrides: Partial<SonarIssue> = {}): SonarIssue {
  return {
    key: 'AZ-issue-1',
    rule: 'typescript:S4138',
    severity: 'MINOR',
    file: 'lib/a.js',
    startLine: 3,
    endLine: 5,
    message: "Expected a 'for-of' loop instead of a 'for' loop with this simple iteration.",
    ...overrides,
  };
}

/** Test settings; every value the agents read is set here. */
export function targetConfig(): LamplighterConfig {
  const cfg = testConfig();
  cfg.target = {
    ...cfg.target,
    install: 'true',
    test: 'node --test',
    coverage: 'node --test',
    sources: ['lib/'],
    lcov: 'cov/lcov.info',
    pinFile: 'test/pin-{slug}.test.mjs',
    pinTest: 'node --test {pinFile}',
    pinCoverage: 'node tools/cover.mjs {pinFile}',
  };
  cfg.limits = { ...cfg.limits, maxChangedLines: 10, maxChangedFiles: 2, testRuns: 2, pinAttempts: 2, fixAttempts: 2, maxPinLines: 40, feedbackLines: 5 };
  cfg.night = { ...cfg.night, maxUsd: 10, maxUsdPerTask: 2 };
  cfg.paths = { ...cfg.paths, workspace: 'ws' };
  return cfg;
}

export interface Target {
  root: string;
  dir: string;
  baseSha: string;
  workspace: Workspace;
  journalDir: string;
  journal: Journal;
  task: Task;
  git(...args: string[]): string;
  write(file: string, text: string): void;
  read(file: string): string;
  cleanup(): void;
}

function gitEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_') && value !== undefined) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Seed',
    GIT_AUTHOR_EMAIL: 'seed@test.invalid',
    GIT_COMMITTER_NAME: 'Seed',
    GIT_COMMITTER_EMAIL: 'seed@test.invalid',
  };
}

function writeIn(base: string, file: string, text: string): void {
  mkdirSync(join(base, file, '..'), { recursive: true });
  writeFileSync(join(base, file), text);
}

/** A bare origin with a small target project, cloned into a real `Workspace`, and a real `Journal`. */
export async function makeTarget(cfg: LamplighterConfig): Promise<Target> {
  const root = mkdtempSync(join(tmpdir(), 'lamplighter-agents-'));
  const home = join(root, 'home');
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const dir = join(root, 'state', 'ws');
  mkdirSync(home);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd, env: gitEnv(home), encoding: 'utf8' }).trim();
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'init', '--quiet', '-b', 'main', seed);
  writeIn(seed, '.gitignore', 'node_modules/\ncov/\n.scannerwork/\n');
  writeIn(seed, 'package.json', '{ "name": "target", "type": "module", "private": true }\n');
  writeIn(seed, 'lib/a.js', SOURCE);
  writeIn(seed, 'test/a.test.mjs', SUITE);
  writeIn(seed, 'tools/cover.mjs', COVER);
  git(seed, 'add', '-A');
  git(seed, 'commit', '--quiet', '-m', 'seed');
  git(seed, 'push', '--quiet', origin, 'main');
  const workspace = new Workspace({
    dir,
    url: origin,
    baseBranch: 'main',
    install: cfg.target.install,
    commandTimeoutMs: 30_000,
    gitTimeoutMs: 10_000,
    committer: cfg.github.committer,
    exec: runCommand,
    env: { PATH: process.env.PATH, HOME: home, GH_TOKEN: TOKEN },
    stopStrays: async () => 0,
  });
  await workspace.ensure();
  const baseSha = git(dir, 'rev-parse', 'HEAD');
  const journalDir = join(root, 'run');
  return {
    root,
    dir,
    baseSha,
    workspace,
    journalDir,
    journal: Journal.open(journalDir),
    task: { issue: issue(), baseSha },
    git: (...args) => git(dir, ...args),
    write: (file, text) => writeIn(dir, file, text),
    read: (file) => readFileSync(join(dir, file), 'utf8'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** A step context as `runTask` builds it, on `journal`. */
export function stepContext(journal: Journal, task: Task, step: StepName, results: StepResults = {}): StepContext {
  return {
    task,
    step,
    results: structuredClone(results),
    effect: async <T>(name: string, handlers: OnceHandlers<T>) =>
      (await journal.once(STEP_ACTORS[step], effectKey(task.issue.key, task.baseSha, `${step}.${name}`), handlers)).result,
  };
}

export function tirionOk(sessionId: string): TirionResult {
  return { ok: true, needsYou: false, sessionId, attempts: 1, costUsdMicros: 1000, toolErrors: 0, sonarqube: 'connected', finalText: 'done' };
}

export type TirionAction = (dir: string, input: TirionRunInput) => TirionResult | void;

/** A fake Tirion: call n runs `actions[n - 1]` (the last one repeats) in the worktree. */
export function fakeTirion(actions: TirionAction[]): { run: (input: TirionRunInput) => Promise<TirionResult>; inputs: TirionRunInput[] } {
  const inputs: TirionRunInput[] = [];
  return {
    inputs,
    run: async (input) => {
      inputs.push(input);
      const action = actions[Math.min(inputs.length, actions.length) - 1];
      return action?.(input.worktree, input) ?? tirionOk(`session-${inputs.length}`);
    },
  };
}

/** The whole journal file as text, for checks that no path and no token is in it. */
export function journalText(target: Target): string {
  return readFileSync(join(target.journalDir, 'run.jsonl'), 'utf8');
}
