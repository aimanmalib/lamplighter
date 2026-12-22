import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertReadyForNight,
  ConfigError,
  loadConfig,
  stateRoot,
  validateConfig,
  type LamplighterConfig,
} from '../src/config.js';

const shipped = JSON.parse(readFileSync('lamplighter.config.json', 'utf8')) as LamplighterConfig;
let dir: string;
// The first check compiles the schema, once per process and before any test's clock runs: 0.3 s of processor time became
// more than 5 s on a busy machine.
validateConfig(shipped);

function clone(): Record<string, any> {
  return structuredClone(shipped) as unknown as Record<string, any>;
}

function writeConfig(value: unknown, name = 'cfg.json'): string {
  const file = join(dir, name);
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

function errorOf(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return err as ConfigError;
  }
  throw new Error('expected a ConfigError');
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lamplighter-config-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('loadConfig', () => {
  it('loads the shipped config from the working directory and deep-freezes it', () => {
    vi.stubEnv('LAMPLIGHTER_CONFIG', undefined);
    const cfg = loadConfig();
    expect(cfg).toEqual(shipped);
    expect(Object.isFrozen(cfg)).toBe(true);
    expect(Object.isFrozen(cfg.night)).toBe(true);
    expect(Object.isFrozen(cfg.rules.allow)).toBe(true);
    expect(Object.isFrozen(cfg.models.tirion)).toBe(true);
    expect(() => {
      (cfg.night as { maxUsd: number }).maxUsd = 1;
    }).toThrow(TypeError);
  });

  it('accepts a config without $schema', () => {
    const c = clone();
    delete c.$schema;
    expect(loadConfig(writeConfig(c)).locale).toBe('en');
  });

  const cases: Array<[string, (c: Record<string, any>) => void, string]> = [
    ['absolute paths.state', (c) => (c.paths.state = '/var/lamplighter'), '/paths/state'],
    ['home-relative paths.runs', (c) => (c.paths.runs = '~/runs'), '/paths/runs'],
    ['.. in stopFile', (c) => (c.stopFile = 'state/../../STOP'), '/stopFile'],
    ['bare .. in secretsFile', (c) => (c.paths.secretsFile = '..'), '/paths/secretsFile'],
    ['bad night.until', (c) => (c.night.until = '8:00'), '/night/until'],
    ['bad planner model string', (c) => (c.models.planner = 'claude-opus'), '/models/planner'],
    ['bad reporter model string', (c) => (c.models.reporter = 'Anthropic:x y'), '/models/reporter'],
    ['unknown key', (c) => (c.extra = 1), '/extra: unknown property'],
    ['unknown nested key', (c) => (c.night.extra = 1), '/night/extra: unknown property'],
    ['locale fr', (c) => (c.locale = 'fr'), '/locale: must be one of "en", "ms"'],
    ['minHours > maxHours', (c) => (c.night.minHours = 13), '/night/minHours: must be <= /night/maxHours'],
    ['zero maxUsd', (c) => (c.night.maxUsd = 0), '/night/maxUsd'],
    ['negative maxTasks', (c) => (c.night.maxTasks = -1), '/night/maxTasks'],
    ['fractional stepAttempts', (c) => (c.night.stepAttempts = 1.5), '/night/stepAttempts'],
    ['zero stepAttempts', (c) => (c.night.stepAttempts = 0), '/night/stepAttempts'],
    ['missing stepAttempts', (c) => delete c.night.stepAttempts, '/night/stepAttempts: is required'],
    ['zero maxConsecutiveFailures', (c) => (c.night.maxConsecutiveFailures = 0), '/night/maxConsecutiveFailures'],
    ['fractional maxConsecutiveFailures', (c) => (c.night.maxConsecutiveFailures = 2.5), '/night/maxConsecutiveFailures'],
    ['missing maxConsecutiveFailures', (c) => delete c.night.maxConsecutiveFailures, '/night/maxConsecutiveFailures: is required'],
    ['zero retryDelaySeconds', (c) => (c.night.retryDelaySeconds = 0), '/night/retryDelaySeconds'],
    ['missing retryDelaySeconds', (c) => delete c.night.retryDelaySeconds, '/night/retryDelaySeconds: is required'],
    ['negative pauseSeconds', (c) => (c.night.pauseSeconds = -1), '/night/pauseSeconds'],
    ['missing pauseSeconds', (c) => delete c.night.pauseSeconds, '/night/pauseSeconds: is required'],
    ['string rescanSeconds', (c) => (c.night.rescanSeconds = '1800'), '/night/rescanSeconds'],
    ['missing rescanSeconds', (c) => delete c.night.rescanSeconds, '/night/rescanSeconds: is required'],
    ['fractional limit', (c) => (c.limits.testRuns = 1.5), '/limits/testRuns'],
    ['bad target.repo', (c) => (c.target.repo = 'not a repo'), '/target/repo'],
    ['http sonar.host', (c) => (c.sonar.host = 'http://sonarcloud.io'), '/sonar/host'],
    ['bad rule key', (c) => (c.rules.allow = ['S1481']), '/rules/allow/0'],
    ['duplicate rule keys', (c) => (c.rules.deny = ['ts:S1', 'ts:S1']), '/rules/deny'],
    ['missing field', (c) => delete c.drills.seed, '/drills/seed: is required'],
    ['wrong type', (c) => (c.drills.enabled = 'yes'), '/drills/enabled'],
    ['unknown time zone', (c) => (c.timeZone = 'Mars/Olympus'), '/timeZone'],
    ['zero scanTimeoutSeconds', (c) => (c.sonar.scanTimeoutSeconds = 0), '/sonar/scanTimeoutSeconds'],
    ['zero requestTimeoutSeconds', (c) => (c.sonar.requestTimeoutSeconds = 0), '/sonar/requestTimeoutSeconds'],
    ['missing sonar.requestTimeoutSeconds', (c) => delete c.sonar.requestTimeoutSeconds, '/sonar/requestTimeoutSeconds: is required'],
    ['negative poll interval', (c) => (c.sonar.poll.intervalSeconds = -1), '/sonar/poll/intervalSeconds'],
    ['string poll timeout', (c) => (c.sonar.poll.timeoutSeconds = '300'), '/sonar/poll/timeoutSeconds'],
    ['missing sonar.poll', (c) => delete c.sonar.poll, '/sonar/poll: is required'],
    ['bad mcp name', (c) => (c.sonar.mcp.name = 'sonar qube'), '/sonar/mcp/name'],
    ['http mcp url', (c) => (c.sonar.mcp.url = 'http://api.sonarcloud.io/mcp'), '/sonar/mcp/url'],
    ['writable mcp', (c) => (c.sonar.mcp.readOnly = false), '/sonar/mcp/readOnly: must be true'],
    ['second organization copy', (c) => (c.sonar.mcp.organization = 'x'), '/sonar/mcp/organization: unknown property'],
    ['missing github', (c) => delete c.github, '/github: is required'],
    ['github command path', (c) => (c.github.command = '/usr/bin/gh'), '/github/command'],
    ['branchPrefix without slash', (c) => (c.github.branchPrefix = 'lamplighter'), '/github/branchPrefix'],
    ['branchPrefix uppercase', (c) => (c.github.branchPrefix = 'Crew/'), '/github/branchPrefix'],
    ['branchPrefix claude/', (c) => (c.github.branchPrefix = 'claude/'), '/github/branchPrefix: is a reserved value'],
    ['branchPrefix dependabot/', (c) => (c.github.branchPrefix = 'dependabot/'), '/github/branchPrefix: is a reserved value'],
    ['zero github timeout', (c) => (c.github.timeoutSeconds = 0), '/github/timeoutSeconds'],
    ['missing tirion', (c) => delete c.tirion, '/tirion: is required'],
    ['empty tirion command', (c) => (c.tirion.command = ''), '/tirion/command'],
    ['zero tirion timeout', (c) => (c.tirion.timeoutSeconds = 0), '/tirion/timeoutSeconds'],
    ['negative killGraceSeconds', (c) => (c.tirion.killGraceSeconds = -5), '/tirion/killGraceSeconds'],
    ['permissionMode ask', (c) => (c.tirion.permissionMode = 'ask'), '/tirion/permissionMode: must be "fail-on-ask"'],
    ['retry exit code 0', (c) => (c.tirion.retryExitCodes = [0]), '/tirion/retryExitCodes/0'],
    ['retry exit code 256', (c) => (c.tirion.retryExitCodes = [256]), '/tirion/retryExitCodes/0'],
    ['duplicate retry exit codes', (c) => (c.tirion.retryExitCodes = [75, 75]), '/tirion/retryExitCodes'],
    ['bad models.tirion.keyEnv', (c) => (c.models.tirion.keyEnv = 'ANTHROPIC-KEY'), '/models/tirion/keyEnv'],
    ['missing models.tirion.keyEnv', (c) => delete c.models.tirion.keyEnv, '/models/tirion/keyEnv: is required'],
    ['zero commandTimeoutSeconds', (c) => (c.target.commandTimeoutSeconds = 0), '/target/commandTimeoutSeconds'],
    ['missing commandTimeoutSeconds', (c) => delete c.target.commandTimeoutSeconds, '/target/commandTimeoutSeconds: is required'],
    ['empty sources', (c) => (c.target.sources = []), '/target/sources'],
    ['absolute source', (c) => (c.target.sources = ['/src/']), '/target/sources/0'],
    ['missing sources', (c) => delete c.target.sources, '/target/sources: is required'],
    ['absolute lcov', (c) => (c.target.lcov = '/coverage/lcov.info'), '/target/lcov'],
    ['missing lcov', (c) => delete c.target.lcov, '/target/lcov: is required'],
    ['pinFile without {slug}', (c) => (c.target.pinFile = 'test/pin.test.mjs'), '/target/pinFile'],
    ['pinFile leaving the repo', (c) => (c.target.pinFile = '../pin-{slug}.mjs'), '/target/pinFile'],
    ['missing pinFile', (c) => delete c.target.pinFile, '/target/pinFile: is required'],
    ['pinTest without {pinFile}', (c) => (c.target.pinTest = 'node --test'), '/target/pinTest'],
    ['missing pinTest', (c) => delete c.target.pinTest, '/target/pinTest: is required'],
    ['pinCoverage without {pinFile}', (c) => (c.target.pinCoverage = 'c8 node --test'), '/target/pinCoverage'],
    ['missing pinCoverage', (c) => delete c.target.pinCoverage, '/target/pinCoverage: is required'],
    ['missing committer', (c) => delete c.github.committer, '/github/committer: is required'],
    ['empty committer name', (c) => (c.github.committer.name = ''), '/github/committer/name'],
    ['bad committer email', (c) => (c.github.committer.email = 'crew'), '/github/committer/email'],
    ['missing committer email', (c) => delete c.github.committer.email, '/github/committer/email: is required'],
    ['zero maxPinLines', (c) => (c.limits.maxPinLines = 0), '/limits/maxPinLines'],
    ['fractional maxBriefWords', (c) => (c.limits.maxBriefWords = 1.5), '/limits/maxBriefWords'],
    ['missing excerptLines', (c) => delete c.limits.excerptLines, '/limits/excerptLines: is required'],
    ['zero feedbackLines', (c) => (c.limits.feedbackLines = 0), '/limits/feedbackLines'],
    ['negative suiteReruns', (c) => (c.limits.suiteReruns = -1), '/limits/suiteReruns'],
    ['fractional suiteReruns', (c) => (c.limits.suiteReruns = 0.5), '/limits/suiteReruns'],
    ['missing suiteReruns', (c) => delete c.limits.suiteReruns, '/limits/suiteReruns: is required'],
    ['maxReceiptAgeSeconds 61', (c) => (c.limits.maxReceiptAgeSeconds = 61), '/limits/maxReceiptAgeSeconds'],
    ['zero maxReceiptAgeSeconds', (c) => (c.limits.maxReceiptAgeSeconds = 0), '/limits/maxReceiptAgeSeconds'],
    ['missing maxReceiptAgeSeconds', (c) => delete c.limits.maxReceiptAgeSeconds, '/limits/maxReceiptAgeSeconds: is required'],
    ['zero maxNarrativeWords', (c) => (c.limits.maxNarrativeWords = 0), '/limits/maxNarrativeWords'],
    ['fractional maxNarrativeWords', (c) => (c.limits.maxNarrativeWords = 2.5), '/limits/maxNarrativeWords'],
    ['missing maxNarrativeWords', (c) => delete c.limits.maxNarrativeWords, '/limits/maxNarrativeWords: is required'],
    ['missing paths.workspace', (c) => delete c.paths.workspace, '/paths/workspace: is required'],
    ['absolute paths.workspace', (c) => (c.paths.workspace = '/ws'), '/paths/workspace'],
    ['missing plug', (c) => delete c.plug, '/plug: is required'],
    ['plug step 0', (c) => (c.plug.step = 0), '/plug/step'],
    ['plug step 7', (c) => (c.plug.step = 7), '/plug/step'],
    ['fractional plug step', (c) => (c.plug.step = 2.5), '/plug/step'],
    ['zero plug stepMs', (c) => (c.plug.stepMs = 0), '/plug/stepMs'],
    ['fractional plug stepMs', (c) => (c.plug.stepMs = 1.5), '/plug/stepMs'],
    ['missing plug stepMs', (c) => delete c.plug.stepMs, '/plug/stepMs: is required'],
    ['unknown plug key', (c) => (c.plug.times = 2), '/plug/times: unknown property'],
    ['missing ledger', (c) => delete c.ledger, '/ledger: is required'],
    ['ledger share above 1', (c) => (c.ledger.minTirionShare = 1.1), '/ledger/minTirionShare'],
    ['negative ledger share', (c) => (c.ledger.minTirionShare = -0.1), '/ledger/minTirionShare'],
    ['missing ledger share', (c) => delete c.ledger.minTirionShare, '/ledger/minTirionShare: is required'],
    ['missing supervisor', (c) => delete c.supervisor, '/supervisor: is required'],
    ['restartDelaySeconds 11', (c) => (c.supervisor.restartDelaySeconds = 11), '/supervisor/restartDelaySeconds'],
    ['negative restartDelaySeconds', (c) => (c.supervisor.restartDelaySeconds = -1), '/supervisor/restartDelaySeconds'],
    ['zero readyAttempts', (c) => (c.supervisor.readyAttempts = 0), '/supervisor/readyAttempts'],
    ['fractional readyAttempts', (c) => (c.supervisor.readyAttempts = 1.5), '/supervisor/readyAttempts'],
    ['negative readyDelaySeconds', (c) => (c.supervisor.readyDelaySeconds = -1), '/supervisor/readyDelaySeconds'],
    ['negative quickFailureSeconds', (c) => (c.supervisor.quickFailureSeconds = -1), '/supervisor/quickFailureSeconds'],
    ['zero quickFailures', (c) => (c.supervisor.quickFailures = 0), '/supervisor/quickFailures'],
    ['negative quickFailureDelaySeconds', (c) => (c.supervisor.quickFailureDelaySeconds = -1), '/supervisor/quickFailureDelaySeconds'],
    ['negative graceMinutes', (c) => (c.supervisor.graceMinutes = -1), '/supervisor/graceMinutes'],
    ['missing graceMinutes', (c) => delete c.supervisor.graceMinutes, '/supervisor/graceMinutes: is required'],
    ['unknown supervisor key', (c) => (c.supervisor.extra = 1), '/supervisor/extra: unknown property'],
  ];

  it.each(cases)('rejects %s', (_name, mutate, expected) => {
    const c = clone();
    mutate(c);
    const err = errorOf(() => loadConfig(writeConfig(c)));
    expect(err.message).toContain(expected);
    expect(err.message).not.toMatch(/\n\s+at /);
  });

  it('accepts fractional night delays and describes every night field', () => {
    const c = clone();
    c.night.retryDelaySeconds = 0.5;
    c.night.pauseSeconds = 1.5;
    c.night.rescanSeconds = 2.5;
    expect(validateConfig(c)).toEqual([]);
    const schema = JSON.parse(readFileSync('lamplighter.config.schema.json', 'utf8')) as {
      properties: { night: { properties: Record<string, { description?: string }> } };
    };
    for (const key of ['stepAttempts', 'maxConsecutiveFailures', 'retryDelaySeconds', 'pauseSeconds', 'rescanSeconds']) {
      expect(schema.properties.night.properties[key]?.description).toMatch(/\w/);
    }
  });

  it('describes every workspace field', () => {
    type Props = Record<string, { description?: string; properties?: Props }>;
    const schema = JSON.parse(readFileSync('lamplighter.config.schema.json', 'utf8')) as { properties: Props };
    const p = schema.properties;
    const fields = [
      ...['commandTimeoutSeconds', 'sources', 'lcov', 'pinFile', 'pinTest', 'pinCoverage'].map((k) => p.target?.properties?.[k]),
      p.github?.properties?.committer,
      p.github?.properties?.committer?.properties?.name,
      p.github?.properties?.committer?.properties?.email,
      ...['maxPinLines', 'maxBriefWords', 'excerptLines', 'feedbackLines', 'suiteReruns', 'maxReceiptAgeSeconds', 'maxNarrativeWords'].map((k) => p.limits?.properties?.[k]),
      p.paths?.properties?.workspace,
    ];
    for (const field of fields) expect(field?.description).toMatch(/\w/);
  });

  it('accepts zero suiteReruns and ships with repeats', () => {
    const c = clone();
    expect(c.limits.suiteReruns).toBeGreaterThan(0);
    c.limits.suiteReruns = 0;
    expect(validateConfig(c)).toEqual([]);
  });

  it('accepts the edges of plug and ledger and describes their fields', () => {
    const c = clone();
    c.plug = { stepMs: 1, step: 6 };
    c.ledger = { minTirionShare: 0 };
    expect(validateConfig(c)).toEqual([]);
    c.plug = { stepMs: 250, step: 1 };
    c.ledger = { minTirionShare: 1 };
    expect(validateConfig(c)).toEqual([]);
    type Props = Record<string, { description?: string; properties?: Props }>;
    const schema = JSON.parse(readFileSync('lamplighter.config.schema.json', 'utf8')) as { properties: Props };
    const p = schema.properties;
    for (const field of [p.plug, p.plug?.properties?.stepMs, p.plug?.properties?.step, p.ledger, p.ledger?.properties?.minTirionShare]) {
      expect(field?.description).toMatch(/\w/);
    }
  });

  it('accepts fractional and zero supervisor delays and describes every supervisor field', () => {
    const c = clone();
    c.supervisor = {
      restartDelaySeconds: 0,
      readyAttempts: 1,
      readyDelaySeconds: 0.25,
      quickFailureSeconds: 0.5,
      quickFailures: 1,
      quickFailureDelaySeconds: 0,
      graceMinutes: 0.01,
    };
    expect(validateConfig(c)).toEqual([]);
    c.supervisor.restartDelaySeconds = 10;
    c.supervisor.graceMinutes = 0;
    expect(validateConfig(c)).toEqual([]);
    type Props = Record<string, { description?: string; properties?: Props }>;
    const schema = JSON.parse(readFileSync('lamplighter.config.schema.json', 'utf8')) as { properties: Props };
    const supervisor = schema.properties.supervisor;
    expect(supervisor?.description).toMatch(/\w/);
    const keys = ['restartDelaySeconds', 'readyAttempts', 'readyDelaySeconds', 'quickFailureSeconds', 'quickFailures', 'quickFailureDelaySeconds', 'graceMinutes'];
    expect(Object.keys(supervisor?.properties ?? {}).sort()).toEqual([...keys].sort());
    for (const key of keys) expect(supervisor?.properties?.[key]?.description).toMatch(/\w/);
  });

  it('accepts valid relative paths and rule keys', () => {
    const c = clone();
    c.paths.state = 'var/state';
    c.stopFile = 'a..b/STOP';
    c.rules.allow = ['typescript:S1481', 'javascript:S1128'];
    expect(validateConfig(c)).toEqual([]);
  });

  it('lists every problem, one per line', () => {
    const c = clone();
    c.paths.state = '/abs';
    c.locale = 'fr';
    c.night.until = 'dawn';
    c.bogus = true;
    const err = errorOf(() => loadConfig(writeConfig(c)));
    expect(err.problems.length).toBeGreaterThanOrEqual(4);
    const lines = err.message.split('\n');
    expect(lines.slice(1)).toEqual([...err.problems]);
    for (const p of ['/paths/state:', '/locale:', '/night/until:', '/bogus:']) {
      expect(err.problems.some((line) => line.startsWith(p))).toBe(true);
    }
  });

  it('reports invalid JSON and a missing file as ConfigError', () => {
    expect(errorOf(() => loadConfig(writeConfig('{ nope'))).problems[0]).toMatch(/^\/: invalid JSON/);
    expect(errorOf(() => loadConfig(join(dir, 'missing.json'))).problems[0]).toMatch(/^\/: cannot read file/);
  });

  it('honours LAMPLIGHTER_CONFIG', () => {
    const c = clone();
    c.night.maxTasks = 7;
    vi.stubEnv('LAMPLIGHTER_CONFIG', writeConfig(c, 'env.json'));
    expect(loadConfig().night.maxTasks).toBe(7);
  });
});

describe('assertReadyForNight', () => {
  it('names every missing field', () => {
    const c = clone();
    c.target.sonarProject = '';
    c.sonar.organization = '';
    c.rules.allow = [];
    const err = errorOf(() => assertReadyForNight(c as LamplighterConfig));
    expect(err.problems.map((p) => p.split(':')[0])).toEqual([
      '/target/sonarProject',
      '/sonar/organization',
      '/rules/allow',
    ]);
  });

  it('passes when everything is filled in', () => {
    const c = clone();
    c.target.sonarProject = 'aimanmalib_lamplighter-target';
    c.sonar.organization = 'aimanmalib';
    c.rules.allow = ['typescript:S1481'];
    expect(() => assertReadyForNight(c as LamplighterConfig)).not.toThrow();
  });
});

describe('stateRoot', () => {
  it('uses paths.state against the working directory', () => {
    vi.stubEnv('LAMPLIGHTER_STATE', undefined);
    expect(stateRoot(shipped)).toBe(resolve(process.cwd(), 'state'));
  });

  it('honours LAMPLIGHTER_STATE', () => {
    vi.stubEnv('LAMPLIGHTER_STATE', dir);
    expect(stateRoot(shipped)).toBe(dir);
    vi.stubEnv('LAMPLIGHTER_STATE', 'elsewhere');
    expect(stateRoot(shipped)).toBe(resolve(process.cwd(), 'elsewhere'));
  });
});
