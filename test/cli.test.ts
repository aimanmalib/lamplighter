import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, utimesSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXIT_OK, EXIT_RESTART, EXIT_USAGE, resolveNight, UsageError, type CliDeps, type CliIo } from '../src/cli-shared.js';
import { exitCodeOf, lineWriter, main, USAGE, type LineStream } from '../src/cli.js';
import { ConfigError, type LamplighterConfig } from '../src/config.js';
import { CrewLockError } from '../src/crew-lock.js';
import { runCrew as realRunCrew, type CrewResult } from '../src/crew.js';
import type { DrillDeps, DrillSummary } from '../src/drill.js';
import { findAbsolutePath, Journal, JournalError } from '../src/journal.js';
import { NightNameError } from '../src/night-paths.js';
import { SecretError } from '../src/secrets.js';
import { fakeClock, nightConfig, tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-cli-');
let root = '';

beforeEach(() => {
  root = temp.make();
  vi.stubEnv('LAMPLIGHTER_STATE', root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  temp.cleanup();
});

const T0 = '2026-03-01T14:00:00.000Z';
const REPORT: [string, string] = ['MORNING-REPORT.md', 'MORNING-REPORT.html'];

function cliConfig(): LamplighterConfig {
  const cfg = nightConfig();
  cfg.paths = { state: 'state', secretsFile: 'state/secrets.env', runs: 'runs', workspace: 'ws' };
  cfg.stopFile = 'state/STOP';
  cfg.locale = 'en';
  cfg.timeZone = 'UTC';
  cfg.drills = { enabled: true, count: 2, seed: 5, waitForStepSeconds: 60, minStepSeconds: 5 };
  cfg.rules = { allow: ['typescript:S1481'], deny: [] };
  return cfg;
}

interface Out {
  io: CliIo;
  out: string[];
  err: string[];
  all: () => string[];
}

function capture(): Out {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l) => out.push(l), err: (l) => err.push(l) }, out, err, all: () => [...out, ...err] };
}

/** Test deps: the config above, no crew, no drill, no real clock. */
function deps(over: Partial<CliDeps> = {}): Partial<CliDeps> {
  const clock = fakeClock(T0);
  return {
    loadConfig: () => cliConfig(),
    runCrew: async () => {
      throw new Error('runCrew was not expected');
    },
    runDrills: async () => {
      throw new Error('runDrills was not expected');
    },
    now: clock.now,
    sleep: clock.sleep,
    kill: () => undefined,
    alive: () => false,
    ...over,
  };
}

/** A finished night with a valid journal in `<parent>/<name>`. */
function finishedNight(parent: string, name: string): string {
  const dir = join(parent, name);
  const clock = fakeClock(T0);
  const journal = Journal.open(dir, { now: clock.now });
  journal.append('night', 'night.started', { startedAt: T0, deadline: '2026-03-02T00:00:00.000Z', drills: [] });
  journal.logLine('night', 'night started');
  clock.advance(3_600_000);
  journal.append('night', 'night.finished', { reason: 'queue-empty', tasks: { merged: 0, skipped: 0, needsYou: 0 } });
  return dir;
}

function noAbsolutePath(lines: readonly string[]): void {
  for (const line of lines) expect(findAbsolutePath(line), line).toBeUndefined();
}

function noStackTrace(lines: readonly string[]): void {
  for (const line of lines) {
    expect(line).not.toMatch(/^\s+at /);
    expect(line).not.toContain('.test.ts');
  }
}

