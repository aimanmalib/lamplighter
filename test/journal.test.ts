import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  compareCodeUnits,
  effectKey,
  findAbsolutePath,
  Journal,
  JournalError,
  lineHash,
  toRelative,
  verifyChain,
  ZERO_HASH,
} from '../src/journal.js';

let dir: string;
let file: string;

function clock(start = '2026-12-22T19:12:00.000Z'): () => Date {
  let ms = Date.parse(start);
  return () => new Date((ms += 1000));
}

function lines(): string[] {
  return readFileSync(file, 'utf8').split('\n').filter((l) => l !== '');
}

function writeLines(ls: string[]): void {
  writeFileSync(file, ls.map((l) => `${l}\n`).join(''));
}

/** Sets `prev` and recomputes `hash`, so the line is self-consistent; key order stays t,seq,actor,event,data,prev,hash. */
function resign(line: string, prev: string): string {
  const { t, seq, actor, event, data } = JSON.parse(line);
  const rest = { t, seq, actor, event, data, prev };
  return JSON.stringify({ ...rest, hash: lineHash(rest) });
}

function three(): Journal {
  const j = Journal.open(dir, { now: clock() });
  j.append('night', 'run.started', { night: '2026-12-22' });
  j.append('tirion', 'task.picked', { issue: 'AX-1', files: ['src/a.ts'] });
  j.append('night', 'run.ended', {});
  return j;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lamplighter-journal-'));
  file = join(dir, 'run.jsonl');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('canonical JSON and hashes', () => {
  it('sorts keys recursively without whitespace', () => {
    expect(canonicalJson({ b: [{ z: 1, a: 'x' }], a: null, c: undefined })).toBe('{"a":null,"b":[{"a":"x","z":1}]}');
    expect(canonicalJson(undefined)).toBe('null');
  });

  it('sorts keys by code unit, independent of locale', () => {
    expect(canonicalJson({ b: 1, a: 2, B: 3, 'é': 4 })).toBe('{"B":3,"a":2,"b":1,"é":4}');
    expect(compareCodeUnits('a', 'b')).toBe(-1);
    expect(compareCodeUnits('b', 'a')).toBe(1);
    expect(compareCodeUnits('a', 'a')).toBe(0);
  });

  it('writes lines with exact keys in order and a recomputable hash', () => {
    const j = three();
    const first = JSON.parse(lines()[0]!);
    expect(Object.keys(first)).toEqual(['t', 'seq', 'actor', 'event', 'data', 'prev', 'hash']);
    expect(first.t).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(first.prev).toBe(ZERO_HASH);
    expect(first.hash).toBe(lineHash(first));
    expect(j.entries()[1]!.prev).toBe(first.hash);
  });
});

describe('verifyChain', () => {
  it('verifies a chain of 3 and reports the last hash as root', () => {
    const j = three();
    const result = verifyChain(file);
    expect(result).toEqual({ ok: true, lines: 3, rootHash: j.head() });
    expect(j.head()).toBe(j.entries()[2]!.hash);
  });

  it('finds tampering with data in line 2', () => {
    three();
    const ls = lines();
    const second = JSON.parse(ls[1]!);
    second.data.issue = 'AX-2';
    ls[1] = JSON.stringify(second);
    writeLines(ls);
    const result = verifyChain(file);
    expect(result.ok).toBe(false);
    expect(result.firstBadSeq).toBe(1);
    expect(() => Journal.open(dir)).toThrow(/seq 1/);
  });

  it('fails when a line is deleted', () => {
    three();
    const ls = lines();
    ls.splice(1, 1);
    writeLines(ls);
    expect(verifyChain(file).ok).toBe(false);
  });

  it('rejects reordered keys, bad lines, a torn tail and a missing file', () => {
    three();
    const ls = lines();
    const { t, seq, actor, event, data, prev, hash } = JSON.parse(ls[0]!);
    writeLines([JSON.stringify({ seq, t, actor, event, data, prev, hash })]);
    expect(verifyChain(file)).toMatchObject({ ok: false, firstBadSeq: 0 });
    writeLines(['not json']);
    expect(verifyChain(file).reason).toMatch(/parse/);
    writeLines(['[1]']);
    expect(verifyChain(file).ok).toBe(false);
    writeFileSync(file, `${ls[0]}\n{"t":`);
    expect(verifyChain(file)).toMatchObject({ ok: false, firstBadSeq: 1 });
    writeFileSync(file, '');
    expect(verifyChain(file)).toEqual({ ok: true, lines: 0, rootHash: ZERO_HASH });
    expect(verifyChain(join(dir, 'missing.jsonl')).ok).toBe(false);
  });

  it.each([
    ['t', 'yesterday'],
    ['actor', 3],
    ['data', [1]],
    ['prev', '1'.repeat(64)],
    ['hash', 'abc'],
  ])('rejects a bad %s field', (key, value) => {
    const j = Journal.open(dir, { now: clock() });
    const entry = { ...j.append('a', 'e', {}) } as Record<string, unknown>;
    entry[key] = value;
    writeLines([JSON.stringify(entry)]);
    expect(verifyChain(file)).toMatchObject({ ok: false, firstBadSeq: 0 });
  });

  it('rejects a self-consistent line with the wrong prev', () => {
    three();
    const ls = lines();
    ls[1] = resign(ls[1]!, '1'.repeat(64));
    expect(JSON.parse(ls[1]!).hash).toBe(lineHash(JSON.parse(ls[1]!)));
    writeLines(ls);
    expect(verifyChain(file)).toMatchObject({ ok: false, firstBadSeq: 1, reason: 'prev does not match the previous hash' });
    expect(() => Journal.open(dir, { now: clock() })).toThrow(JournalError);
    expect(() => Journal.open(dir, { now: clock() })).toThrow(/broken chain at seq 1: prev does not match the previous hash/);
  });

  it('rejects a self-consistent first line whose prev is not ZERO_HASH', () => {
    three();
    const ls = lines();
    ls[0] = resign(ls[0]!, '1'.repeat(64));
    writeLines(ls);
    expect(verifyChain(file)).toMatchObject({ ok: false, firstBadSeq: 0, reason: 'prev does not match the previous hash' });
  });

  it('rejects a line spliced in from another run', () => {
    three();
    const otherDir = mkdtempSync(join(tmpdir(), 'lamplighter-journal-other-'));
    try {
      const other = Journal.open(otherDir, { now: clock() });
      other.append('night', 'run.started', { night: '2026-12-23' });
      other.append('tirion', 'task.picked', { issue: 'AX-9', files: ['src/b.ts'] });
      const otherLines = readFileSync(join(otherDir, 'run.jsonl'), 'utf8').split('\n').filter((l) => l !== '');
      const ls = lines();
      expect(JSON.parse(otherLines[1]!).hash).not.toBe(JSON.parse(ls[1]!).hash);
      expect(JSON.parse(otherLines[1]!).prev).not.toBe(JSON.parse(ls[0]!).hash);
      ls[1] = otherLines[1]!;
      writeLines(ls);
      expect(verifyChain(file)).toMatchObject({ ok: false, firstBadSeq: 1, reason: 'prev does not match the previous hash' });
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });
});

describe('Journal', () => {
  it('continues seq and prev after reopening', () => {
    const before = three().head();
    const j = Journal.open(dir, { now: clock() });
    expect(j.entries()).toHaveLength(3);
    const e = j.append('night', 'run.resumed', {});
    expect(e.seq).toBe(3);
    expect(e.prev).toBe(before);
    expect(verifyChain(file).ok).toBe(true);
  });

  it('entries() returns a copy', () => {
    const j = three();
    j.entries()[0]!.data.night = 'changed';
    expect(j.entries()[0]!.data.night).toBe('2026-12-22');
  });

  it('recovers a torn last line', () => {
    three();
    const fragment = '{"t":"2026-12-22T19:13:00.000Z","seq":3,"act';
    appendFileSync(file, fragment);
    const j = Journal.open(dir, { now: clock() });
    expect(readFileSync(join(dir, 'run.jsonl.torn'), 'utf8')).toBe(fragment);
    const last = j.entries().at(-1)!;
    expect(last).toMatchObject({ seq: 3, actor: 'journal', event: 'journal.recovered', data: { tornBytes: fragment.length } });
    expect(verifyChain(file)).toEqual({ ok: true, lines: 4, rootHash: last.hash });
  });

  it.each([
    ['nested object', { a: { b: { path: '/home/someone/repo/x.ts' } } }],
    ['array', { files: ['src/a.ts', 'C:\\work\\b.ts'] }],
    ['home shorthand', { p: '~/repo' }],
    ['macOS home inside text', { note: 'see build/Users/x' }],
    ['object key', { '/etc/passwd': 1 }],
  ])('rejects an absolute path in data (%s) and writes nothing', (_name, data) => {
    const j = three();
    const before = readFileSync(file, 'utf8');
    expect(() => j.append('tirion', 'leak', data)).toThrow(JournalError);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(j.entries()).toHaveLength(3);
  });

  it('rejects data that is not a plain JSON object', () => {
    const j = Journal.open(dir);
    expect(() => j.append('a', 'e', [] as unknown as Record<string, unknown>)).toThrow(JournalError);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => j.append('a', 'e', cyclic)).toThrow(/JSON-serialisable/);
    expect(() => j.append('a', 'e', { x: { y: 1n } })).toThrow(/JSON-serialisable/);
    expect(existsSync(file)).toBe(false);
  });

  it('allows https URLs', () => {
    const j = Journal.open(dir);
    expect(findAbsolutePath({ url: 'https://github.com/someone/home/pull/1' })).toBeUndefined();
    expect(findAbsolutePath(['ok', 3, null, true])).toBeUndefined();
    expect(() => j.append('github', 'pr.opened', { url: 'https://sonarcloud.io/project/issues?id=x' })).not.toThrow();
  });

  it('logs human lines in the configured time zone', () => {
    const j = Journal.open(dir, { now: () => new Date('2026-12-22T19:12:00Z'), timeZone: 'Asia/Kuala_Lumpur' });
    expect(j.logLine('drill', 'plug pulled')).toBe('03:12 drill: plug pulled');
    expect(readFileSync(join(dir, 'run.log'), 'utf8')).toBe('03:12 drill: plug pulled\n');
    expect(() => j.logLine('drill', 'wrote /home/x/file')).toThrow(JournalError);
    const utc = Journal.open(dir, { now: () => new Date('2026-12-22T00:05:00Z') });
    expect(utc.logLine('night', 'two\nlines')).toBe('00:05 night: two lines');
  });
});

describe('toRelative', () => {
  it('returns POSIX relative paths and rejects outside paths', () => {
    expect(toRelative(dir, join(dir, 'src', 'a.ts'))).toBe('src/a.ts');
    expect(toRelative(dir, 'src/b.ts')).toBe('src/b.ts');
    expect(toRelative(dir, dir)).toBe('.');
    expect(() => toRelative(dir, join(dir, '..', 'other'))).toThrow(JournalError);
    expect(() => toRelative(join(dir, 'sub'), dir)).toThrow(JournalError);
  });
});

describe('once', () => {
  const key = effectKey('AX-1', 'abc123', 'push');

  it('builds keys', () => {
    expect(key).toBe('AX-1@abc123#push');
  });

  it('acts once, then reuses the recorded result', async () => {
    const j = Journal.open(dir, { now: clock() });
    const act = vi.fn(async () => ({ pr: 7 }));
    const reconcile = vi.fn(async () => undefined);
    expect(j.effectState(key)).toEqual({ state: 'none' });
    expect(await j.once('github', key, { act, reconcile })).toEqual({ result: { pr: 7 }, repeated: false, reused: false });
    expect(j.effectState(key)).toEqual({ state: 'done', result: { pr: 7 } });
    const again = await Journal.open(dir).once('github', key, { act, reconcile });
    expect(again).toEqual({ result: { pr: 7 }, repeated: false, reused: true });
    expect(act).toHaveBeenCalledTimes(1);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('after a crash mid-effect, a reconciled result is recorded without acting', async () => {
    const act = vi.fn(async () => 'pushed');
    Journal.open(dir, { now: clock() }).append('github', 'effect.started', { key });
    const j = Journal.open(dir, { now: clock() });
    expect(j.effectState(key)).toEqual({ state: 'started', startedSeq: 0 });
    const reconcile = vi.fn(async () => 'pushed');
    expect(await j.once('github', key, { act, reconcile })).toEqual({ result: 'pushed', repeated: false, reused: true });
    expect(act).not.toHaveBeenCalled();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(j.entries().at(-1)).toMatchObject({ event: 'effect.done', data: { key, result: 'pushed', reconciled: true } });
    expect(verifyChain(file).ok).toBe(true);
  });

  it('after a crash mid-effect that never happened, acts exactly once in total', async () => {
    const act = vi.fn(async () => 42);
    const reconcile = vi.fn(() => undefined);
    // First process: records effect.started, then the plug is pulled before act() runs.
    Journal.open(dir, { now: clock() }).append('tirion', 'effect.started', { key });
    // Restart.
    const j = Journal.open(dir, { now: clock() });
    expect(await j.once('tirion', key, { act, reconcile })).toEqual({ result: 42, repeated: false, reused: false });
    // Another restart: nothing runs again.
    await Journal.open(dir).once('tirion', key, { act, reconcile });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it('records effect.failed and reconciles before retrying', async () => {
    const j = Journal.open(dir, { now: clock() });
    const reconcile = vi.fn(async () => undefined);
    const failing = vi.fn(async (): Promise<string> => {
      throw new Error('remote rejected');
    });
    await expect(j.once('github', key, { act: failing, reconcile })).rejects.toThrow('remote rejected');
    expect(j.entries().at(-1)).toMatchObject({ event: 'effect.failed', data: { key, error: 'remote rejected' } });
    expect(j.effectState(key).state).toBe('started');
    const act = vi.fn(async () => 'ok');
    expect((await j.once('github', key, { act, reconcile })).result).toBe('ok');
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it('withholds failure messages with absolute paths and stores undefined results as null', async () => {
    const j = Journal.open(dir, { now: clock() });
    const act = async (): Promise<void> => {
      throw 'cannot open /home/x/y';
    };
    await expect(j.once('a', 'k1', { act, reconcile: () => undefined })).rejects.toBe('cannot open /home/x/y');
    expect(j.entries().at(-1)!.data.error).toMatch(/withheld/);
    const r = await j.once('a', 'k2', { act: () => undefined, reconcile: () => undefined });
    expect(r.result).toBeUndefined();
    expect(j.effectState('k2')).toEqual({ state: 'done', result: null });
  });
});
