import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stateRoot, type LamplighterConfig } from './config.js';
import type { CrewRecord } from './crew-lock.js';
import type { CrewResult } from './crew.js';
import type { DrillDeps, DrillSummary } from './drill.js';
import { JOURNAL_FILE } from './journal.js';

/** Where a command prints. */
export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

/** What the commands use; tests replace parts of it. */
export interface CliDeps {
  loadConfig: () => LamplighterConfig;
  runCrew: (config: LamplighterConfig, name: string) => Promise<CrewResult>;
  runDrills: (deps: DrillDeps) => Promise<DrillSummary>;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  kill: (pid: number, signal: 'SIGKILL') => void;
  alive: (record: CrewRecord) => boolean;
}

/** Wrong arguments, or a night that cannot be found. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export const EXIT_OK = 0;
export const EXIT_RESTART = 1;
export const EXIT_USAGE = 2;
const NIGHT_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

function latestNight(root: string): string {
  let best: { dir: string; mtime: number } | undefined;
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    names = [];
  }
  for (const name of names) {
    const file = join(root, name, JOURNAL_FILE);
    if (!existsSync(file)) continue;
    const mtime = statSync(file).mtimeMs;
    if (best === undefined || mtime > best.mtime) best = { dir: join(root, name), mtime };
  }
  if (best === undefined) throw new UsageError('no night with a run.jsonl in the state folder');
  return best.dir;
}

/**
 * The folder of a night: `arg` is a name below the state folder or a path to a folder with `run.jsonl`; left out, the
 * folder in the state root whose `run.jsonl` changed last. Throws `UsageError` when there is none.
 */
export function resolveNight(config: LamplighterConfig, arg?: string): string {
  const root = stateRoot(config);
  if (arg === undefined) return latestNight(root);
  const named = NIGHT_NAME.test(arg);
  if (named && existsSync(join(root, arg, JOURNAL_FILE))) return join(root, arg);
  const path = resolve(process.cwd(), arg);
  if (existsSync(join(path, JOURNAL_FILE))) return path;
  const what = named ? 'night '.concat(arg) : 'the given folder';
  throw new UsageError(`no run.jsonl for ${what}`);
}
