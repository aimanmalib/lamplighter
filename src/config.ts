import { readFileSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ajvModule, { type ErrorObject } from 'ajv/dist/2020.js';

export interface ModelSpec {
  provider: string;
  model: string;
}

export interface TirionModelSpec extends ModelSpec {
  keyEnv: string;
}

export interface LamplighterConfig {
  $schema?: string;
  target: {
    repo: string;
    sonarProject: string;
    baseBranch: string;
    install: string;
    test: string;
    coverage: string;
    commandTimeoutSeconds: number;
    /** Repository-relative path prefixes a fix may touch. */
    sources: string[];
    lcov: string;
    /** Contains `{slug}`. */
    pinFile: string;
    /** Contains `{pinFile}`. */
    pinTest: string;
    /** Contains `{pinFile}`. */
    pinCoverage: string;
  };
  sonar: {
    host: string;
    organization: string;
    tokenEnv: string;
    gate: string;
    scanTimeoutSeconds: number;
    requestTimeoutSeconds: number;
    poll: { intervalSeconds: number; timeoutSeconds: number };
    mcp: { name: string; url: string; readOnly: true };
  };
  github: {
    command: string;
    branchPrefix: string;
    timeoutSeconds: number;
    committer: { name: string; email: string };
  };
  tirion: {
    command: string;
    timeoutSeconds: number;
    killGraceSeconds: number;
    permissionMode: 'fail-on-ask';
    retryExitCodes: number[];
  };
  night: {
    minHours: number;
    maxHours: number;
    until: string;
    maxTasks: number;
    maxUsd: number;
    maxUsdPerTask: number;
    stepAttempts: number;
    maxConsecutiveFailures: number;
    retryDelaySeconds: number;
    pauseSeconds: number;
    rescanSeconds: number;
  };
  rules: {
    allow: string[];
    deny: string[];
  };
  limits: {
    maxChangedLines: number;
    maxChangedFiles: number;
    testRuns: number;
    pinAttempts: number;
    fixAttempts: number;
    maxPinLines: number;
    maxBriefWords: number;
    excerptLines: number;
    feedbackLines: number;
    /** How often a red test suite runs again on the same commit before the fix is refused. */
    suiteReruns: number;
    /** How old a gate receipt may be when the Gatekeeper merges, in seconds. */
    maxReceiptAgeSeconds: number;
    /** Maximum words of the Reporter's opening summary. */
    maxNarrativeWords: number;
  };
  models: {
    tirion: TirionModelSpec;
    planner: string;
    reporter: string;
  };
  drills: {
    enabled: boolean;
    count: number;
    seed: number;
    /** How long a due drill waits for a step to be in progress, in seconds. */
    waitForStepSeconds: number;
    /** How long that step must have been running, in seconds. */
    minStepSeconds: number;
  };
  /** `npm run plug`: the rehearsal night whose plug is pulled. */
  plug: {
    /** How long each step of the rehearsal crew waits before its side effect, in milliseconds. */
    stepMs: number;
    /** The step (1 to 6) whose plug is pulled first. */
    step: number;
  };
  ledger: {
    /** Lowest share (0 to 1) of the lines below `src/` that Tirion wrote for `npm run ledger` to pass. */
    minTirionShare: number;
  };
  /** `scripts/clock-out.sh`: the supervisor of a night. */
  supervisor: {
    /** Seconds before an ended crew or drill process is started again (0 to 10). */
    restartDelaySeconds: number;
    /** How often `npm ci` and `ready` are tried. */
    readyAttempts: number;
    /** Seconds between two of those attempts. */
    readyDelaySeconds: number;
    /** A crew run ending by an exit code sooner than this after its start is a quick failure. */
    quickFailureSeconds: number;
    /** Quick failures in a row after which the wait is `quickFailureDelaySeconds`. */
    quickFailures: number;
    quickFailureDelaySeconds: number;
    /** Minutes after `night.maxHours`, from the first crew start, after which the supervisor gives up. */
    graceMinutes: number;
  };
  paths: {
    state: string;
    secretsFile: string;
    runs: string;
    /** Relative to the state folder. */
    workspace: string;
  };
  stopFile: string;
  locale: 'en' | 'ms';
  timeZone: string;
}

/** Configuration problem. `problems` holds one `<json pointer>: <message>` string per problem. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(title: string, problems: string[]) {
    super([title, ...problems].join('\n'));
    this.name = 'ConfigError';
    this.problems = Object.freeze([...problems]);
  }
}

export const CONFIG_FILE = 'lamplighter.config.json';
const SCHEMA_URL = new URL('../lamplighter.config.schema.json', import.meta.url);

type Validator = ((data: unknown) => boolean) & { errors?: ErrorObject[] | null };
let cachedValidator: Validator | undefined;

function validator(): Validator {
  if (!cachedValidator) {
    const schema = JSON.parse(readFileSync(fileURLToPath(SCHEMA_URL), 'utf8')) as object;
    // ajv ships CommonJS; under NodeNext the default import is the module namespace.
    const Ajv2020 = ajvModule.default;
    const ajv = new Ajv2020({ allErrors: true });
    cachedValidator = ajv.compile(schema) as Validator;
  }
  return cachedValidator;
}

function formatAjvError(e: ErrorObject): string {
  let pointer = e.instancePath;
  let message = e.message ?? 'is invalid';
  if (e.keyword === 'additionalProperties') {
    const extra = String((e.params as { additionalProperty: string }).additionalProperty);
    pointer = `${pointer}/${extra.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    message = 'unknown property';
  } else if (e.keyword === 'required') {
    const missing = String((e.params as { missingProperty: string }).missingProperty);
    pointer = `${pointer}/${missing}`;
    message = 'is required';
  } else if (e.keyword === 'enum') {
    const allowed = (e.params as { allowedValues: unknown[] }).allowedValues;
    message = `must be one of ${allowed.map((v) => JSON.stringify(v)).join(', ')}`;
  } else if (e.keyword === 'const') {
    message = `must be ${JSON.stringify((e.params as { allowedValue: unknown }).allowedValue)}`;
  } else if (e.keyword === 'not') {
    message = 'is a reserved value';
  }
  return `${pointer || '/'}: ${message}`;
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Returns every problem with a parsed config value; empty when it is valid. */
export function validateConfig(value: unknown): string[] {
  const validate = validator();
  if (!validate(value)) {
    const seen = new Set<string>();
    for (const e of validate.errors ?? []) seen.add(formatAjvError(e));
    return [...seen];
  }
  const cfg = value as LamplighterConfig;
  const problems: string[] = [];
  if (cfg.night.minHours > cfg.night.maxHours) {
    problems.push(`/night/minHours: must be <= /night/maxHours (${cfg.night.minHours} > ${cfg.night.maxHours})`);
  }
  if (!isValidTimeZone(cfg.timeZone)) {
    problems.push(`/timeZone: unknown time zone ${JSON.stringify(cfg.timeZone)}`);
  }
  return problems;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as object)) deepFreeze(child);
  }
  return value;
}

