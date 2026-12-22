import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LamplighterConfig } from '../src/config.js';
import { runPlugCrew } from '../src/plug-crew.js';
import { WORLD_FILE } from '../src/plug-world.js';
import { parsePlugArgs, PLUG_FIRST_LINE, plugCommand, PlugUsageError, type ChildExit, type PlugChild, type PlugDeps } from '../src/plug.js';
import { testConfig } from './helpers.js';

const STEP_MS = 200;
// Real processes: the kill lands half a step after the step started. The other half is the time a busy machine may lose
// before the step's side effect lands first.
const E2E_STEP_MS = 1000;
// Several rehearsal nights of six steps each, on a busy machine.
const FAKE_LIMIT_MS = 30_000;
const E2E_LIMIT_MS = 90_000;

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-plug-test-'));
});

afterAll(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function config(step: number): LamplighterConfig {
  const cfg = testConfig();
  cfg.plug = { stepMs: STEP_MS, step };
  return cfg;
}

interface FakeOptions {
  /** The step in which each crew in turn is killed. It stays in that step until then; a crew beyond the list is not killed. */
  killedIn?: number[];
  /** The child ends at once with code 0, before any step. */
  endAtOnce?: boolean;
  /** Runs once the last crew finished, before its exit is reported. */
  afterFinish?: (dir: string) => void;
}

/**
 * Crew processes in this process: the real rehearsal night, with a SIGKILL that stops every wait for good, so the
 * killed crew never writes another line. The step that is to be killed has no end of its own: with a real wait there,
 * a busy machine could land its side effect before the kill, and the night resumed one step later.
 */
function fakeDeps(opts: FakeOptions = {}): PlugDeps & { pids: number[] } {
  const pids: number[] = [];
  const killedIn = opts.killedIn ?? [];
  const spawnFake = (dir: string): PlugChild => {
    const nth = pids.length;
    const pid = 5000 + nth;
    pids.push(pid);
    // A crew resumes in the step its predecessor was killed in, and waits once in each step.
    let step = (killedIn[nth - 1] ?? 1) - 1;
    let killed = false;
    let report: (exit: ChildExit) => void = () => undefined;
    const exit = new Promise<ChildExit>((done) => {
      report = done;
    });
    const never = new Promise<void>(() => undefined);
    const wait = async (ms: number): Promise<void> => {
      step += 1;
      if (step === killedIn[nth]) await never;
      await delay(ms);
    };
    if (opts.endAtOnce === true) {
      report({ code: 0, signal: null, timedOut: false, stderr: '' });
    } else {
      runPlugCrew(dir, { wait, pid }).then(
        () => {
          if (killed) return;
          opts.afterFinish?.(dir);
          report({ code: 0, signal: null, timedOut: false, stderr: '' });
        },
        (err: unknown) => report({ code: 1, signal: null, timedOut: false, stderr: String(err) }),
      );
    }
    return {
      pid,
      exit,
      kill: () => {
        killed = true;
        report({ code: null, signal: 'SIGKILL', timedOut: false, stderr: '' });
      },
    };
  };
  return { pids, spawn: spawnFake, sleep: (ms) => delay(ms).then(() => undefined), now: () => new Date() };
}

async function plug(args: string[], deps: PlugDeps, step = 4): Promise<{ code: number; out: string[] }> {
  const out: string[] = [];
  const code = await plugCommand(args, { config: config(step), out: (line) => out.push(line), deps });
  return { code, out };
}

describe('plug arguments', () => {
  it('takes the step from the config and --step, --times and --keep from the arguments', () => {
    expect(parsePlugArgs([], 3)).toEqual({ step: 3, times: 1, keep: false });
    expect(parsePlugArgs(['--step', '6', '--times', '2', '--keep'], 3)).toEqual({ step: 6, times: 2, keep: true });
  });

  it.each([
    [['--step', '0']],
    [['--step', '7']],
    [['--step', 'four']],
    [['--step']],
    [['--times', '7']],
    [['--times', '0']],
    [['--times', '1.5']],
    [['--now']],
  ])('refuses %j', (args) => {
    expect(() => parsePlugArgs(args, 4)).toThrow(PlugUsageError);
  });
});

describe('plug with crews in this process', () => {
  it('pulls the plug in the chosen step, resumes there and removes its folder', async () => {
    const tmp = mkdtempSync(join(root, 'tmp-'));
    vi.stubEnv('TMPDIR', tmp);
    const deps = fakeDeps({ killedIn: [4] });
    const { code, out } = await plug([], deps);
    expect(out[0]).toBe(PLUG_FIRST_LINE);
    expect(out.filter((l) => l.endsWith(`plug pulled in step 4 of 6 (verify): SIGKILL pid ${deps.pids[0]}`))).toHaveLength(1);
    expect(out.filter((l) => l.endsWith('resumed from step 4 of 6 · 0 repeated'))).toHaveLength(1);
    expect(out.some((l) => /^chain holds: \d+ lines, root hash [0-9a-f]{64}$/.test(l))).toBe(true);
    expect(out.at(-1)).toBe('plug test passed');
    expect(code).toBe(0);
    expect(deps.pids).toHaveLength(2);
    expect(readdirSync(tmp)).toEqual([]);
  }, FAKE_LIMIT_MS);

  it('moves on one step with each pull and stops pulling after the last step', async () => {
    const twice = await plug(['--times', '2'], fakeDeps({ killedIn: [4, 5] }));
    expect(twice.code).toBe(0);
    expect(twice.out.filter((l) => l.includes('plug pulled in step'))).toEqual([
      expect.stringMatching(/plug pulled in step 4 of 6 \(verify\): SIGKILL pid \d+$/),
      expect.stringMatching(/plug pulled in step 5 of 6 \(merge\): SIGKILL pid \d+$/),
    ]);
    expect(twice.out.filter((l) => l.includes('resumed from'))).toHaveLength(2);

    const deps = fakeDeps({ killedIn: [5, 6] });
    const past = await plug(['--step', '5', '--times', '6'], deps);
    expect(past.code).toBe(0);
    expect(past.out.filter((l) => l.includes('plug pulled in step'))).toHaveLength(2);
    expect(deps.pids).toHaveLength(3);
  }, FAKE_LIMIT_MS);

  it('keeps the folder below the state root with --keep', async () => {
    const state = mkdtempSync(join(root, 'state-'));
    vi.stubEnv('LAMPLIGHTER_STATE', state);
    const { code, out } = await plug(['--keep', '--step', '2'], fakeDeps({ killedIn: [2] }));
    expect(code).toBe(0);
    const kept = out.find((l) => l.startsWith('kept: '));
    expect(kept).toMatch(/plug-\d{8}-\d{6}-\d{3}$/);
    const [folder] = readdirSync(state);
    expect(folder).toMatch(/^plug-/);
    expect(readFileSync(join(state, folder!, WORLD_FILE), 'utf8').trim().split('\n')).toHaveLength(6);
  }, FAKE_LIMIT_MS);

  it('fails when the crew ends before the plug is pulled', async () => {
    const { code, out } = await plug([], fakeDeps({ endAtOnce: true }));
    expect(code).not.toBe(0);
    expect(out.at(-1)).toMatch(/^plug test failed: .*before the plug was pulled in step 4 of 6/);
  });

  it('fails when a side effect landed twice in the world file', async () => {
    const deps = fakeDeps({
      killedIn: [4],
      afterFinish: (dir) => {
        const first = readFileSync(join(dir, WORLD_FILE), 'utf8').split('\n')[0];
        appendFileSync(join(dir, WORLD_FILE), `${first}\n`);
      },
    });
    const { code, out } = await plug([], deps);
    expect(code).not.toBe(0);
    expect(out.filter((l) => l.endsWith('resumed from step 4 of 6 · 1 repeated'))).toHaveLength(1);
    expect(out.at(-1)).toMatch(/^plug test failed: .*1 repeated/);
  }, FAKE_LIMIT_MS);
});

interface Run {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function runCli(cliFile: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, [cliFile, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    proc.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    proc.on('error', fail);
    proc.on('close', (code, signal) => done({ code, signal, stdout, stderr }));
  });
}

describe('plug end to end', () => {
  it(
    'kills a real crew process from outside and a second one finishes the night',
    async () => {
      const dir = mkdtempSync(join(root, 'e2e-'));
      const cliFile = join(dir, 'bin', 'cli.mjs');
      await build({
        entryPoints: [resolve('src/cli.ts')],
        bundle: true,
        platform: 'node',
        format: 'esm',
        outfile: cliFile,
        // Omega's and ajv's CommonJS code calls `require`, which an ES module does not have.
        banner: { js: "import { createRequire as plugRequire } from 'node:module'; const require = plugRequire(import.meta.url);" },
        logLevel: 'error',
      });
      // The bundle finds the schema one folder above itself, as dist/cli.js does.
      copyFileSync(resolve('lamplighter.config.schema.json'), join(dir, 'lamplighter.config.schema.json'));
      const cfg = config(4);
      cfg.plug = { stepMs: E2E_STEP_MS, step: 4 };
      cfg.paths = { ...cfg.paths, state: 'state' };
      writeFileSync(join(dir, 'lamplighter.config.json'), JSON.stringify(cfg));
      const tmp = join(dir, 'tmp');
      mkdirSync(tmp);
      const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: tmp };
      const run = await runCli(cliFile, ['plug', '--keep'], dir, env);
      const out = run.stdout.trim().split('\n');
      expect(run.code, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0);
      expect(out[0]).toBe(PLUG_FIRST_LINE);
      const pulled = out.map((l) => /plug pulled in step 4 of 6 \(verify\): SIGKILL pid (\d+)$/.exec(l)?.[1]).filter(Boolean);
      expect(pulled).toHaveLength(1);
      expect(out.filter((l) => l.endsWith('resumed from step 4 of 6 · 0 repeated'))).toHaveLength(1);
      expect(out.some((l) => /^chain holds: \d+ lines, root hash [0-9a-f]{64}$/.test(l))).toBe(true);
      expect(out.at(-1)).toBe('plug test passed');
      expect(readdirSync(tmp)).toEqual([]);
      const [kept] = readdirSync(join(dir, 'state'));
      const world = readFileSync(join(dir, 'state', kept!, WORLD_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number });
      expect(world).toHaveLength(6);
      // Steps 1 to 3 landed in the killed process, 4 to 6 in the one after it.
      expect(world.slice(0, 3).map((w) => String(w.pid))).toEqual([pulled[0], pulled[0], pulled[0]]);
      expect(new Set(world.map((w) => w.pid)).size).toBe(2);
      expect(existsSync(join(dir, 'state', kept!, 'run.jsonl'))).toBe(true);
    },
    E2E_LIMIT_MS,
  );
});
