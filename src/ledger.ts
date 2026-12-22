import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LamplighterConfig } from './config.js';
import { runCommand, type Exec } from './exec.js';
import { isRecord, parseJson, recordField } from './json.js';
import { inPool } from './pool.js';

export interface LedgerOptions {
  /** A folder inside the git repository. */
  cwd: string;
  config: Pick<LamplighterConfig, 'ledger' | 'github'>;
  out(line: string): void;
  /** Environment the git calls start from; every `GIT_*` variable is removed. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  exec?: Exec;
}

interface Commit {
  subject: string;
  session?: string;
}

interface GroupCount {
  lines: number;
  tirion: number;
}

export interface SessionFile {
  file: string;
  session: string;
  outcome: string;
  calls: number | null;
  usdMicros: number | null;
}

export const EXIT_LEDGER_SHALLOW = 2;
const SOURCE_DIR = 'src/';
const GROUPS = ['src/agents/', 'src/'] as const;
const RESULTS_DIR = join('build', 'tirion');
const BLAME_AT_ONCE = 4;
const SESSION_LINE = /^Tirion-Session:[ \t]*(sess_[A-Za-z0-9_-]+)[ \t]*$/m;
const BLAME_HEADER = /^([0-9a-f]{40}) \d+ \d+/;
const RECORD_END = '\u001e';
const FIELD_END = '\u001f';

/** `env` without any `GIT_*` variable, so no outer repository or index leaks into the git calls. */
export function gitEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !key.startsWith('GIT_')) out[key] = value;
  }
  return out;
}

type Git = (args: readonly string[]) => Promise<string>;

function gitRunner(opts: LedgerOptions, cwd: string): Git {
  const exec = opts.exec ?? runCommand;
  const env = gitEnv(opts.env ?? process.env);
  const timeoutMs = opts.config.github.timeoutSeconds * 1000;
  return async (args) => {
    const result = await exec('git', args, { cwd, env, timeoutMs });
    if (result.code !== 0) throw new Error(`git ${args[0] ?? ''} failed: ${result.stderr.trim().split('\n').at(-1) ?? ''}`);
    return result.stdout;
  };
}

/** The session a commit message names on a line of its own, anywhere in the message; `undefined` for none or empty. */
export function sessionOf(message: string): string | undefined {
  return SESSION_LINE.exec(message)?.[1];
}

/** Every commit reachable from HEAD, with its subject and session. */
async function commits(git: Git): Promise<Map<string, Commit>> {
  const text = await git(['log', `--format=%H${FIELD_END}%s${FIELD_END}%B${RECORD_END}`, 'HEAD']);
  const out = new Map<string, Commit>();
  for (const record of text.split(RECORD_END)) {
    const [sha, subject, body] = record.trim().split(FIELD_END);
    if (sha === undefined || subject === undefined) continue;
    const session = sessionOf(body ?? '');
    out.set(sha, session === undefined ? { subject } : { subject, session });
  }
  return out;
}

/** Lines per commit of one file at HEAD, from `git blame --line-porcelain`. */
export function blameCounts(porcelain: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of porcelain.split('\n')) {
    const sha = BLAME_HEADER.exec(line)?.[1];
    if (sha !== undefined) counts.set(sha, (counts.get(sha) ?? 0) + 1);
  }
  return counts;
}

function groupOf(file: string): string {
  return GROUPS.find((group) => file.startsWith(group)) ?? SOURCE_DIR;
}

/** One decimal, rounded down: 82.29 % is 82.2 %. */
export function shareText(part: number, whole: number): string {
  if (whole === 0) return '0.0 %';
  return `${(Math.floor((part * 1000) / whole) / 10).toFixed(1)} %`;
}

function numberAt(record: unknown, path: readonly string[]): number | null {
  let value: unknown = record;
  for (const key of path) value = isRecord(value) ? value[key] : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The session result files in `dir`; `broken` names those that do not parse or name no session. */
export function readSessionFiles(dir: string): { sessions: SessionFile[]; broken: string[] } {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json') && !name.endsWith('.session-requests.json'));
  } catch {
    names = [];
  }
  const sessions: SessionFile[] = [];
  const broken: string[] = [];
  for (const file of names.sort((a, b) => a.localeCompare(b))) {
    const value = parseJson(readFileSync(join(dir, file), 'utf8'));
    const session = isRecord(value) ? value.session_id : undefined;
    if (!isRecord(value) || typeof session !== 'string' || session === '') {
      broken.push(file);
      continue;
    }
    const status = recordField(value, 'outcome')?.status;
    const outcome = typeof status === 'string' ? status : 'unknown';
    sessions.push({ file, session, outcome, calls: numberAt(value, ['tools', 'calls']), usdMicros: numberAt(value, ['usage', 'session', 'estimated_usd_micros']) });
  }
  return { sessions, broken };
}