describe('main', () => {
  it('prints the usage for no command, help, --help and -h', async () => {
    for (const argv of [[], ['help'], ['--help'], ['-h']]) {
      const o = capture();
      expect(await main(argv, o.io, deps())).toBe(EXIT_OK);
      expect(o.out).toEqual(USAGE);
      expect(o.err).toEqual([]);
    }
  });

  it('prints the usage for an unknown command and exits 2', async () => {
    const o = capture();
    expect(await main(['fly', 'away'], o.io, deps())).toBe(EXIT_USAGE);
    expect(o.err).toEqual(['unknown command: fly', ...USAGE]);
    expect(o.out).toEqual([]);
  });

  it('never prints an absolute path, not even one the user typed', async () => {
    const o = capture();
    expect(await main(['/home/someone/x'], o.io, deps())).toBe(EXIT_USAGE);
    expect(o.err[0]).toBe('(line withheld: contains an absolute path)');
    noAbsolutePath(o.all());
  });

  it.each([
    [['night'], 'night needs exactly one night name'],
    [['night', 'a', 'b'], 'night needs exactly one night name'],
    [['drill'], 'drill needs exactly one night name'],
    [['drill', 'a', 'b'], 'drill needs exactly one night name'],
    [['status', 'a', 'b'], 'status takes at most one night'],
    [['report', 'a', 'b'], 'report takes at most one night'],
    [['report', '--what'], 'unknown option --what'],
    [['report', '--locale'], '--locale must be one of en, ms'],
    [['report', '--locale', 'de'], '--locale must be one of en, ms'],
    [['report', '--locale=de'], '--locale must be one of en, ms'],
  ])('refuses the arguments %j with exit 2', async (argv, message) => {
    const runCrew = vi.fn(async (): Promise<CrewResult> => ({ reason: 'stopped', report: REPORT }));
    const o = capture();
    expect(await main(argv, o.io, deps({ runCrew }))).toBe(EXIT_USAGE);
    expect(o.err).toEqual([`error: ${message}`, 'run "help" for the usage']);
    expect(runCrew).not.toHaveBeenCalled();
  });

  it('runs night <name> and prints where the report is', async () => {
    const runCrew = vi.fn(async (): Promise<CrewResult> => ({ reason: 'queue-empty', report: REPORT }));
    const o = capture();
    expect(await main(['night', 'n1'], o.io, deps({ runCrew }))).toBe(EXIT_OK);
    expect(runCrew).toHaveBeenCalledWith(expect.objectContaining({ locale: 'en' }), 'n1');
    expect(o.out).toEqual(['night n1 complete: queue-empty', 'report: n1/MORNING-REPORT.md, n1/MORNING-REPORT.html']);
    expect(o.err).toEqual([]);
  });

  it('runs drill <name> on the night folder below the state root', async () => {
    let seen: DrillDeps | undefined;
    const runDrills = async (d: DrillDeps): Promise<DrillSummary> => {
      seen = d;
      d.log('drill 1: plug pulled (SIGKILL pid 7)');
      return { pulled: [1], failed: [2], finished: true };
    };
    const o = capture();
    expect(await main(['drill', 'n1'], o.io, deps({ runDrills }))).toBe(EXIT_OK);
    expect(seen?.dir).toBe(join(root, 'n1'));
    expect(seen?.config.drills.seed).toBe(5);
    expect(o.out).toEqual(['drill 1: plug pulled (SIGKILL pid 7)', 'drills done: pulled 1, failed 1, night finished']);
  });

  it('refuses a drill on a reserved night name with exit 2', async () => {
    const runDrills = vi.fn(async (): Promise<DrillSummary> => ({ pulled: [], failed: [], finished: false }));
    const o = capture();
    expect(await main(['drill', 'tirion'], o.io, deps({ runDrills }))).toBe(EXIT_USAGE);
    expect(o.err[0]).toBe('error: the night name tirion is reserved');
    expect(runDrills).not.toHaveBeenCalled();
  });

  it('shows the status of a named, a given and the latest night', async () => {
    finishedNight(root, 'n1');
    const elsewhere = finishedNight(temp.make(), 'other');
    for (const [argv, name] of [
      [['status', 'n1'], 'n1'],
      [['status', elsewhere], 'other'],
      [['status'], 'n1'],
    ] as const) {
      const o = capture();
      expect(await main(argv, o.io, deps())).toBe(EXIT_OK);
      expect(o.out[0]).toBe(`night: ${name}`);
      expect(o.out).toContain('state: finished: queue-empty');
      noAbsolutePath(o.all());
    }
  });

  it('exits 2 when there is no night to show', async () => {
    const o = capture();
    expect(await main(['status'], o.io, deps())).toBe(EXIT_USAGE);
    expect(o.err[0]).toBe('error: no night with a run.jsonl in the state folder');
  });

  it.each([
    [['report', 'n1', '--locale', 'ms'], ['MORNING-REPORT.ms.md', 'MORNING-REPORT.ms.html']],
    [['report', '--locale=ms', 'n1'], ['MORNING-REPORT.ms.md', 'MORNING-REPORT.ms.html']],
    [['report', 'n1'], REPORT],
    [['report', '--locale', 'en'], REPORT],
  ])('renders the report again: %j', async (argv, names) => {
    const dir = finishedNight(root, 'n1');
    const o = capture();
    expect(await main(argv, o.io, deps())).toBe(EXIT_OK);
    expect(o.out).toEqual([`report written: n1/${names[0]}, n1/${names[1]}`]);
    for (const name of names) expect(existsSync(join(dir, name))).toBe(true);
  });

  it.each([
    ['UsageError', new UsageError('wrong'), EXIT_USAGE],
    ['ConfigError', new ConfigError('Configuration is not ready:', ['/a: must not be empty']), EXIT_USAGE],
    ['NightNameError', new NightNameError('bad name'), EXIT_USAGE],
    ['CrewLockError', new CrewLockError('another crew process (pid 7) is running this night'), EXIT_USAGE],
    ['SecretError', new SecretError('SOME_KEY', 'secret SOME_KEY is not set'), EXIT_USAGE],
    ['Error', new Error('network down'), EXIT_RESTART],
    ['JournalError', new JournalError('broken chain at seq 3'), EXIT_RESTART],
    ['a thrown string', 'oops', EXIT_RESTART],
  ])('exits with the code of a %s from night', async (_name, error, code) => {
    expect(exitCodeOf(error)).toBe(code);
    const o = capture();
    const runCrew = async (): Promise<CrewResult> => {
      throw error;
    };
    expect(await main(['night', 'n1'], o.io, deps({ runCrew }))).toBe(code);
    expect(o.out).toEqual([]);
    expect(o.err.length).toBeGreaterThan(0);
    for (const line of o.err) expect(line.startsWith('error: ') || line === 'run "help" for the usage').toBe(true);
    noStackTrace(o.all());
  });

  it('prints a multi-line configuration error line by line', async () => {
    const o = capture();
    const loadConfig = (): LamplighterConfig => {
      throw new ConfigError('Invalid configuration in lamplighter.config.json:', ['/night/minHours: must be >= 0', '/locale: must be one of "en", "ms"']);
    };
    expect(await main(['status'], o.io, deps({ loadConfig }))).toBe(EXIT_USAGE);
    expect(o.err).toEqual([
      'error: Invalid configuration in lamplighter.config.json:',
      'error: /night/minHours: must be >= 0',
      'error: /locale: must be one of "en", "ms"',
    ]);
    const withPath = capture();
    const fromHome = (): LamplighterConfig => {
      throw new ConfigError('Invalid configuration in /home/someone/cfg.json:', ['/: cannot read file (ENOENT)', '/paths/state: is /srv/x']);
    };
    expect(await main(['status'], withPath.io, deps({ loadConfig: fromHome }))).toBe(EXIT_USAGE);
    expect(withPath.err).toEqual([
      'error: (message withheld: contains an absolute path)',
      'error: /: cannot read file (ENOENT)',
      'error: /paths/state: (message withheld: contains an absolute path)',
    ]);
  });

  it('withholds an error message with an absolute path', async () => {
    const o = capture();
    const runCrew = async (): Promise<CrewResult> => {
      throw new Error('cannot read /home/someone/state/n1/run.jsonl');
    };
    expect(await main(['night', 'n1'], o.io, deps({ runCrew }))).toBe(EXIT_RESTART);
    expect(o.err).toEqual(['error: (message withheld: contains an absolute path)']);
    noAbsolutePath(o.all());
    noStackTrace(o.all());
  });

  it('names only the variable of a missing secret, never a value, and exits 2', async () => {
    vi.stubEnv('TEST_MODEL_KEY', 'model-key-value');
    vi.stubEnv('TEST_SONAR_TOKEN', '');
    const o = capture();
    // The real crew, loaded with this file: the cli itself loads it only when `night` runs.
    expect(await main(['night', 'n1'], o.io, deps({ runCrew: realRunCrew }))).toBe(EXIT_USAGE);
    expect(o.err).toEqual(['error: secret TEST_SONAR_TOKEN is not set in the environment or in the secrets file']);
    expect(o.all().join('\n')).not.toContain('model-key-value');
    expect(process.env.TEST_MODEL_KEY).toBeUndefined();
    noAbsolutePath(o.all());
  });
});

