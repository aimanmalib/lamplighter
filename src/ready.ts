import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT_OK, EXIT_RESTART, EXIT_USAGE } from './cli-shared.js';
import { assertReadyForNight, ConfigError, inState, stateRoot, type LamplighterConfig } from './config.js';
import { baseEnv, runCommand, type Exec } from './exec.js';
import { GitHub } from './github.js';
import { TIRION_FOLDER } from './night-paths.js';
import { readSecret } from './secrets.js';
import { SonarClient, type Scope } from './sonar.js';
import { safeMessage } from './steps.js';
import { checkMcp, mcpAddArgs, tirionArgs, tirionEnv } from './tirion.js';

/** The part of `SonarClient` the check uses; tests pass a fake. */
export interface SonarLike {
  openIssues(scope: Scope): Promise<readonly unknown[]>;
}

export interface ReadyDeps {
  config: LamplighterConfig;
  out: (line: string) => void;
  /** Source of the secrets and of `PATH`, `HOME`, `LANG` and `GH_TOKEN`. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  exec?: Exec;
  sonar?: (config: LamplighterConfig, token: string) => SonarLike;
  /** Where the empty folder of the model check is made. Defaults to the system's temporary folder. */
  tmpRoot?: string;
}

interface Secrets {
  modelKey?: string;
  sonarToken?: string;
}

interface Outcome {
  ok: boolean;
  text: string;
}

export const READY_PROMPT = 'Reply with the single word ready. Use no tool.';

const pass = (text: string): Outcome => ({ ok: true, text });
const fail = (what: string, reason: string): Outcome => ({ ok: false, text: `${what}: ${reason}` });

const STDERR_MAX = 200;
/** Stands for the home folder while `safeMessage` checks the line, which would withhold a `~/` path. */
const HOME_MARK = '\u0001';

/**
 * `: <line>` for the first non-empty line of a failed Tirion run's stderr, or nothing: the home folder shown as `~`,
 * shortened to 200 characters and passed through `safeMessage`, so any other absolute path withholds the line.
 */
export function stderrHint(stderr: string, home: string | undefined): string {
  let line = stderr.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '');
  if (line === undefined) return '';
  line = line.replaceAll(HOME_MARK, '');
  let root = home ?? '';
  while (root.endsWith('/')) root = root.slice(0, -1);
  if (root.startsWith('/')) {
    const escaped = root.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    line = line.replace(new RegExp(String.raw`${escaped}(?=/|[^\w.-]|$)`, 'g'), HOME_MARK);
  }
  return `: ${safeMessage(line.slice(0, STDERR_MAX)).replaceAll(HOME_MARK, '~')}`;
}

function realSonar(config: LamplighterConfig, token: string): SonarLike {
  return new SonarClient({
    host: config.sonar.host,
    project: config.target.sonarProject,
    token,
    requestTimeoutMs: config.sonar.requestTimeoutSeconds * 1000,
    poll: config.sonar.poll,
  });
}

function configCheck(config: LamplighterConfig): Outcome {
  try {
    assertReadyForNight(config);
    return pass('configuration is ready for a night');
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // `<json pointer>: <message>`: the pointer starts with `/` but is no host path, so only the message is checked.
    const problems = error.problems.map((p) => {
      const at = p.indexOf(': ');
      return p.startsWith('/') && at >= 0 ? `${p.slice(0, at)}: ${safeMessage(p.slice(at + 2))}` : safeMessage(p);
    });
    return fail('configuration is ready for a night', problems.join('; '));
  }
}

/** Reads both secrets from the crew's sources; a missing one stays `undefined`. */
function readSecrets(config: LamplighterConfig, env: Record<string, string | undefined>): { secrets: Secrets; missing: string[] } {
  const file = inState(config, config.paths.secretsFile);
  const missing: string[] = [];
  const read = (name: string): string | undefined => {
    try {
      return readSecret(name, { env, file });
    } catch {
      missing.push(name);
      return undefined;
    }
  };
  const secrets: Secrets = { modelKey: read(config.models.tirion.keyEnv), sonarToken: read(config.sonar.tokenEnv) };
  return { secrets, missing };
}

function secretsCheck(config: LamplighterConfig, missing: readonly string[]): Outcome {
  const what = `secrets ${config.models.tirion.keyEnv} and ${config.sonar.tokenEnv} exist`;
  return missing.length === 0 ? pass(what) : fail(what, `${missing.join(' and ')} not set in the environment or in the secrets file`);
}

async function sonarCheck(deps: ReadyDeps, token: string | undefined): Promise<Outcome> {
  const { config } = deps;
  const what = `SonarQube answers for ${config.target.sonarProject}`;
  if (token === undefined) return fail(what, `needs ${config.sonar.tokenEnv}`);
  try {
    const issues = await (deps.sonar ?? realSonar)(config, token).openIssues({ branch: config.target.baseBranch });
    return pass(`${what}: ${issues.length} open issues on ${config.target.baseBranch}`);
  } catch (error) {
    return fail(what, safeMessage(error));
  }
}

