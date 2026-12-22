import { EXIT_OK, resolveNight, UsageError, type CliDeps, type CliIo } from './cli-shared.js';
import { inState, type LamplighterConfig } from './config.js';
import { runCommand } from './exec.js';
import { GitHub } from './github.js';
import { readSecret, SecretError } from './secrets.js';
import { SonarClient } from './sonar.js';
import type { RemoteDeps } from './verify-remote.js';
import { failed, formatVerdict, verifyNight } from './verify.js';

/** Exit code of `verify` when a check failed. */
export const EXIT_FAILED = 1;

export interface VerifyArgs {
  night: string;
  offline: boolean;
}

export interface VerifyDeps {
  loadConfig: () => LamplighterConfig;
  /** Builds the SonarQube and GitHub clients; defaults to the real ones. */
  remote?: (config: LamplighterConfig) => RemoteDeps;
}

/** `<night> [--offline]`; throws `UsageError` otherwise. */
export function parseVerifyArgs(args: readonly string[]): VerifyArgs {
  let offline = false;
  const rest: string[] = [];
  for (const arg of args) {
    if (arg === '--offline') offline = true;
    else if (arg.startsWith('--')) throw new UsageError(`unknown option ${arg}`);
    else rest.push(arg);
  }
  const [night] = rest;
  if (night === undefined || rest.length !== 1) throw new UsageError('verify needs exactly one night');
  return { night, offline };
}

/** The SonarQube token when there is one, else empty: a public project can be checked without one. */
export function optionalSonarToken(config: LamplighterConfig, env: Record<string, string | undefined> = process.env): string {
  try {
    return readSecret(config.sonar.tokenEnv, { env, file: inState(config, config.paths.secretsFile) });
  } catch (error) {
    if (error instanceof SecretError) return '';
    throw error;
  }
}

/** The real clients; they only read. */
export function remoteDeps(config: LamplighterConfig): RemoteDeps {
  const sonar = new SonarClient({
    host: config.sonar.host,
    project: config.target.sonarProject,
    token: optionalSonarToken(config),
    requestTimeoutMs: config.sonar.requestTimeoutSeconds * 1000,
    poll: config.sonar.poll,
  });
  const github = new GitHub({
    repo: config.target.repo,
    baseBranch: config.target.baseBranch,
    branchPrefix: config.github.branchPrefix,
    command: config.github.command,
    cwd: process.cwd(),
    timeoutMs: config.github.timeoutSeconds * 1000,
    exec: runCommand,
  });
  return { sonar, github };
}

/** Checks a night and prints one line per check; 0 without a failed check, 1 with one. */
export async function runVerify(args: readonly string[], io: CliIo, deps: VerifyDeps): Promise<number> {
  const { night, offline } = parseVerifyArgs(args);
  const config = deps.loadConfig();
  const dir = resolveNight(config, night);
  const remote = offline ? undefined : (deps.remote ?? remoteDeps)(config);
  const verdict = await verifyNight(dir, config, remote);
  for (const line of formatVerdict(verdict)) io.out(line);
  return failed(verdict) ? EXIT_FAILED : EXIT_OK;
}

/** The `verify` command of the CLI. */
export function verifyCommand(args: readonly string[], io: CliIo, deps: CliDeps): Promise<number> {
  return runVerify(args, io, { loadConfig: deps.loadConfig });
}
