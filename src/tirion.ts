import { createHash } from 'node:crypto';
import {
  CommandSubagentRunner,
  createShellSubagentProfile,
  LocalSandbox,
  type SubagentRunInput,
  type SubagentRunResult,
} from '@future-agi/omega-core';
import type { LamplighterConfig } from './config.js';
import { baseEnv, type Exec } from './exec.js';
import type { Journal } from './journal.js';
import { parseTirionStream, type TirionStream } from './tirion-stream.js';

export type RunnerResult = Pick<SubagentRunResult, 'exitCode' | 'stdout' | 'timedOut' | 'cancelled'>;

/** The one method of `CommandSubagentRunner` the Fixer uses; tests pass a fake. */
export interface SubagentRunnerLike {
  run(input: SubagentRunInput): Promise<RunnerResult>;
}

export interface TirionFixerOptions {
  config: LamplighterConfig;
  /** Absolute `TIRION_HOME` under the state folder. */
  tirionHome: string;
  /** Source of `PATH`, `HOME` and `LANG`; nothing else is passed on. */
  env?: Record<string, string | undefined>;
  secrets: { modelKey: string; sonarToken: string };
  journal: Pick<Journal, 'append'>;
  runner?: SubagentRunnerLike;
  now?: () => Date;
}

export interface TirionRunInput {
  label: string;
  brief: string;
  /** Absolute worktree path; it never reaches the journal. */
  worktree: string;
  /** The worktree relative to the run folder, for the journal. */
  relativeWorktree: string;
}

export interface TirionResult {
  ok: boolean;
  needsYou: boolean;
  reason?: string;
  sessionId?: string;
  attempts: number;
  costUsdMicros: number;
  toolErrors: number;
  sonarqube: string;
  finalText: string;
}

interface Attempt {
  result?: RunnerResult;
  stream?: TirionStream;
}

const ACTOR = 'fixer';
const MAX_ATTEMPTS = 2;
export const NOT_REPORTED = 'not reported';

export const REFUSAL_MESSAGE =
  'Nobody is here to approve this, so it was refused. Read and write with your file tools, run only the command you were given, exactly as written, and carry on.';

/** Ends the quoted word, adds an escaped `'`, opens a new quoted word. */
const QUOTE_ESCAPE = String.raw`'\''`;

/** Quotes `text` as one single-quoted `/bin/sh` word. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", QUOTE_ESCAPE)}'`;
}

/** A `--hooks-config` document whose `PermissionRequest` hook denies every request with `message`. */
export function denyHooks(message: string = REFUSAL_MESSAGE): string {
  const decision = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } };
  const command = `printf %s ${shellQuote(JSON.stringify(decision))}`;
  return JSON.stringify({ hooks: { PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command }] }] } });
}

/** Arguments of `tirion mcp add` that register Sonar's MCP server read-only (ADR 0008). */
export function mcpAddArgs(config: LamplighterConfig): string[] {
  const { mcp, tokenEnv, organization } = config.sonar;
  return [
    'mcp', 'add', mcp.name, '--user',
    '--transport', 'http',
    '--url', mcp.url,
    '--bearer-token-env-var', tokenEnv,
    '--http-header', `SONARQUBE_ORG=${organization}`,
    '--http-header', `SONARQUBE_READ_ONLY=${String(mcp.readOnly)}`,
    '--permission-default', 'allow',
  ];
}

/** The argument list of one headless run; the prompt is the only free text and goes in `--prompt`. */
export function tirionArgs(config: LamplighterConfig, prompt: string, cwd: string, format = 'jsonl'): string[] {
  const { tirion, models } = config;
  return [
    '--prompt', prompt,
    '--cd', cwd,
    '--format', format,
    '--timeout', String(tirion.timeoutSeconds),
    '--prompt-permission-mode', tirion.permissionMode,
    '--hooks-config', denyHooks(),
    '--build-provider-profile', models.tirion.provider,
    '--build-base-model', models.tirion.model,
  ];
}

/** The whole environment of a headless run: `PATH`, `HOME`, `LANG`, `TIRION_HOME` and both secrets. */
export function tirionEnv(
  config: LamplighterConfig,
  tirionHome: string,
  secrets: { modelKey: string; sonarToken: string },
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  return {
    ...baseEnv(env),
    TIRION_HOME: tirionHome,
    [config.models.tirion.keyEnv]: secrets.modelKey,
    [config.sonar.tokenEnv]: secrets.sonarToken,
  };
}

/** Runs `tirion mcp test <name>` with the SonarQube token set for the child only. */
export async function checkMcp(opts: {
  config: LamplighterConfig;
  tirionHome: string;
  env?: Record<string, string | undefined>;
  sonarToken: string;
  exec: Exec;
}): Promise<{ ok: boolean; exitCode: number | null }> {
  const { config, tirionHome, sonarToken } = opts;
  const result = await opts.exec(config.tirion.command, ['mcp', 'test', config.sonar.mcp.name], {
    cwd: tirionHome,
    env: { ...baseEnv(opts.env), TIRION_HOME: tirionHome, [config.sonar.tokenEnv]: sonarToken },
    timeoutMs: config.tirion.timeoutSeconds * 1000,
    secrets: [sonarToken],
  });
  return { ok: result.code === 0 && !result.timedOut, exitCode: result.code };
}