describe('lineWriter', () => {
  function fakeStream(): { stream: LineStream; written: string[]; fail: (error: Error) => void } {
    const emitter = new EventEmitter();
    const written: string[] = [];
    const stream: LineStream = {
      write: (text) => written.push(text),
      on: (event, listener) => emitter.on(event, listener),
    };
    return { stream, written, fail: (error) => emitter.emit('error', error) };
  }

  function streamError(code: string): Error {
    return Object.assign(new Error(`write ${code}`), { code });
  }

  it('writes each line with a newline', () => {
    const f = fakeStream();
    const out = lineWriter(f.stream);
    out('one');
    out('two');
    expect(f.written).toEqual(['one\n', 'two\n']);
  });

  it('ignores a closed pipe and drops the lines after it', () => {
    const f = fakeStream();
    const out = lineWriter(f.stream);
    out('one');
    expect(() => f.fail(streamError('EPIPE'))).not.toThrow();
    out('two');
    expect(f.written).toEqual(['one\n']);
  });

  it('throws every other stream error', () => {
    const f = fakeStream();
    lineWriter(f.stream);
    expect(() => f.fail(streamError('EIO'))).toThrow('write EIO');
    expect(() => f.fail(new Error('no code'))).toThrow('no code');
  });
});

describe('resolveNight', () => {
  it('finds a night by name below the state root', () => {
    const dir = finishedNight(root, 'n1');
    expect(resolveNight(cliConfig(), 'n1')).toBe(dir);
  });

  it('finds a night by the path of its folder', () => {
    const dir = finishedNight(temp.make(), 'other');
    expect(resolveNight(cliConfig(), dir)).toBe(dir);
    expect(basename(resolveNight(cliConfig(), dir))).toBe('other');
  });

  it('takes the night whose run.jsonl changed last when none is given', () => {
    const first = finishedNight(root, 'n1');
    const second = finishedNight(root, 'n2');
    mkdirSync(join(root, 'ws'));
    utimesSync(join(first, 'run.jsonl'), new Date('2026-03-03T00:00:00Z'), new Date('2026-03-03T00:00:00Z'));
    utimesSync(join(second, 'run.jsonl'), new Date('2026-03-02T00:00:00Z'), new Date('2026-03-02T00:00:00Z'));
    expect(resolveNight(cliConfig())).toBe(first);
  });

  it('throws a UsageError when there is no such night', () => {
    expect(() => resolveNight(cliConfig())).toThrow(UsageError);
    expect(() => resolveNight(cliConfig(), 'n9')).toThrow('no run.jsonl for night n9');
    expect(() => resolveNight(cliConfig(), join(root, 'missing'))).toThrow('no run.jsonl for the given folder');
  });
});
