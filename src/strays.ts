import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** Stray processes could not be looked for or stopped. The message never holds a path. */
export class StrayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StrayError';
  }
}

export interface StrayOptions {
  /** Where the process table is mounted; `/proc` by default. */
  procRoot?: string;
  /** Sends SIGKILL to `pid`; `process.kill` by default. */
  kill?: (pid: number) => void;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_SCANS = 20;
const SCAN_PAUSE_MS = 100;
/** Process states that no longer run code: zombie and dead. */
const FINISHED_STATES: ReadonlySet<string> = new Set(['Z', 'X', 'x']);

interface ProcStat {
  state: string;
  ppid: number;
}

/** State and parent of `pid`, or `undefined` when the process is gone. */
function readStat(procRoot: string, pid: number): ProcStat | undefined {
  let text: string;
  try {
    text = readFileSync(join(procRoot, String(pid), 'stat'), 'utf8');
  } catch {
    return undefined;
  }
  // The command name in parentheses may hold spaces and parentheses; the fields after the last ')' do not.
  const fields = text.slice(text.lastIndexOf(')') + 1).trim().split(/\s+/);
  const ppid = Number(fields[1]);
  return { state: fields[0] ?? '', ppid: Number.isInteger(ppid) ? ppid : 0 };
}

/** This process and every ancestor of it. */
function protectedPids(procRoot: string): Set<number> {
  const out = new Set<number>();
  let pid = process.pid;
  while (pid > 0 && !out.has(pid)) {
    out.add(pid);
    pid = readStat(procRoot, pid)?.ppid ?? 0;
  }
  return out;
}

function realDir(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

function isAtOrBelow(path: string, dir: string): boolean {
  if (path === dir) return true;
  const prefix = dir.endsWith(sep) ? dir : dir + sep;
  return path.startsWith(prefix);
}

function cwdOf(procRoot: string, pid: number): string | undefined {
  try {
    return readlinkSync(join(procRoot, String(pid), 'cwd'));
  } catch {
    return undefined;
  }
}

/** Live processes, other than the protected ones, whose working directory is `dir` or below it. */
function findStrays(procRoot: string, dir: string, skip: ReadonlySet<number>): number[] {
  const out: number[] = [];
  for (const name of readdirSync(procRoot)) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (skip.has(pid)) continue;
    const cwd = cwdOf(procRoot, pid);
    if (cwd === undefined || !isAtOrBelow(cwd, dir)) continue;
    const stat = readStat(procRoot, pid);
    if (stat === undefined || FINISHED_STATES.has(stat.state)) continue;
    out.push(pid);
  }
  return out;
}

function defaultKill(pid: number): void {
  process.kill(pid, 'SIGKILL');
}

function killQuietly(kill: (pid: number) => void, pid: number): void {
  try {
    kill(pid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw new StrayError(`cannot stop stray process ${pid} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  }
}

/**
 * Sends SIGKILL to every process working in `dir` or below it, except this process and its ancestors, until a
 * scan finds none. Returns how many processes were killed; throws when some survive `MAX_SCANS` scans.
 */
export async function stopStrays(dir: string, options: StrayOptions = {}): Promise<number> {
  const procRoot = options.procRoot ?? '/proc';
  if (!existsSync(procRoot)) throw new StrayError('cannot look for stray processes: no /proc');
  const kill = options.kill ?? defaultKill;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const target = realDir(dir);
  const skip = protectedPids(procRoot);
  const killed = new Set<number>();
  let remaining: number[] = [];
  for (let scan = 1; scan <= MAX_SCANS; scan++) {
    remaining = findStrays(procRoot, target, skip);
    if (remaining.length === 0) return killed.size;
    if (scan === MAX_SCANS) break;
    for (const pid of remaining) {
      killQuietly(kill, pid);
      killed.add(pid);
    }
    await sleep(SCAN_PAUSE_MS);
  }
  throw new StrayError(`${remaining.length} stray process(es) still running in the workspace after ${MAX_SCANS} scans`);
}
