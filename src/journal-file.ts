import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkLine, JOURNAL_FILE, ZERO_HASH, type JournalEntry, type VerifyResult } from './journal.js';

export interface JournalRead {
  /** The entries up to the first bad line. */
  entries: JournalEntry[];
  /** The chain check of the complete lines; a torn last line is no broken chain. */
  check: VerifyResult;
  /** Text after the last newline: a line still being written, left out. */
  torn: boolean;
}

/** Parses journal text: complete lines only, entries up to the first bad line. */
export function parseJournal(text: string): JournalRead {
  const parts = text.split('\n');
  const rest = parts.pop() ?? '';
  const entries: JournalEntry[] = [];
  let prev = ZERO_HASH;
  for (const [i, line] of parts.entries()) {
    const result = checkLine(line, i, prev);
    if (typeof result === 'string') {
      return { entries, check: { ok: false, lines: parts.length, rootHash: prev, firstBadSeq: i, reason: result }, torn: rest !== '' };
    }
    entries.push(result);
    prev = result.hash;
  }
  return { entries, check: { ok: true, lines: parts.length, rootHash: prev }, torn: rest !== '' };
}

/**
 * Reads `run.jsonl` in `dir` without changing a byte (unlike `Journal.open`, which repairs a torn line). A missing
 * file gives no entries and `check.ok` false.
 */
export function readJournal(dir: string): JournalRead {
  let text: string;
  try {
    text = readFileSync(join(dir, JOURNAL_FILE), 'utf8');
  } catch {
    return { entries: [], check: { ok: false, lines: 0, rootHash: ZERO_HASH, firstBadSeq: 0, reason: 'file cannot be read' }, torn: false };
  }
  return parseJournal(text);
}