/**
 * Loads and validates the configuration. The file is `file`, else env `LAMPLIGHTER_CONFIG`,
 * else `lamplighter.config.json` in the current working directory.
 */
export function loadConfig(file?: string): LamplighterConfig {
  const path = resolve(process.cwd(), file ?? process.env.LAMPLIGHTER_CONFIG ?? CONFIG_FILE);
  const title = `Invalid configuration in ${file ?? process.env.LAMPLIGHTER_CONFIG ?? CONFIG_FILE}:`;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new ConfigError(title, [`/: cannot read file (${(err as NodeJS.ErrnoException).code ?? 'error'})`]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(title, [`/: invalid JSON (${(err as Error).message})`]);
  }
  const problems = validateConfig(parsed);
  if (problems.length > 0) throw new ConfigError(title, problems);
  return deepFreeze(parsed as LamplighterConfig);
}

/** Throws a ConfigError naming every field the night run needs that is still empty. */
export function assertReadyForNight(cfg: LamplighterConfig): void {
  const problems: string[] = [];
  if (cfg.target.sonarProject.trim() === '') problems.push('/target/sonarProject: must not be empty');
  if (cfg.sonar.organization.trim() === '') problems.push('/sonar/organization: must not be empty');
  if (cfg.rules.allow.length === 0) problems.push('/rules/allow: must list at least one rule');
  if (problems.length > 0) throw new ConfigError('Configuration is not ready for a night run:', problems);
}

/** Absolute state folder: env `LAMPLIGHTER_STATE` if set, else `cfg.paths.state`, against the cwd. */
export function stateRoot(cfg: LamplighterConfig): string {
  const fromEnv = process.env.LAMPLIGHTER_STATE;
  return resolve(process.cwd(), fromEnv !== undefined && fromEnv !== '' ? fromEnv : cfg.paths.state);
}

function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && (path[end - 1] === '/' || path[end - 1] === '\\')) end--;
  return path.slice(0, end);
}

/**
 * Absolute path of a config path: one equal to or below `cfg.paths.state` is resolved against `stateRoot(cfg)`, so it
 * follows `LAMPLIGHTER_STATE`; any other against the cwd.
 */
export function inState(cfg: LamplighterConfig, path: string): string {
  const state = withoutTrailingSlashes(normalize(cfg.paths.state));
  const own = normalize(path);
  if (own === state) return stateRoot(cfg);
  const prefix = `${state}${sep}`;
  if (own.startsWith(prefix)) return join(stateRoot(cfg), own.slice(prefix.length));
  return resolve(process.cwd(), path);
}
