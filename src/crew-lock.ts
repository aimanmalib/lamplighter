import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, parseJson } from './json.js';

/** The crew process that writes a night's journal. */
export interface CrewRecord {
  pid: number;
  /** Field 22 of `/proc/<pid>/stat`: the process's start time in clock ticks after boot. */
  startTicks: number;
  startedAt: string;
}

/** Another crew process is alive for this night: two writers would break the chain. */
export class CrewLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrewLockError';
  }
}

export const CREW_FILE = 'crew.json';
export const PROC_ROOT = '/proc';
const GONE_STATES: ReadonlySet<string> = new Set(['Z', 'X', 'x']);

interface ProcStat {
  state: string;
  startTicks: number;
}

/** State and start ticks of a process, from `<procRoot>/<pid>/stat`; `undefined` when there is no such process. */
export function procStat(pid: number, procRoot: string = PROC_ROOT): ProcStat | undefined {
  if (!Number.isInteger(pid) || pid < 1) return undefined;
  let text: string;
  try {
    text = readFileSync(join(procRoot, String(pid), 'stat'), 'utf8');
  } catch {
    return undefined;
  }
  // The command name in parentheses may hold spaces and parentheses itself; the fields start after the last `)`.
  const fields = text.slice(text.lastIndexOf(')') + 1).trim().split(/\s+/);
  const state = fields[0];
  const startTicks = Number(fields[19]);
  if (state === undefined || !Number.isSafeInteger(startTicks)) return undefined;
  return { state, startTicks };
}

/** The recorded crew process, or `undefined` when `crew.json` is missing or malformed. */
export function readCrew(dir: string): CrewRecord | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, CREW_FILE), 'utf8');
  } catch {
    return undefined;
  }
  const value = parseJson(text);
  if (!isRecord(value)) return undefined;
  const { pid, startTicks, startedAt } = value;
  if (typeof pid !== 'number' || typeof startTicks !== 'number' || typeof startedAt !== 'string') return undefined;
  return { pid, startTicks, startedAt };
}

/** The recorded process runs: same pid, same start ticks (the pid was not reused), neither zombie nor dead. */
export function crewAlive(record: Pick<CrewRecord, 'pid' | 'startTicks'>, procRoot: string = PROC_ROOT): boolean {
  const stat = procStat(record.pid, procRoot);
  return stat !== undefined && stat.startTicks === record.startTicks && !GONE_STATES.has(stat.state);
}

export interface ClaimOptions {
  pid?: number;
  procRoot?: string;
  now?: () => Date;
}

/**
 * Records this process as the night's only crew, through a temporary file and a rename. Throws `CrewLockError` when
 * the recorded crew is still alive.
 */
export function claimCrew(dir: string, opts: ClaimOptions = {}): CrewRecord {
  const procRoot = opts.procRoot ?? PROC_ROOT;
  const pid = opts.pid ?? process.pid;
  mkdirSync(dir, { recursive: true });
  const current = readCrew(dir);
  if (current !== undefined && current.pid !== pid && crewAlive(current, procRoot)) {
    throw new CrewLockError(`another crew process (pid ${current.pid}) is running this night`);
  }
  const own = procStat(pid, procRoot);
  const record: CrewRecord = { pid, startTicks: own?.startTicks ?? 0, startedAt: (opts.now ?? (() => new Date()))().toISOString() };
  const temporary = join(dir, `.${CREW_FILE}.${pid}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(record)}\n`, 'utf8');
  renameSync(temporary, join(dir, CREW_FILE));
  return record;
}
