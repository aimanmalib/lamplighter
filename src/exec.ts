import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { redact } from './secrets.js';

export interface ExecOptions {
  cwd: string;
  /** The child's complete environment; nothing is inherited. */
  env: Record<string, string>;
  timeoutMs: number;
  /** Values replaced by `***` in stdout and stderr. */
  secrets?: readonly string[];
}

export interface ExecResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** A command could not be started. */
export class ExecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecError';
  }
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
}

/**
 * Runs `command` with `args` (never through a shell) in its own process group. On timeout the whole
 * group is killed and the child's output pipes are destroyed, so a grandchild that left the group and
 * still holds them cannot keep the promise pending. Output is redacted before it is returned.
 */
export function runCommand(command: string, args: readonly string[], opts: ExecOptions): Promise<ExecResult> {
  return new Promise((resolvePromise, reject) => {
    const program = basename(command);
    const child = spawn(command, [...args], {
      cwd: opts.cwd,
      env: { ...opts.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      shell: false,
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
      child.stdout.destroy();
      child.stderr.destroy();
      // `close` waits for every holder of the pipes; destroying our ends lets it follow the exit.
    }, opts.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(new ExecError(`cannot start ${program} (${error.code ?? 'error'})`));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const secrets = opts.secrets ?? [];
      resolvePromise({
        code,
        signal,
        stdout: redact(Buffer.concat(out).toString('utf8'), secrets),
        stderr: redact(Buffer.concat(err).toString('utf8'), secrets),
        timedOut,
      });
    });
  });
}

export type Exec = typeof runCommand;

/** Only `PATH`, `HOME` and `LANG` from `env`, when set. */
export function baseEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['PATH', 'HOME', 'LANG']) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** The last `count` non-empty lines of `text`. */
export function lastLines(text: string, count: number): string {
  return text
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim() !== '')
    .slice(-count)
    .join('\n');
}
