import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { LamplighterConfig } from '../src/config.js';
import { verifyNight } from '../src/verify.js';

// The real scripts/clock-out.sh in a temporary git repository with a tag, a HOME of its own and an env -i like
// environment. The tracked dist/cli.js is a fake that records its calls and follows <state>/scenario.json.
// Four nights run at once, each with git, bash and Node processes; the complete one also runs the real npm twice. That is 13 s
// in an ordinary run of the suite and was 29 s with four busy loops on each core.
const LIMIT_MS = 90_000;
const MODEL_KEY = 'fake-model-key-for-tests';
const SONAR_TOKEN = 'fake-sonar-token-for-tests';
const made: string[] = [];
const supervisors: ChildProcess[] = [];

const FAKE_CLI = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const state = process.env.LAMPLIGHTER_STATE;
const [cmd, tag] = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(path.join(state, 'scenario.json'), 'utf8'));
const config = JSON.parse(fs.readFileSync(process.env.LAMPLIGHTER_CONFIG, 'utf8'));
const counter = path.join(state, 'count-' + cmd);
const n = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;
fs.writeFileSync(counter, String(n));
const list = scenario[cmd] || ['exit:0'];
const action = list[Math.min(n, list.length) - 1];
const seen = { cmd, tag, n, pid: process.pid, action, cwd: process.cwd(), marker: config.night.maxTasks };
seen.key = process.env.FAKE_MODEL_KEY || null;
seen.token = process.env.FAKE_SONAR_TOKEN || null;
fs.appendFileSync(path.join(state, 'calls.jsonl'), JSON.stringify(seen) + '\\n');
if (cmd === 'night') {
  const dir = path.join(state, tag);
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.appendFileSync(path.join(dir, 'run.log'), 'crew start ' + n + '\\n');
  fs.writeFileSync(path.join(dir, 'sub', 'part.txt'), 'part ' + n + '\\n');
}
if (action === 'hang') setInterval(() => undefined, 60000);
else if (action.startsWith('after:')) {
  const [, other, count] = action.split(':');
  const file = path.join(state, 'count-' + other);
  setInterval(() => fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')) >= Number(count) && process.exit(0), 20);
} else process.exit(Number(action.slice('exit:'.length)));
`;

// after:<cmd>:<n> exits 0 once <cmd> was started n times.
type Action = 'hang' | `exit:${number}` | `after:${string}:${number}`;
interface Scenario {
  /** The real npm, or the exit codes of the stub's n-th `npm ci` (the last one repeats); default [0]. */
  npm?: 'real' | number[];
  ready?: Action[];
  night?: Action[];
  drill?: Action[];
}

interface Call { cmd: string; n: number; pid: number; cwd: string; marker: number; key: string | null; token: string | null }

interface Night {
  root: string;
  home: string;
  repo: string;
  state: string;
  dir: string;
  run: string;
  tag: string;
  commit: string;
  env: Record<string, string>;
}

interface Result { code: number | null; out: string; err: string }

afterAll(async () => {
  // A test that ran out of time leaves its supervisor running for hours; SIGTERM ends it with its crew and its drill.
  const left = supervisors.filter((child) => child.exitCode === null && child.signalCode === null);
  await Promise.all(left.map((child) => new Promise((ended) => child.once('close', ended).kill('SIGTERM'))));
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function nightConfig(change: (c: LamplighterConfig) => void = () => undefined): LamplighterConfig {
  const c = JSON.parse(readFileSync('lamplighter.config.json', 'utf8')) as LamplighterConfig;
  c.models.tirion.keyEnv = 'FAKE_MODEL_KEY';
  c.sonar.tokenEnv = 'FAKE_SONAR_TOKEN';
  c.night = { ...c.night, minHours: 1, maxHours: 2, maxTasks: 7 };
  c.paths = { ...c.paths, state: 'state', secretsFile: 'state/secrets.env' };
  c.stopFile = 'state/STOP';
  c.supervisor = {
    restartDelaySeconds: 0,
    readyAttempts: 3,
    readyDelaySeconds: 0.1,
    quickFailureSeconds: 30,
    quickFailures: 5,
    quickFailureDelaySeconds: 0.3,
    graceMinutes: 1,
  };
  change(c);
  return c;
}

function git(cwd: string, home: string, args: string[]): string {
  const env = { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin' };
  const id = ['-c', 'user.name=Night Test', '-c', 'user.email=night@test.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false'];
  const result = spawnSync('git', [...id, ...args], { cwd, env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A node folder of the night's own: `node` links to this Node, `npm` is a stub that logs and exits as `ci` says. */
function nodeBin(root: string, state: string, ci: number[]): string {
  const bin = join(root, 'node-bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  const cases = ci.map((code, i) => `${i === ci.length - 1 ? '*' : i + 1}) exit ${code} ;;`).join(' ');
  const stub = `#!/bin/sh
