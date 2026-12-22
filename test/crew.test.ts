import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckpointStore } from '../src/checkpoint.js';
import type { LamplighterConfig } from '../src/config.js';
import { CREW_FILE, CrewLockError, procStat } from '../src/crew-lock.js';
import { buildCrew, runCrew, type Crew, type CrewContext, type CrewDeps } from '../src/crew.js';
import { DRILLS_FILE } from '../src/drill.js';
import { readJournal } from '../src/journal-file.js';
import { Journal, JOURNAL_FILE, LOG_FILE } from '../src/journal.js';
import { nightDir, NightNameError } from '../src/night-paths.js';
import { SecretError } from '../src/secrets.js';
import { STEPS } from '../src/steps.js';
import { fakeClock, fakeCrew, fakeIssue, nightConfig, tempDirs, type FakeCrew } from './crew-fakes.js';

const temp = tempDirs('lamplighter-crew-');
let root = '';

beforeEach(() => {
  root = temp.make();
  vi.stubEnv('LAMPLIGHTER_STATE', root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  temp.cleanup();
});

const T0 = '2026-03-01T14:00:00.000Z';
const HOUR_MS = 3_600_000;
const SHA = 'c'.repeat(40);
const REPORT: [string, string] = ['MORNING-REPORT.md', 'MORNING-REPORT.html'];

/** Every value the crew reads is set here. */
function crewConfig(): LamplighterConfig {
  const cfg = nightConfig();
  cfg.paths = { state: 'state', secretsFile: 'state/secrets.env', runs: 'runs', workspace: 'ws' };
  cfg.stopFile = 'state/STOP';
  cfg.locale = 'en';
  cfg.timeZone = 'UTC';
  cfg.drills = { enabled: true, count: 2, seed: 5, waitForStepSeconds: 60, minStepSeconds: 5 };
  cfg.rules = { allow: ['typescript:S1481'], deny: [] };
  return cfg;
}

function secrets(): Record<string, string | undefined> {
  return { TEST_MODEL_KEY: 'model-key-value', TEST_SONAR_TOKEN: 'sonar-token-value', OTHER: 'kept' };
}

class Killed extends Error {}

interface Rig {
  crew: FakeCrew;
  builds: () => number;
  /** The next sleep throws `Killed`: the process dies there. */
  plug: { armed: boolean };
  deps: () => CrewDeps;
}

function rig(opts: { crew?: FakeCrew; ensure?: () => Promise<void>; plug?: { armed: boolean } } = {}): Rig {
  const clock = fakeClock(T0);
  const crew = opts.crew ?? fakeCrew();
  const plug = opts.plug ?? { armed: false };
  const issues = [fakeIssue('A')];
  let builds = 0;
  const build = (ctx: CrewContext): Crew => {
    builds += 1;
    return {
      ensure: opts.ensure ?? (async () => undefined),
      openIssues: async () => 7,
      baseSha: async () => SHA,
      scout: async () => issues,
      current: async (key) => issues.find((i) => i.key === key),
      handlers: crew.handlers,
      checkpoints: new CheckpointStore(ctx.dir),
      report: async () => {
        ctx.journal.append('reporter', 'report.narrative', { text: null, problem: 'no model in this test', locale: 'en', maxWords: 120, input: {} });
      },
    };
  };
  const sleep = async (ms: number): Promise<void> => {
    if (plug.armed) {
      plug.armed = false;
      throw new Killed('plug pulled');
    }
    await clock.sleep(ms);
  };
  return { crew, plug, builds: () => builds, deps: () => ({ build, now: clock.now, sleep, env: secrets() }) };
}

function events(dir: string, name?: string) {
  return readJournal(dir).entries.filter((e) => name === undefined || e.event === name);
}

function lastHash(dir: string): string {
  const lines = readFileSync(join(dir, JOURNAL_FILE), 'utf8').trim().split('\n');
  return (JSON.parse(lines.at(-1) ?? '{}') as { hash: string }).hash;
}

/** A fix that fails once and pulls the plug in the retry wait. */
function crashingFix(plug: { armed: boolean }): FakeCrew {
  let fixes = 0;
  return fakeCrew({
    fix: async (ctx, base) => {
      if (fixes++ === 0) {
        plug.armed = true;
        throw new Error('boom');
      }
      return base(ctx);
    },
  });
}

describe('runCrew', () => {
  it('runs a night from start to report, with the header and the planned drills', async () => {
    const r = rig();
    const deps = r.deps();
    const env = deps.env!;
    expect(await runCrew(crewConfig(), 'n1', deps)).toEqual({ reason: 'queue-empty', report: REPORT });
    const dir = join(root, 'n1');
    const started = events(dir, 'night.started')[0]!;
    expect(started.data).toMatchObject({
      startedAt: T0,
      night: 'n1',
      openIssues: 7,
      drillSeed: 5,
      target: { repo: 'crew-owner/target', branch: 'main', baseSha: SHA },
    });
    const drills = started.data.drills as string[];
    expect(drills).toHaveLength(2);
    for (const at of drills) {
      expect(Date.parse(at)).toBeGreaterThan(Date.parse(T0));
      expect(Date.parse(at)).toBeLessThan(Date.parse(T0) + HOUR_MS);
    }
    const log = readFileSync(join(dir, LOG_FILE), 'utf8').trim().split('\n');
    const planned = drills.map((at, i) => log.indexOf(`14:00 crew: drill ${i + 1} of 2 planned for ${at}`));
    const picked = log.findIndex((line) => line.includes('picked up'));
    expect(planned.every((i) => i >= 0 && i < picked)).toBe(true);
    const order = events(dir).map((e) => e.event);
    expect(order.at(-1)).toBe('report.narrative');
    expect(order.indexOf('night.finished')).toBeLessThan(order.indexOf('report.narrative'));
    expect(events(dir, 'task.finished').map((e) => e.data.outcome)).toEqual(['merged']);
    expect(env).toEqual({ OTHER: 'kept' });
    expect(r.builds()).toBe(1);
    const hash = lastHash(dir);
    expect(readFileSync(join(dir, REPORT[0]), 'utf8')).toContain(hash);
    expect(readFileSync(join(dir, REPORT[1]), 'utf8')).toContain(hash);
    expect(readJournal(dir).check.ok).toBe(true);
  });

  it('goes on after a crash in a step, without doing finished work again', async () => {
    const plug = { armed: false };
    const r = rig({ crew: crashingFix(plug), plug });
    const cfg = crewConfig();
    await expect(runCrew(cfg, 'n1', r.deps())).rejects.toBeInstanceOf(Killed);
    const dir = join(root, 'n1');
    expect(existsSync(join(dir, REPORT[0]))).toBe(false);
    expect(events(dir, 'step.failed')).toHaveLength(1);
    expect(await runCrew(cfg, 'n1', r.deps())).toEqual({ reason: 'queue-empty', report: REPORT });
    expect(events(dir, 'night.started')).toHaveLength(1);
    expect(events(dir, 'night.resumed')).toHaveLength(1);
    expect(events(dir, 'task.resumed')[0]?.data).toMatchObject({ step: 3, of: 6 });
    expect(events(dir, 'task.finished').map((e) => e.data.outcome)).toEqual(['merged']);
    expect(r.crew.countOf('brief')).toBe(1);
    expect(r.builds()).toBe(2);
    expect(readFileSync(join(dir, REPORT[0]), 'utf8')).toContain('Restarts that were not a drill: 1.');
  });

  it('goes on after a fake ensure threw', async () => {
    let ensures = 0;
    const r = rig({
      ensure: async () => {
        if (ensures++ === 0) throw new Error('clone failed');
      },
    });
    const cfg = crewConfig();
    await expect(runCrew(cfg, 'n1', r.deps())).rejects.toThrow('clone failed');
    expect((await runCrew(cfg, 'n1', r.deps())).reason).toBe('queue-empty');
    const dir = join(root, 'n1');
    expect(events(dir, 'night.started')).toHaveLength(1);
    expect(events(dir, 'night.resumed')).toHaveLength(0);
  });

  it('journals a pulled drill before night.resumed, and the report calls it a drill', async () => {
    const plug = { armed: false };
    const r = rig({ crew: crashingFix(plug), plug });
    const cfg = crewConfig();
    await expect(runCrew(cfg, 'n1', r.deps())).rejects.toBeInstanceOf(Killed);
    const dir = join(root, 'n1');
    const plannedAt = (events(dir, 'night.started')[0]?.data.drills as string[])[0]!;
    const pulled = { n: 1, phase: 'pulled', pid: 4242, signal: 'SIGKILL', plannedAt, at: '2026-03-01T14:00:01.000Z' };
    appendFileSync(join(dir, DRILLS_FILE), `${JSON.stringify(pulled)}\n`);
    await runCrew(cfg, 'n1', r.deps());
    const order = events(dir).map((e) => e.event);
    expect(order.indexOf('drill.pulled')).toBeGreaterThan(0);
    expect(order.indexOf('drill.pulled')).toBeLessThan(order.indexOf('night.resumed'));
    expect(events(dir, 'drill.pulled')[0]?.data).toEqual({ n: 1, signal: 'SIGKILL', planned: true, plannedAt, pulledAt: pulled.at });
    const md = readFileSync(join(dir, REPORT[0]), 'utf8');
    expect(md).toContain('1 of 1');
    expect(md).toContain('step 3 of 6 (fix)');
    expect(md).not.toContain('Restarts that were not a drill');
  });

  it('does not run a complete night again; it writes a missing report and changes no journal byte', async () => {
    const r = rig();
    const cfg = crewConfig();
    await runCrew(cfg, 'n1', r.deps());
    const dir = join(root, 'n1');
    rmSync(join(dir, REPORT[0]));
    const journal = readFileSync(join(dir, JOURNAL_FILE));
    const log = readFileSync(join(dir, LOG_FILE));
    expect(await runCrew(cfg, 'n1', r.deps())).toEqual({ reason: 'queue-empty', report: REPORT });
    expect(r.builds()).toBe(1);
    expect(readFileSync(join(dir, JOURNAL_FILE)).equals(journal)).toBe(true);
    expect(readFileSync(join(dir, LOG_FILE)).equals(log)).toBe(true);
    expect(readFileSync(join(dir, REPORT[0]), 'utf8')).toContain(lastHash(dir));
  });

  it('refuses to run while another crew is alive and leaves the journal alone', async () => {
    const dir = join(root, 'n1');
    Journal.open(dir).append('night', 'night.started', { startedAt: T0 });
    const parent = procStat(process.ppid);
    expect(parent).toBeDefined();
    writeFileSync(join(dir, CREW_FILE), JSON.stringify({ pid: process.ppid, startTicks: parent!.startTicks, startedAt: T0 }));
    const before = readFileSync(join(dir, JOURNAL_FILE));
    const r = rig();
    const deps = r.deps();
    await expect(runCrew(crewConfig(), 'n1', deps)).rejects.toBeInstanceOf(CrewLockError);
    expect(readFileSync(join(dir, JOURNAL_FILE)).equals(before)).toBe(true);
    expect(existsSync(join(dir, LOG_FILE))).toBe(false);
    expect(r.builds()).toBe(0);
    expect(deps.env).toEqual(secrets());
  });

  it('deletes both secrets from env also when one of them is missing', async () => {
    const r = rig();
    const env: Record<string, string | undefined> = { TEST_MODEL_KEY: 'model-key-value', OTHER: 'kept' };
    const error: unknown = await runCrew(crewConfig(), 'n1', { ...r.deps(), env }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SecretError);
    expect((error as SecretError).message).toContain('TEST_SONAR_TOKEN');
    expect((error as SecretError).message).not.toContain('model-key-value');
    expect(env).toEqual({ OTHER: 'kept' });
    expect(r.builds()).toBe(0);
  });

  it('ends the night with stopped when the stop file below LAMPLIGHTER_STATE exists', async () => {
    writeFileSync(join(root, 'STOP'), '');
    const r = rig();
    expect((await runCrew(crewConfig(), 'n1', r.deps())).reason).toBe('stopped');
    const dir = join(root, 'n1');
    expect(events(dir, 'task.started')).toHaveLength(0);
    expect(events(dir, 'night.finished')[0]?.data.reason).toBe('stopped');
  });

  it('refuses reserved and bad night names before it writes anything', async () => {
    const r = rig();
    await expect(runCrew(crewConfig(), 'tirion', r.deps())).rejects.toBeInstanceOf(NightNameError);
    await expect(runCrew(crewConfig(), 'Bad', r.deps())).rejects.toBeInstanceOf(NightNameError);
    expect(existsSync(join(root, 'tirion'))).toBe(false);
    expect(r.builds()).toBe(0);
  });
});

describe('nightDir', () => {
  it('accepts 1 to 64 of a-z, 0-9 and -, starting with a letter or digit', () => {
    const cfg = crewConfig();
    expect(nightDir(cfg, 'n1')).toBe(join(root, 'n1'));
    expect(nightDir(cfg, '0-a')).toBe(join(root, '0-a'));
    expect(nightDir(cfg, 'x'.repeat(64))).toBe(join(root, 'x'.repeat(64)));
    for (const name of ['', 'Night', '-a', 'a_b', 'a.b', '..', '../a', 'a/b', 'x'.repeat(65)]) {
      expect(() => nightDir(cfg, name)).toThrow(NightNameError);
    }
  });

  it('reserves the workspace folder and tirion', () => {
    const cfg = crewConfig();
    expect(() => nightDir(cfg, 'ws')).toThrow(/reserved/);
    expect(() => nightDir(cfg, 'tirion')).toThrow(/reserved/);
    cfg.paths.workspace = './work/clone';
    expect(() => nightDir(cfg, 'work')).toThrow(/reserved/);
    expect(nightDir(cfg, 'clone')).toBe(join(root, 'clone'));
  });
});

describe('buildCrew', () => {
  it('returns every part without a network call', () => {
    const fetch = vi.fn(async () => {
      throw new Error('no network in this test');
    });
    vi.stubGlobal('fetch', fetch);
    const clock = fakeClock(T0);
    const dir = join(root, 'n1');
    const journal = Journal.open(dir, { now: clock.now });
    const crew = buildCrew({
      config: crewConfig(),
      dir,
      journal,
      secrets: { modelKey: 'model-key-value', sonarToken: 'sonar-token-value' },
      now: clock.now,
      sleep: clock.sleep,
    });
    for (const part of [crew.ensure, crew.openIssues, crew.baseSha, crew.scout, crew.current, crew.report]) {
      expect(typeof part).toBe('function');
    }
    expect(Object.keys(crew.handlers).sort()).toEqual([...STEPS].sort());
    for (const step of STEPS) expect(typeof crew.handlers[step]).toBe('function');
    expect(crew.checkpoints).toBeInstanceOf(CheckpointStore);
    expect(crew.checkpoints.dir.startsWith(dir)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(journal.entries()).toEqual([]);
    expect(existsSync(join(dir, JOURNAL_FILE))).toBe(false);
  });
});
