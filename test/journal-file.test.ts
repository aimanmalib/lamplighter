import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readJournal } from '../src/journal-file.js';
import { Journal, JOURNAL_FILE, TORN_FILE, verifyChain, ZERO_HASH } from '../src/journal.js';
import { tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-journal-file-');
afterEach(() => temp.cleanup());

function threeLines(dir: string): Journal {
  const journal = Journal.open(dir, { now: () => new Date('2026-12-21T14:00:00.000Z') });
  journal.append('night', 'night.started', { startedAt: '2026-12-21T14:00:00.000Z' });
  journal.append('night', 'queue.filled', { total: 0 });
  journal.append('night', 'night.finished', { reason: 'queue-empty' });
  return journal;
}

describe('readJournal', () => {
  it('reads every entry of a whole journal', () => {
    const dir = temp.make();
    const journal = threeLines(dir);
    const read = readJournal(dir);
    expect(read.entries).toEqual(journal.entries());
    expect(read.check).toEqual({ ok: true, lines: 3, rootHash: journal.head() });
    expect(read.torn).toBe(false);
  });

  it('leaves out a torn last line, calls the chain whole and changes no byte', () => {
    const dir = temp.make();
    const journal = threeLines(dir);
    const file = join(dir, JOURNAL_FILE);
    appendFileSync(file, '{"t":"2026-12-21T14:01:00.000Z","seq":3,');
    const before = readFileSync(file);
    const read = readJournal(dir);
    expect(read.entries).toHaveLength(3);
    expect(read.torn).toBe(true);
    expect(read.check.ok).toBe(true);
    expect(read.check.rootHash).toBe(journal.head());
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(existsSync(join(dir, TORN_FILE))).toBe(false);
    // The strict check of the report still refuses it.
    expect(verifyChain(file).ok).toBe(false);
  });

  it('stops at the first bad line', () => {
    const dir = temp.make();
    threeLines(dir);
    const file = join(dir, JOURNAL_FILE);
    const lines = readFileSync(file, 'utf8').split('\n');
    lines[1] = lines[1]!.replace('queue.filled', 'queue.emptied');
    writeFileSync(file, lines.join('\n'));
    const before = readFileSync(file);
    const read = readJournal(dir);
    expect(read.entries).toHaveLength(1);
    expect(read.check).toMatchObject({ ok: false, firstBadSeq: 1, reason: 'hash does not recompute' });
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it('gives no entries and a failed check for a missing file', () => {
    const dir = temp.make();
    expect(readJournal(dir)).toEqual({
      entries: [],
      check: { ok: false, lines: 0, rootHash: ZERO_HASH, firstBadSeq: 0, reason: 'file cannot be read' },
      torn: false,
    });
    expect(existsSync(join(dir, JOURNAL_FILE))).toBe(false);
  });
});