/** Why a finished attempt is not a success, or `undefined` when it is one (ADR 0002). */
export function failureReason(attempt: Attempt): string | undefined {
  const { result, stream } = attempt;
  if (result === undefined) return 'tirion could not be run';
  if (result.timedOut) return 'tirion timed out';
  if (result.cancelled) return 'tirion was cancelled';
  if (result.exitCode !== 0) return `tirion exited ${result.exitCode}`;
  if (stream?.outcome !== 'completed') return `tirion did not finish (outcome ${stream?.outcome ?? 'missing'})`;
  if (stream.sessionId === undefined) return 'tirion reported no session id';
  return undefined;
}

export class TirionFixer {
  private readonly opts: TirionFixerOptions;
  private readonly runner: SubagentRunnerLike;
  private readonly now: () => Date;

  constructor(opts: TirionFixerOptions) {
    this.opts = opts;
    this.runner = opts.runner ?? new CommandSubagentRunner();
    this.now = opts.now ?? (() => new Date());
  }

  /** The argument list; the brief is the only free text and goes in `--prompt`. */
  args(brief: string, worktree: string): string[] {
    return tirionArgs(this.opts.config, brief, worktree);
  }

  /** The child's whole environment. */
  childEnv(): Record<string, string> {
    const { config, tirionHome, secrets } = this.opts;
    return tirionEnv(config, tirionHome, secrets, this.opts.env ?? process.env);
  }

  private timeoutMs(): number {
    const { tirion } = this.opts.config;
    return (tirion.timeoutSeconds + tirion.killGraceSeconds) * 1000;
  }

  private async attempt(input: TirionRunInput): Promise<Attempt> {
    const timeoutMs = this.timeoutMs();
    const profile = createShellSubagentProfile({
      id: 'tirion-fixer',
      name: 'Tirion fixer',
      runtime: 'code-agent',
      command: this.opts.config.tirion.command,
      args: this.args(input.brief, input.worktree),
      env: this.childEnv(),
      timeoutMs,
    });
    const sandbox = new LocalSandbox({ mode: 'local', root: input.worktree, inheritEnv: false, timeoutMs });
    try {
      const result = await this.runner.run({
        task: input.label,
        profile,
        sandbox,
        stdin: '',
        traceValueFree: true,
        parent: { agentId: ACTOR },
        timeoutMs,
      });
      return { result, stream: parseTirionStream(result.stdout) };
    } catch {
      return {};
    } finally {
      await sandbox.dispose();
    }
  }

  private sonarState(stream: TirionStream | undefined): string {
    return stream?.mcp[this.opts.config.sonar.mcp.name] ?? NOT_REPORTED;
  }

  private journalFinished(input: TirionRunInput, n: number, attempt: Attempt, durationMs: number): void {
    const { result, stream } = attempt;
    this.opts.journal.append(ACTOR, 'tirion.finished', {
      label: input.label,
      attempt: n,
      sessionId: stream?.sessionId ?? null,
      model: stream?.model ?? null,
      exitCode: result?.exitCode ?? null,
      outcome: stream?.outcome ?? null,
      usage: stream?.usage ?? null,
      costUsdMicros: stream?.usage?.costUsdMicros ?? null,
      toolCalls: stream?.tools.calls ?? null,
      toolErrors: stream?.tools.errors ?? null,
      sonarqube: this.sonarState(stream),
      durationMs,
      briefSha256: createHash('sha256').update(input.brief, 'utf8').digest('hex'),
    });
  }

  private retryable(attempt: Attempt): boolean {
    const { result } = attempt;
    if (result === undefined || result.timedOut || result.cancelled) return false;
    return this.opts.config.tirion.retryExitCodes.includes(result.exitCode);
  }

  /** Runs Tirion on one brief; an exit code in `retryExitCodes` is tried once more. */
  async run(input: TirionRunInput): Promise<TirionResult> {
    let costUsdMicros = 0;
    for (let n = 1; ; n++) {
      this.opts.journal.append(ACTOR, 'tirion.started', { label: input.label, attempt: n, worktree: input.relativeWorktree });
      const started = this.now().getTime();
      const attempt = await this.attempt(input);
      this.journalFinished(input, n, attempt, Math.max(0, this.now().getTime() - started));
      costUsdMicros += attempt.stream?.usage?.costUsdMicros ?? 0;
      const reason = failureReason(attempt);
      if (reason !== undefined && n < MAX_ATTEMPTS && this.retryable(attempt)) continue;
      return this.result(attempt, n, costUsdMicros, reason);
    }
  }

  private result(attempt: Attempt, attempts: number, costUsdMicros: number, reason: string | undefined): TirionResult {
    const { stream } = attempt;
    const out: TirionResult = {
      ok: reason === undefined,
      needsYou: reason !== undefined,
      attempts,
      costUsdMicros,
      toolErrors: stream?.tools.errors ?? 0,
      sonarqube: this.sonarState(stream),
      finalText: stream?.finalText ?? '',
    };
    if (reason !== undefined) out.reason = attempts > 1 ? `${reason} (after ${attempts} attempts)` : reason;
    if (stream?.sessionId !== undefined) out.sessionId = stream.sessionId;
    return out;
  }
}