function usd(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

interface Tally {
  groups: Map<string, GroupCount>;
  /** Lines below src/ per commit without a session. */
  without: Map<string, number>;
}

function tally(files: readonly string[], blames: ReadonlyArray<Map<string, number>>, history: Map<string, Commit>): Tally {
  const out: Tally = { groups: new Map(GROUPS.map((g) => [g, { lines: 0, tirion: 0 }])), without: new Map() };
  for (const [i, file] of files.entries()) {
    const group = out.groups.get(groupOf(file))!;
    for (const [sha, lines] of blames[i] ?? new Map<string, number>()) {
      group.lines += lines;
      if (history.get(sha)?.session === undefined) out.without.set(sha, (out.without.get(sha) ?? 0) + lines);
      else group.tirion += lines;
    }
  }
  return out;
}

function shareLines(t: Tally): { lines: string[]; tirion: number; total: number } {
  const lines: string[] = [];
  let tirion = 0;
  let total = 0;
  for (const group of [...GROUPS].reverse()) {
    const count = t.groups.get(group)!;
    tirion += count.tirion;
    total += count.lines;
    lines.push(`${group.padEnd(12)} ${count.tirion} of ${count.lines} lines by Tirion, ${shareText(count.tirion, count.lines)}`);
  }
  return { lines, tirion, total };
}

function sessionLines(out: (line: string) => void, sessions: readonly SessionFile[], broken: readonly string[]): void {
  out(`sessions (${sessions.length}):`);
  let micros = 0;
  for (const s of sessions) {
    micros += s.usdMicros ?? 0;
    const cost = s.usdMicros === null ? 'cost unknown' : usd(s.usdMicros);
    out(`  ${s.session}  ${s.file.slice(0, -'.json'.length)}  ${s.outcome}, ${s.calls ?? '?'} tool calls, ${cost}`);
  }
  out(`total cost of the sessions: ${usd(micros)}`);
  for (const file of broken) out(`result file without a readable session: ${file}`);
}

/** `ledger`: how much of `src/` Tirion wrote, from git blame at HEAD. 0 at or above the threshold with every session's file. */
export async function ledgerCommand(opts: LedgerOptions): Promise<number> {
  const { out } = opts;
  const top = (await gitRunner(opts, opts.cwd)(['rev-parse', '--show-toplevel'])).trim();
  const git = gitRunner(opts, top);
  if ((await git(['rev-parse', '--is-shallow-repository'])).trim() === 'true') {
    out('this is a shallow clone: the history is incomplete, so the ledger cannot be counted (run git fetch --unshallow)');
    return EXIT_LEDGER_SHALLOW;
  }
  const files = (await git(['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', SOURCE_DIR])).split('\0').filter((f) => f !== '');
  const history = await commits(git);
  const blames = await inPool(
    files.map((file) => async () => blameCounts(await git(['blame', '--line-porcelain', 'HEAD', '--', file]))),
    BLAME_AT_ONCE,
  );
  const t = tally(files, blames, history);
  const shares = shareLines(t);
  out(`lines below ${SOURCE_DIR} at HEAD written in a Tirion session (git blame, commit trailer Tirion-Session):`);
  for (const line of shares.lines) out(line);
  const min = opts.config.ledger.minTirionShare;
  out(`total: ${shares.tirion} of ${shares.total} lines, Tirion share ${shareText(shares.tirion, shares.total)} (needs ${(min * 100).toFixed(1)} %)`);
  out('A squashed commit counts as a whole; hand edits are listed in docs/BUILD-LEDGER.md.');
  out(`commits without a session (${t.without.size}):`);
  for (const [sha, lines] of t.without) out(`  ${sha.slice(0, 10)}  ${history.get(sha)?.subject ?? '?'} (${lines} lines)`);
  const { sessions, broken } = readSessionFiles(join(top, RESULTS_DIR));
  sessionLines(out, sessions, broken);
  const known = new Set(sessions.map((s) => s.session));
  const named = new Set([...history.values()].map((c) => c.session).filter((s): s is string => s !== undefined));
  const missing = [...named].filter((s) => !known.has(s));
  for (const session of missing) out(`session named in a commit without a result file: ${session}`);
  const enough = shares.total > 0 && shares.tirion / shares.total >= min;
  out(enough && missing.length === 0 ? 'ledger passed' : 'ledger failed');
  return enough && missing.length === 0 ? 0 : 1;
}