printf '%s | key=%s token=%s\\n' "$*" "\${FAKE_MODEL_KEY-unset}" "\${FAKE_SONAR_TOKEN-unset}" >>'${state}/npm.log'
[ "$1" = ci ] || exit 0
case "$(grep -c '^ci ' '${state}/npm.log')" in ${cases} esac
`;
  writeFileSync(join(bin, 'npm'), stub, { mode: 0o755 });
  return bin;
}

function makeNight(tag: string, scenario: Scenario = {}, change?: (c: LamplighterConfig) => void): Night {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lamplighter-clock-out-')));
  made.push(root);
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  const state = join(home, '.local', 'state', 'lamplighter');
  for (const dir of [state, join(repo, 'dist'), join(repo, 'scripts'), join(root, 'keys')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, '.npmrc'), 'update-notifier=false\nfund=false\naudit=false\n');
  const pkg = { name: 'night-fake', version: '1.0.0', private: true, scripts: { build: 'true' } };
  writeFileSync(join(repo, 'package.json'), JSON.stringify(pkg));
  const lock = { name: 'night-fake', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'night-fake', version: '1.0.0' } } };
  writeFileSync(join(repo, 'package-lock.json'), JSON.stringify(lock));
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, 'dist', 'cli.js'), FAKE_CLI);
  writeFileSync(join(repo, 'lamplighter.config.json'), JSON.stringify(nightConfig(change), null, 2));
  for (const name of ['clock-out.sh', 'clock-out-lib.sh']) {
    copyFileSync(resolve('scripts', name), join(repo, 'scripts', name));
    chmodSync(join(repo, 'scripts', name), 0o755);
  }
  git(root, home, ['init', '-q', 'repo']);
  git(repo, home, ['add', '-A']);
  git(repo, home, ['commit', '-q', '-m', 'night']);
  git(repo, home, ['tag', tag]);
  writeFileSync(join(state, 'scenario.json'), JSON.stringify(scenario));
  writeFileSync(join(state, 'secrets.env'), `# secrets\nexport FAKE_SONAR_TOKEN="${SONAR_TOKEN}"\n`);
  writeFileSync(join(root, 'keys', 'model.env'), `FAKE_MODEL_KEY='${MODEL_KEY}'\n`);
  symlinkSync(join(root, 'keys', 'model.env'), join(state, 'model.env'));
  const nodeDir = scenario.npm === 'real' ? dirname(process.execPath) : nodeBin(root, state, scenario.npm ?? [0]);
  const env = { HOME: home, PATH: '/usr/bin:/bin', LAMPLIGHTER_NODE_BIN: nodeDir };
  const commit = git(repo, home, ['rev-parse', `${tag}^{commit}`]);
  return { root, home, repo, state, dir: join(state, tag), run: join(state, `run-${tag}`), tag, commit, env };
}

function start(night: Night): { pid: number; signal: (name: NodeJS.Signals) => void; done: Promise<Result> } {
  const child = spawn('bash', [join(night.repo, 'scripts', 'clock-out.sh'), night.tag], { cwd: night.root, env: night.env, stdio: ['ignore', 'pipe', 'pipe'] });
  supervisors.push(child);
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
  const done = new Promise<Result>((resolvePromise) => child.on('close', (code) => resolvePromise({ code, out, err })));
  return { pid: child.pid ?? 0, signal: (name) => child.kill(name), done };
}

