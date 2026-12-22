import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

/**
 * The time limit of a test file whose tests work on a real clone. One such test starts up to 35 git and Node processes,
 * one after the other. Each takes a few milliseconds of processor time, but on a machine with four times more work than
 * cores it waits 150 ms on average for its turn, so the sum says how busy the machine is and not whether the code hangs. A
 * process that does hang is stopped by the time limits every `Workspace` here has: 10 s for git, 10 or 30 s for a command.
 */
export const REAL_CLONE_LIMIT_MS = 60_000;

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

/**
 * A fake coverage tool: imports the pin in its own process (a failing assertion exits 1), then marks as executed
 * the lines its `covers: a-b` comment names.
 */
const COVER = `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const pin = process.argv[2];
await import(pathToFileURL(resolve(pin)).href);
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

/** The target's whole suite: a plain script, so a run is one Node process. */
const SUITE = `import assert from 'node:assert/strict';
import { total, half } from '../lib/a.js';
assert.equal(total([1, 2, 3]), 6);
assert.equal(half(4), 2);
`;

const LCOV = 'cov/lcov.info';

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
    test: 'node test/a.test.mjs',
    coverage: 'node test/a.test.mjs',
    sources: ['lib/'],
    lcov: LCOV,
    pinFile: 'test/pin-{slug}.test.mjs',
    pinTest: 'node {pinFile}',
    pinCoverage: 'node tools/cover.mjs {pinFile}',
  };
  cfg.limits = { ...cfg.limits, maxChangedLines: 10, maxChangedFiles: 2, testRuns: 2, pinAttempts: 2, fixAttempts: 2, maxPinLines: 40, feedbackLines: 5, suiteReruns: 1 };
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

/** The folders of one target below `root`. */
function layout(root: string): { home: string; origin: string; dir: string } {
  return { home: join(root, 'home'), origin: join(root, 'origin.git'), dir: join(root, 'state', 'ws') };
}

function gitIn(home: string): (cwd: string, ...args: string[]) => string {
  return (cwd, ...args) =>
    execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd, env: gitEnv(home), encoding: 'utf8' }).trim();
}

function workspaceIn(root: string, cfg: LamplighterConfig): Workspace {
  const { home, origin, dir } = layout(root);
  return new Workspace({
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
}

/** A seeded bare origin and its first clone, built once per test file; `makeTarget` copies it. */
export interface Seed {
  root: string;
  dir: string;
  baseSha: string;
  /** The seed's own clone: a commit made here before the first `makeTarget` is in every copy. */
  workspace: Workspace;
  cleanup(): void;
}

/** A bare origin with a small target project, cloned and installed into a real `Workspace`. */
export async function seedTarget(cfg: LamplighterConfig): Promise<Seed> {
  const root = mkdtempSync(join(tmpdir(), 'lamplighter-seed-'));
  const { home, origin, dir } = layout(root);
  const seed = join(root, 'seed');
  // Without git's sample hooks each copy in `makeTarget` has some thirty files less.
  mkdirSync(join(home, 'template'), { recursive: true });
  writeFileSync(join(home, '.gitconfig'), `[init]\n\ttemplateDir = ${join(home, 'template')}\n`);
  const git = gitIn(home);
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
  rmSync(seed, { recursive: true, force: true });
  const workspace = workspaceIn(root, cfg);
  await workspace.ensure();
  const baseSha = git(dir, 'rev-parse', 'HEAD');
  return { root, dir, baseSha, workspace, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/**
 * A private copy of `seed`: its own origin and clone, a real `Workspace` on the clone and a new `Journal`. The
 * clone's `origin` URL is pointed at the copied origin by rewriting `.git/config`, without a git process.
 */
export async function makeTarget(cfg: LamplighterConfig, seed: Seed): Promise<Target> {
  const root = mkdtempSync(join(tmpdir(), 'lamplighter-agents-'));
  cpSync(seed.root, root, { recursive: true });
  const { home, origin, dir } = layout(root);
  const gitConfig = join(dir, '.git', 'config');
  writeFileSync(gitConfig, readFileSync(gitConfig, 'utf8').replaceAll(layout(seed.root).origin, origin));
  const workspace = workspaceIn(root, cfg);
  await workspace.ensure();
  const git = gitIn(home);
  const journalDir = join(root, 'run');
  return {
    root,
    dir,
    baseSha: seed.baseSha,
    workspace,
    journalDir,
    journal: Journal.open(journalDir),
    task: { issue: issue(), baseSha: seed.baseSha },
    git: (...args) => git(dir, ...args),
    write: (file, text) => writeIn(dir, file, text),
    read: (file) => readFileSync(join(dir, file), 'utf8'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * Replaces the workspace's commands, for cases that are not about them: every command succeeds without a process
 * and writes coverage of every line of `lib/a.js`. Returns the commands it was given.
 */
export function passingRun(target: Target): string[] {
  const commands: string[] = [];
  target.workspace.run = async (command) => {
    commands.push(command);
    const count = target.read('lib/a.js').split('\n').length - 1;
    const out = ['SF:lib/a.js'];
    for (let line = 1; line <= count; line++) out.push(`DA:${line},1`);
    out.push('end_of_record', '');
    target.write(LCOV, out.join('\n'));
    return { ok: true, output: '', timedOut: false };
  };
  return commands;
}

/**
 * Wraps the workspace's current `run`: the first call of `command` runs out of time without a process; every
 * other call goes on to the wrapped `run`. Returns the commit checked out at each call of `command`.
 */
export function timeOutOnce(target: Target, command: string): string[] {
  const heads: string[] = [];
  const wrapped = target.workspace.run.bind(target.workspace);
  target.workspace.run = async (line, secrets) => {
    if (line !== command) return wrapped(line, secrets);
    heads.push(target.git('rev-parse', 'HEAD'));
    return heads.length === 1 ? { ok: false, output: '', timedOut: true } : wrapped(line, secrets);
  };
  return heads;
}

/**
 * Like `passingRun`, but the first `times` calls of `command` are red with `output`. Returns the commands it was given.
 */
export function redSuite(target: Target, command: string, times: number, output = 'not ok 1 - adds up\n'): string[] {
  const commands = passingRun(target);
  const green = target.workspace.run.bind(target.workspace);
  let red = 0;
  target.workspace.run = async (line, secrets) => {
    if (line !== command || red >= times) return green(line, secrets);
    red += 1;
    commands.push(line);
    return { ok: false, output, timedOut: false };
  };
  return commands;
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
