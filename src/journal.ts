import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  truncateSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface JournalEntry {
  t: string;
  seq: number;
  actor: string;
  event: string;
  data: JsonObject;
  prev: string;
  hash: string;
}

export type EffectState =
  | { state: 'none' }
  | { state: 'started'; startedSeq: number }
  | { state: 'done'; result: JsonValue };

export interface OnceHandlers<T> {
  act: () => Promise<T> | T;
  reconcile: () => Promise<T | undefined> | T | undefined;
}

export interface VerifyResult {
  ok: boolean;
  lines: number;
  rootHash: string;
  firstBadSeq?: number;
  reason?: string;
}

export class JournalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalError';
  }
}

export const JOURNAL_FILE = 'run.jsonl';
export const LOG_FILE = 'run.log';
export const TORN_FILE = 'run.jsonl.torn';
export const ZERO_HASH = '0'.repeat(64);
const KEYS = ['t', 'seq', 'actor', 'event', 'data', 'prev', 'hash'] as const;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Orders strings by UTF-16 code units (the default `sort()` order). Not `localeCompare`: its result
 * depends on the runtime locale and ICU data, and this order feeds every journal hash.
 */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** JSON with object keys sorted recursively and no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    // JSON.stringify returns undefined (never null) for undefined, functions and symbols.
    return (JSON.stringify(value) as string | undefined) ?? 'null';
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(obj).sort(compareCodeUnits)) {
    if (obj[key] === undefined || typeof obj[key] === 'function') continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(obj[key])}`);
  }
  return `{${parts.join(',')}}`;
}

/** Lowercase hex SHA-256 of the canonical JSON of `{t, seq, actor, event, data, prev}`. */
export function lineHash(entry: Omit<JournalEntry, 'hash'> | JournalEntry): string {
  const { t, seq, actor, event, data, prev } = entry;
  return createHash('sha256').update(canonicalJson({ t, seq, actor, event, data, prev }), 'utf8').digest('hex');
}

const ABSOLUTE = /^(\/|~\/|[A-Za-z]:\\)/;
const WEB_URL = /^https?:\/\//i;

/** Returns the first string (value or key) inside `value` that looks like an absolute host path. */
export function findAbsolutePath(value: unknown): string | undefined {
  if (typeof value === 'string') return looksAbsolute(value) ? value : undefined;
  if (Array.isArray(value)) return firstAbsolute(value);
  if (value !== null && typeof value === 'object') return firstAbsolute(Object.entries(value).flat());
  return undefined;
}

function looksAbsolute(text: string): boolean {
  if (ABSOLUTE.test(text)) return true;
  return !WEB_URL.test(text) && (text.includes('/home/') || text.includes('/Users/'));
}

/** First hit in `items`, in order; an object's entries are flattened to key, value, key, value. */
function firstAbsolute(items: readonly unknown[]): string | undefined {
  for (const item of items) {
    const found = findAbsolutePath(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** POSIX path of `p` relative to `root`; throws when `p` lies outside `root`. */
export function toRelative(root: string, p: string): string {
  const base = resolve(root);
  const rel = relative(base, resolve(base, p));
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new JournalError('path is outside the root folder');
  }
  return rel === '' ? '.' : rel.split(sep).join('/');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Parses and checks one line against the expected seq and prev; returns the entry or a reason. */
export function checkLine(line: string, seq: number, prev: string): JournalEntry | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return 'line does not parse';
  }
  if (!isPlainObject(parsed)) return 'line is not an object';
  if (Object.keys(parsed).join(',') !== KEYS.join(',')) return 'keys are not exactly t,seq,actor,event,data,prev,hash';
  const e = parsed as unknown as JournalEntry;
  if (typeof e.t !== 'string' || !ISO_UTC.test(e.t)) return 't is not an ISO-8601 UTC time with milliseconds';
  if (e.seq !== seq) return `seq is ${JSON.stringify(e.seq)}, expected ${seq}`;
  if (typeof e.actor !== 'string' || typeof e.event !== 'string') return 'actor and event must be strings';
  if (!isPlainObject(e.data)) return 'data is not an object';
  if (e.prev !== prev) return 'prev does not match the previous hash';
  if (typeof e.hash !== 'string' || !HEX64.test(e.hash) || e.hash !== lineHash(e)) return 'hash does not recompute';
  return e;
}

/** Splits complete lines; the text after the last newline is returned as `rest`. */
function splitLines(text: string): { lines: string[]; rest: string } {
  const parts = text.split('\n');
  const rest = parts.pop() ?? '';
  return { lines: parts, rest };
}

/** Read-only chain check of a run.jsonl file. */
export function verifyChain(file: string): VerifyResult {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { ok: false, lines: 0, rootHash: ZERO_HASH, firstBadSeq: 0, reason: 'file cannot be read' };
  }
  const { lines, rest } = splitLines(text);
  let prev = ZERO_HASH;
  for (let i = 0; i < lines.length; i++) {
    const result = checkLine(lines[i]!, i, prev);
    if (typeof result === 'string') return { ok: false, lines: lines.length, rootHash: prev, firstBadSeq: i, reason: result };
    prev = result.hash;
  }
  if (rest !== '') {
    return { ok: false, lines: lines.length + 1, rootHash: prev, firstBadSeq: lines.length, reason: 'last line has no newline' };
  }
  return { ok: true, lines: lines.length, rootHash: prev };
}

function appendDurably(file: string, text: string): void {
  const fd = openSync(file, 'a');
  try {
    appendFileSync(fd, text, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function toJson(value: unknown, what: string): JsonValue {
  if (value === undefined) return null;
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch (err) {
    throw new JournalError(`${what} is not JSON-serialisable: ${(err as Error).message}`);
  }
  return text === undefined ? null : (JSON.parse(text) as JsonValue);
}

export interface JournalOptions {
  now?: () => Date;
  timeZone?: string;
}

export class Journal {
  readonly dir: string;
  readonly file: string;
  readonly logFile: string;
  private readonly now: () => Date;
  private readonly clock: Intl.DateTimeFormat;
  private readonly list: JournalEntry[];

  private constructor(dir: string, entries: JournalEntry[], opts: JournalOptions) {
    this.dir = dir;
    this.file = join(dir, JOURNAL_FILE);
    this.logFile = join(dir, LOG_FILE);
    this.now = opts.now ?? (() => new Date());
    this.clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: opts.timeZone ?? 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    this.list = entries;
  }

  /** Opens (creating if needed) the journal in `dir`, replaying and verifying `run.jsonl`. */
  static open(dir: string, opts: JournalOptions = {}): Journal {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, JOURNAL_FILE);
    let tornBytes = 0;
    let text = '';
    if (existsSync(file)) {
      const buf = readFileSync(file);
      const lastNewline = buf.lastIndexOf(0x0a);
      const keep = lastNewline + 1;
      if (keep < buf.length) {
        const fragment = buf.subarray(keep);
        appendDurably(join(dir, TORN_FILE), fragment.toString('utf8'));
        truncateSync(file, keep);
        tornBytes = fragment.length;
      }
      text = buf.subarray(0, keep).toString('utf8');
    }
    const entries: JournalEntry[] = [];
    let prev = ZERO_HASH;
    for (const [i, line] of splitLines(text).lines.entries()) {
      const result = checkLine(line, i, prev);
      if (typeof result === 'string') throw new JournalError(`broken chain at seq ${i}: ${result}`);
      entries.push(result);
      prev = result.hash;
    }
    const journal = new Journal(dir, entries, opts);
    if (tornBytes > 0) journal.append('journal', 'journal.recovered', { tornBytes });
    return journal;
  }

  /** Appends one entry durably (append + fsync) and returns it. */
  append(actor: string, event: string, data: Record<string, unknown> = {}): JournalEntry {
    if (!isPlainObject(data)) throw new JournalError('data must be a JSON object');
    const plain = toJson(data, 'data') as JsonObject;
    const found = findAbsolutePath(plain);
    if (found !== undefined) throw new JournalError(`data contains an absolute path: ${found}`);
    const body = { t: this.now().toISOString(), seq: this.list.length, actor, event, data: plain, prev: this.head() };
    const entry: JournalEntry = { ...body, hash: lineHash(body) };
    appendDurably(this.file, `${JSON.stringify(entry)}\n`);
    this.list.push(entry);
    return entry;
  }

  /** Appends a human line `HH:MM actor: message` to run.log. */
  logLine(actor: string, message: string): string {
    const found = findAbsolutePath(message);
    if (found !== undefined) throw new JournalError(`message contains an absolute path: ${found}`);
    const parts = this.clock.formatToParts(this.now());
    const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
    const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
    const line = `${hh}:${mm} ${actor}: ${message.replace(/\r?\n/g, ' ')}`;
    appendDurably(this.logFile, `${line}\n`);
    return line;
  }

  entries(): JournalEntry[] {
    return this.list.map((e) => structuredClone(e));
  }

  head(): string {
    return this.list.at(-1)?.hash ?? ZERO_HASH;
  }

  /** State of an idempotent side effect, from its effect.* events. A failed effect counts as started. */
  effectState(key: string): EffectState {
    let state: EffectState = { state: 'none' };
    for (const e of this.list) {
      if (e.data.key !== key) continue;
      if (e.event === 'effect.started') state = { state: 'started', startedSeq: e.seq };
      else if (e.event === 'effect.done') state = { state: 'done', result: e.data.result ?? null };
    }
    return state;
  }

  /**
   * Runs a side effect at most once per key, across crashes. `reconcile` is asked first whenever an
   * earlier attempt started but did not record completion.
   */
  async once<T>(
    actor: string,
    key: string,
    { act, reconcile }: OnceHandlers<T>,
  ): Promise<{ result: T; repeated: false; reused: boolean }> {
    const state = this.effectState(key);
    if (state.state === 'done') return { result: state.result as T, repeated: false, reused: true };
    if (state.state === 'started') {
      const found = await reconcile();
      if (found !== undefined) {
        this.append(actor, 'effect.done', { key, result: toJson(found, 'result'), reconciled: true });
        return { result: found, repeated: false, reused: true };
      }
    }
    this.append(actor, 'effect.started', { key });
    let result: T;
    try {
      result = await act();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const error = findAbsolutePath(message) === undefined ? message : '(message withheld: contains an absolute path)';
      this.append(actor, 'effect.failed', { key, error });
      throw err;
    }
    this.append(actor, 'effect.done', { key, result: toJson(result, 'result') });
    return { result, repeated: false, reused: false };
  }
}

export function effectKey(issueKey: string, baseSha: string, step: string): string {
  return `${issueKey}@${baseSha}#${step}`;
}