const clockOut = (night: Night): Promise<Result> => start(night).done;

function calls(night: Night, cmd?: string): Call[] {
  const file = join(night.state, 'calls.jsonl');
  if (!existsSync(file)) return [];
  const all = readFileSync(file, 'utf8').trim().split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Call);
  return cmd === undefined ? all : all.filter((c) => c.cmd === cmd);
}

async function until(what: string, condition: () => boolean): Promise<void> {
  const end = Date.now() + LIMIT_MS;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A process that runs and is no zombie. */
function running(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return false;
  }
}

/** Processes whose working folder is `dir`. */
function processesIn(dir: string): number[] {
  const found: number[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (readlinkSync(`/proc/${entry}/cwd`) === dir && running(Number(entry))) found.push(Number(entry));
    } catch {
      // Gone, or another user's.
    }
  }
  return found;
}

/** Every file of the folder, by relative path. */
function files(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.set(relative(dir, path), readFileSync(path, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

const BUILT = ['ci --no-audit --no-fund', 'run -s build'];

/** The calls of the npm stub, after checking that it never saw a secret. */
function npmCalls(night: Night): string[] {
  const file = join(night.state, 'npm.log');
  const lines = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter((l) => l !== '') : [];
  for (const line of lines) {
    expect(line).toMatch(/ \| key=unset token=unset$/);
    for (const bad of [MODEL_KEY, SONAR_TOKEN]) expect(line.includes(bad)).toBe(false);
  }
  return lines.map((l) => l.slice(0, l.indexOf(' | ')));
}

const read = (night: Night, name: string): string => readFileSync(join(night.dir, name), 'utf8');
const log = (night: Night): string => read(night, 'supervisor.log');

function expectSealed(night: Night, end: 'FINISHED' | 'FAILED'): void {
  expect(existsSync(join(night.dir, end === 'FINISHED' ? 'FAILED' : 'FINISHED'))).toBe(false);
  const check = spawnSync('sha256sum', ['-c', '--quiet', 'SHA256SUMS'], { cwd: night.dir, encoding: 'utf8' });
  expect(check.status, check.stdout + check.stderr).toBe(0);
  const listed = read(night, 'SHA256SUMS').trim().split('\n').map((line) => line.slice(66));
  expect(listed).toEqual([...files(night.dir).keys()].filter((p) => p !== 'SHA256SUMS').sort());
  expect(log(night).trim().split('\n').at(-1)).toMatch(new RegExp(`supervisor: night ${night.tag} (finished|failed)`));
}

function endFile(night: Night, end: 'FINISHED' | 'FAILED'): Record<string, string> {
  const lines = read(night, end).trim().split('\n');
  return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)]));
}