async function githubCheck(deps: ReadyDeps, exec: Exec, cwd: string): Promise<Outcome> {
  const { config } = deps;
  const what = `GitHub: ${config.github.command} may push to ${config.target.repo}`;
  const github = new GitHub({
    repo: config.target.repo,
    baseBranch: config.target.baseBranch,
    branchPrefix: config.github.branchPrefix,
    command: config.github.command,
    cwd,
    timeoutMs: config.github.timeoutSeconds * 1000,
    exec,
    env: deps.env ?? process.env,
  });
  try {
    const result = await github.gh(['api', `repos/${config.target.repo}`, '--jq', '.permissions.push'], 'gh api');
    const answer = result.stdout.trim();
    return answer === 'true' ? pass(what) : fail(what, `push permission is ${JSON.stringify(answer.slice(0, 20))}`);
  } catch (error) {
    return fail(what, safeMessage(error));
  }
}

async function mcpCheck(deps: ReadyDeps, exec: Exec, tirionHome: string, token: string | undefined): Promise<Outcome> {
  const { config } = deps;
  const env = deps.env ?? process.env;
  const what = `Tirion's SonarQube server ${config.sonar.mcp.name}`;
  if (token === undefined) return fail(what, `needs ${config.sonar.tokenEnv}`);
  let stderr = '';
  const recording: Exec = async (command, args, opts) => {
    const result = await exec(command, args, opts);
    stderr = result.stderr;
    return result;
  };
  try {
    mkdirSync(tirionHome, { recursive: true });
    const first = await checkMcp({ config, tirionHome, env, sonarToken: token, exec });
    if (first.ok) return pass(what);
    const add = await exec(config.tirion.command, mcpAddArgs(config), {
      cwd: tirionHome,
      env: { ...baseEnv(env), TIRION_HOME: tirionHome },
      timeoutMs: config.tirion.timeoutSeconds * 1000,
      secrets: [token],
    });
    const second = await checkMcp({ config, tirionHome, env, sonarToken: token, exec: recording });
    if (second.ok) return pass(`${what} (registered now)`);
    const added = add.code === 0 ? 'registered' : `registering it exited ${add.code ?? 'by a signal'}`;
    const why = stderrHint(stderr, env.HOME) || stderrHint(add.stderr, env.HOME);
    return fail(what, `${added}, but the test exits ${second.exitCode ?? 'by a signal'}${why}`);
  } catch (error) {
    return fail(what, safeMessage(error));
  }
}

async function modelCheck(deps: ReadyDeps, exec: Exec, tirionHome: string, secrets: Secrets): Promise<Outcome> {
  const { config } = deps;
  const what = `Tirion's model ${config.models.tirion.provider}:${config.models.tirion.model} answers`;
  const { modelKey, sonarToken } = secrets;
  if (modelKey === undefined || sonarToken === undefined) return fail(what, 'needs both secrets');
  const folder = mkdtempSync(join(deps.tmpRoot ?? tmpdir(), 'lamplighter-ready-'));
  try {
    mkdirSync(tirionHome, { recursive: true });
    const result = await exec(config.tirion.command, tirionArgs(config, READY_PROMPT, folder, 'result-json'), {
      cwd: folder,
      env: tirionEnv(config, tirionHome, { modelKey, sonarToken }, deps.env ?? process.env),
      timeoutMs: (config.tirion.timeoutSeconds + config.tirion.killGraceSeconds) * 1000,
      secrets: [modelKey, sonarToken],
    });
    if (result.code === 0 && !result.timedOut) return pass(what);
    const how = result.timedOut ? 'timed out' : `tirion exited ${result.code ?? result.signal ?? 'unknown'}`;
    return fail(what, how + stderrHint(result.stderr, (deps.env ?? process.env).HOME));
  } catch (error) {
    return fail(what, safeMessage(error));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * `lamplighter ready`: checks one after another that everything a night needs answers, one line each. Returns 0 when
 * all pass, 2 when the configuration is not ready for a night, 1 otherwise. Prints no secret and no absolute path.
 */
export async function runReady(deps: ReadyDeps): Promise<number> {
  const { config } = deps;
  const exec = deps.exec ?? runCommand;
  const tirionHome = join(stateRoot(config), TIRION_FOLDER);
  const configured = configCheck(config);
  const { secrets, missing } = readSecrets(config, deps.env ?? process.env);
  const outcomes: Outcome[] = [configured, secretsCheck(config, missing)];
  const report = (outcome: Outcome): void => {
    deps.out(`${outcome.ok ? 'ok   ' : 'FAIL '} ${outcome.text}`);
  };
  for (const outcome of outcomes) report(outcome);
  const checks: Array<() => Promise<Outcome>> = [
    () => sonarCheck(deps, secrets.sonarToken),
    () => githubCheck(deps, exec, process.cwd()),
    () => mcpCheck(deps, exec, tirionHome, secrets.sonarToken),
    () => modelCheck(deps, exec, tirionHome, secrets),
  ];
  for (const check of checks) {
    const outcome = await check();
    outcomes.push(outcome);
    report(outcome);
  }
  if (!configured.ok) return EXIT_USAGE;
  return outcomes.every((o) => o.ok) ? EXIT_OK : EXIT_RESTART;
}