describe.concurrent('scripts/clock-out.sh', () => {
  it('seals a complete night, gives the secrets to ready and the crew only, calls on-end, and leaves it alone later', async () => {
    const night = makeNight('n-complete', { npm: 'real' });
    writeFileSync(join(night.state, 'on-end'), '#!/bin/sh\necho "$@" >>"$HOME/on-end.log"\n');
    chmodSync(join(night.state, 'on-end'), 0o755);
    const result = await clockOut(night);
    expect(result.code, result.err).toBe(0);
    expectSealed(night, 'FINISHED');
    const finished = endFile(night, 'FINISHED');
    expect(Object.keys(finished)).toEqual(['night', 'commit', 'ended', 'crew starts']);
    expect(finished).toMatchObject({ night: 'n-complete', commit: night.commit, 'crew starts': '1' });
    expect(finished.ended).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const verdict = await verifyNight(night.dir, nightConfig(), undefined);
    expect(verdict.checks.find((c) => c.id === 'checksums')?.status).toBe('pass');
    for (const line of log(night).trim().split('\n')) expect(line).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z supervisor: \S/);
    expect(log(night)).toContain('supervisor: crew started (start 1)\n');
    expect(log(night)).toMatch(/supervisor: crew ended: exit code 0 after \d+ s\n/);
    expect(result.out).toContain('supervisor: crew started (start 1)');
    const seen = calls(night);
    expect(seen.map((c) => c.cmd).sort()).toEqual(['drill', 'night', 'ready']);
    for (const call of seen) expect(call.cwd).toBe(night.run);
    for (const cmd of ['ready', 'night']) expect(calls(night, cmd)[0]).toMatchObject({ key: MODEL_KEY, token: SONAR_TOKEN });
    expect(calls(night, 'drill')[0]).toMatchObject({ key: null, token: null });
    for (const [path, text] of files(night.dir)) {
      for (const bad of [MODEL_KEY, SONAR_TOKEN, night.root, tmpdir(), '/home/']) expect(text.includes(bad), `${path} holds ${bad}`).toBe(false);
    }
    expect(readFileSync(join(night.home, 'on-end.log'), 'utf8')).toBe('finished n-complete\n');
    const before = files(night.dir);
    const again = await clockOut(night);
    expect(again.code).toBe(0);
    expect(again.out).toContain('finished already');
    expect(files(night.dir)).toEqual(before);
    expect(calls(night)).toHaveLength(3);
  }, LIMIT_MS);

  it('starts a crew killed with kill -9 again, keeps a changed config file and script away and refuses a second supervisor', async () => {
    const night = makeNight('n-killed', { night: ['hang', 'exit:0'] });
    const first = start(night);
    await until('the first crew', () => calls(night, 'night').length === 1);
    const second = await clockOut(night);
    expect(second.code).toBe(2);
    expect(second.err).toContain('another supervisor runs night n-killed');
    writeFileSync(join(night.run, 'lamplighter.config.json'), JSON.stringify(nightConfig((c) => (c.night.maxTasks = 99))));
    // The running script's file is overwritten in place (same inode) with other text: bash parsed it all at the start.
    const script = join(night.repo, 'scripts', 'clock-out.sh');
    const inode = statSync(script).ino;
    writeFileSync(script, "echo 'clock-out: the other text runs' >&2; exit 7\n".repeat(1000));
    expect(statSync(script).ino).toBe(inode);
    process.kill(calls(night, 'night')[0]?.pid ?? 0, 'SIGKILL');
    const result = await first.done;
    expect(result.code, result.err).toBe(0);
    expect(result.err).not.toContain('the other text runs');
    expect(calls(night, 'night').map((c) => c.marker)).toEqual([7, 7]);
    // The drill ends on its own time, so its line may stand between the two.
    expect(log(night)).toMatch(/crew ended: killed by SIGKILL after \d+ s\n.*supervisor: starting it again in 0 s\n(?:.*\n)*.*crew started \(start 2\)/);
    expect(endFile(night, 'FINISHED')['crew starts']).toBe('2');
    expectSealed(night, 'FINISHED');
    expect(npmCalls(night)).toEqual(BUILT);
  }, LIMIT_MS);

  it('tries npm ci again, starts the crew and the drill again after exit 1, waits longer after quick failures, and runs once ready passes', async () => {
    // The last crew ends only once the drill was started again, so the restart of the drill is always seen.
    const scenario: Scenario = { npm: [1, 0], ready: ['exit:1', 'exit:0'], night: ['exit:1', 'exit:1', 'after:drill:2'], drill: ['exit:1', 'exit:0'] };
    const night = makeNight('n-restart', scenario, (c) => {
      c.supervisor.quickFailures = 2;
    });
    const result = await clockOut(night);
    expect(result.code, result.err).toBe(0);
    expect(calls(night, 'ready')).toHaveLength(2);
    expect(calls(night, 'night')).toHaveLength(3);
    const text = log(night);
    expect(text).toContain('supervisor: ready failed (attempt 1 of 3); trying again in 0.1 s\n');
    expect(text).toMatch(/crew ended: exit code 1 after \d+ s\n.*supervisor: starting it again in 0 s\n/);
    expect(text).toContain('supervisor: starting it again in 0.3 s\n');
    expect(text).toContain('supervisor: crew started (start 3)\n');
    expect(text).toContain('supervisor: npm ci failed (attempt 1 of 3); trying again in 0.1 s\n');
    expect(npmCalls(night)).toEqual([BUILT[0], ...BUILT]);
    expect(text).toMatch(/drill ended: exit code 1 after \d+ s\n.*supervisor: starting the drill again in 0 s\n/);
    expect(text.split('supervisor: drill started\n')).toHaveLength(3);
    expect(calls(night, 'drill')).toHaveLength(2);
    expectSealed(night, 'FINISHED');
  }, LIMIT_MS);

  it('ends FAILED without a restart when the crew exits 2', async () => {
    const night = makeNight('n-exit2', { night: ['exit:2', 'exit:0'] });
    const result = await clockOut(night);
    expect(result.code).toBe(1);
    expect(calls(night, 'night')).toHaveLength(1);
    expect(endFile(night, 'FAILED')).toMatchObject({ night: 'n-exit2', 'crew starts': '1', reason: 'the crew ended with exit code 2: it is not started again' });
    expectSealed(night, 'FAILED');
    expect(npmCalls(night)).toEqual(BUILT);
    const again = await clockOut(night);
    expect(again.code).toBe(2);
    expect(again.err).toContain('never continued');
  }, LIMIT_MS);

  it('ends FAILED and starts no crew when ready never passes', async () => {
    const night = makeNight('n-unready', { ready: ['exit:1'] });
    const result = await clockOut(night);
    expect(result.code).toBe(1);
    expect(calls(night, 'ready')).toHaveLength(3);
    expect(calls(night).filter((c) => c.cmd !== 'ready')).toEqual([]);
    expect(endFile(night, 'FAILED')).toMatchObject({ 'crew starts': '0', reason: 'ready failed 3 times' });
    expectSealed(night, 'FAILED');
    expect(npmCalls(night)).toEqual(BUILT);
  }, LIMIT_MS);

  it('refuses a new night while a stop file is there', async () => {
    const night = makeNight('n-stopped');
    writeFileSync(join(night.state, 'STOP'), '');
    const result = await clockOut(night);
    expect(result.code).toBe(2);
    expect(result.err).toContain('stop file');
    expect(existsSync(night.dir)).toBe(false);
    expect(calls(night)).toEqual([]);
    expect(npmCalls(night)).toEqual([]);
  }, LIMIT_MS);

  it('ends a crew that hangs at the hard time limit', async () => {
    const night = makeNight('n-late', { night: ['hang'] }, (c) => {
      c.night.minHours = 1 / 3600;
      c.night.maxHours = 1 / 3600;
      c.supervisor.graceMinutes = 0;
    });
    const result = await clockOut(night);
    expect(result.code).toBe(1);
    expect(log(night)).toContain('supervisor: the time limit has passed: ending the crew');
    expect(log(night)).toMatch(/crew ended: killed by SIGTERM after \d+ s/);
    expect(endFile(night, 'FAILED').reason).toContain('night.maxHours plus supervisor.graceMinutes');
    expect(running(calls(night, 'night')[0]?.pid ?? 0)).toBe(false);
    expectSealed(night, 'FAILED');
    expect(npmCalls(night)).toEqual(BUILT);
  }, LIMIT_MS);

  it('ends the crew and the drill on SIGTERM without an end file, and the same command continues', async () => {
    const night = makeNight('n-term', { night: ['hang', 'exit:0'], drill: ['hang', 'exit:0'] });
    const first = start(night);
    await until('the crew and the drill', () => calls(night, 'night').length === 1 && calls(night, 'drill').length === 1);
    first.signal('SIGTERM');
    const stopped = await first.done;
    expect(stopped.code).toBe(143);
    for (const call of calls(night)) await until(`${call.cmd} to end`, () => !running(call.pid));
    expect(processesIn(night.run)).toEqual([]);
    expect(existsSync(join(night.dir, 'FINISHED')) || existsSync(join(night.dir, 'FAILED'))).toBe(false);
    expect(log(night)).toContain('supervisor: stopped by SIGTERM');
    const result = await clockOut(night);
    expect(result.code, result.err).toBe(0);
    expect(endFile(night, 'FINISHED')['crew starts']).toBe('2');
    expect(calls(night, 'drill')).toHaveLength(2);
    expectSealed(night, 'FINISHED');
    expect(npmCalls(night)).toEqual(BUILT);
  }, LIMIT_MS);
});
