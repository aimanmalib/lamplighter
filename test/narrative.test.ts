import { afterEach, describe, expect, it } from 'vitest';
import { nightFacts } from '../src/facts.js';
import type { JsonObject } from '../src/journal.js';
import { foreignNumbers, narrativeInput, narrativeProblem } from '../src/narrative.js';
import { tempDirs } from './crew-fakes.js';
import { appendCounted, LINKS, MERGE_A, writeNight } from './night-journal.js';

const dirs = tempDirs('lamplighter-narrative-');
afterEach(() => dirs.cleanup());

const INPUT: JsonObject = {
  hours: 6.5,
  merged: 14,
  issuesBefore: 1204,
  costUsd: 1.8,
  rules: [{ rule: 'typescript:S1481', merged: 2 }],
  reasons: ['coverage fell to 40% on the pull request'],
};

describe('narrativeInput', () => {
  it('holds counts and reasons only: no sha, no url, no issue key', () => {
    const w = writeNight(dirs.make());
    appendCounted(w);
    const input = narrativeInput(nightFacts(w.journal.entries(), LINKS));
    expect(input).toMatchObject({
      hours: 6.5,
      finished: true,
      stopReason: 'deadline',
      merged: 2,
      mergedAndConfirmedClosedBySonarQube: 1,
      skipped: 1,
      needsYou: 2,
      attemptsThrownAwayThenRetried: 1,
      plannedCrashDrills: 2,
      finishedWorkDoneAgainAfterRestarts: 1,
      unplannedRestarts: 1,
      mergedPerRule: [
        { rule: 'typescript:S1128', merged: 1 },
        { rule: 'typescript:S1481', merged: 1 },
      ],
      issuesBefore: 40,
      issuesAfter: 38,
    });
    expect(input.needsYouReasons).toHaveLength(2);
    expect(input.attemptsThrownAwayReasons).toEqual(['the test suite fails with the fix']);
    for (const old of ['confirmed', 'undone', 'undoneReasons', 'drills', 'repeated']) expect(input).not.toHaveProperty(old);
    const text = JSON.stringify(input);
    expect(text).not.toContain(MERGE_A.slice(0, 12));
    expect(text).not.toContain('https://');
    expect(text).not.toContain('AZ-');
  });

  it('holds no money, so the Reporter cannot quote a sum that differs from the table', () => {
    const w = writeNight(dirs.make());
    appendCounted(w);
    const input = narrativeInput(nightFacts(w.journal.entries(), LINKS));
    expect(input).not.toHaveProperty('costUsd');
    expect(foreignNumbers('It cost USD 1.84.', input)).toEqual(['1.84']);
  });

  it('passes at most five reasons of a kind', () => {
    const facts = nightFacts([], LINKS);
    facts.skipped = Array.from({ length: 7 }, (_, i) => ({ issue: 'k', rule: 'r', file: 'f', line: null, issueUrl: null, reason: `r${i}`, time: '' }));
    expect(narrativeInput(facts).skippedReasons).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
  });
});

describe('foreignNumbers', () => {
  it('compares numbers by value and ignores a leading $ and trailing punctuation', () => {
    expect(foreignNumbers('We merged 14, closed 1,204 issues in 6.50 hours for $1.80.', INPUT)).toEqual([]);
    expect(foreignNumbers('Rule S1481 was fixed 2 times; typescript:S1481 too.', INPUT)).toEqual([]);
  });

  it('reads numbers with comma groups and one fraction, and wants anything else exactly', () => {
    const input: JsonObject = { a: 1204, b: 6.5, c: 14, d: 12, e: 1.2, f: '1,2 and 1.2.3' };
    expect(foreignNumbers('1,204 and 1204, 6.50 and 14.', input)).toEqual([]);
    expect(foreignNumbers('Then 1,2 and 1.2.3 and 1,20 and 12,0000 and 1.', { a: 12, b: 1.2 })).toEqual(['1,2', '1.2.3', '1,20', '12,0000', '1']);
    expect(foreignNumbers('Then 1,2 and 1.2.3.', input)).toEqual([]);
    expect(foreignNumbers('Odd 1,,204 and 1., 1.x and .5 here.', { a: 1204, b: 1, c: 5 })).toEqual(['1,,204', '1.x', '.5']);
  });

  it('names every digit token that is not in the input', () => {
    expect(foreignNumbers('We merged 15 fixes, 3rd time, 10x faster, 1,205 issues, 6.4 hours.', INPUT)).toEqual([
      '15',
      '3rd',
      '10x',
      '1,205',
      '6.4',
    ]);
  });

  it('wants letters-and-digits tokens exactly, so a wrong rule is foreign', () => {
    expect(foreignNumbers('Rule S1482 and s1481.', INPUT)).toEqual(['S1482', 's1481']);
  });

  it('passes a percentage only when the input holds the same percentage', () => {
    expect(foreignNumbers('Coverage fell to 40%.', INPUT)).toEqual([]);
    expect(foreignNumbers('Half the work, 50%, and 14%.', INPUT)).toEqual(['50%', '14%']);
  });

  it('refuses number words in English and Malay from two up, but not one or satu', () => {
    expect(foreignNumbers('One fix, satu lagi.', INPUT)).toEqual([]);
    expect(foreignNumbers('Two fixes, a Dozen tries, fourteen hours, twenty-one runs, a hundred.', INPUT)).toEqual([
      'Two',
      'Dozen',
      'fourteen',
      'twenty',
      'hundred',
    ]);
    expect(foreignNumbers('Dua pembaikan, sebelas jam, dua puluh larian, seribu isu.', INPUT)).toEqual([
      'Dua',
      'sebelas',
      'dua',
      'puluh',
      'seribu',
    ]);
    expect(foreignNumbers('Someone stone often.', INPUT)).toEqual([]);
  });
});

describe('narrativeProblem', () => {
  it('accepts plain sentences with known numbers', () => {
    expect(narrativeProblem('The crew merged 14 fixes in 6.5 hours.', INPUT, 20)).toBeUndefined();
  });

  it('refuses empty and long texts', () => {
    expect(narrativeProblem('  ', INPUT, 20)).toMatch(/empty/);
    expect(narrativeProblem('a b c d', INPUT, 3)).toMatch(/4 words; at most 3/);
  });

  it('refuses paths, URLs and markup', () => {
    expect(narrativeProblem('See /home/crew/run.log now.', INPUT, 20)).toMatch(/absolute path/);
    expect(narrativeProblem('See https://example.com now.', INPUT, 20)).toMatch(/URL/);
    expect(narrativeProblem('See www.example.com now.', INPUT, 20)).toMatch(/URL/);
    for (const url of ['https://x.example', 'ftp://x', 'WWW.x.example', 'JavaScript:alert(1)']) {
      expect(narrativeProblem(`See ${url} now.`, INPUT, 20)).toBe('the text contains a URL');
    }
    expect(narrativeProblem('the gate: OK', INPUT, 20)).toBeUndefined();
    expect(narrativeProblem('A <b>bold</b> night.', INPUT, 20)).toMatch(/Markdown or HTML/);
    expect(narrativeProblem('A **bold** night.', INPUT, 20)).toMatch(/Markdown or HTML/);
    expect(narrativeProblem('# Night', INPUT, 20)).toMatch(/Markdown or HTML/);
    expect(narrativeProblem('Done:\n- a fix', INPUT, 20)).toMatch(/Markdown or HTML/);
    expect(narrativeProblem('A [link](x) here.', INPUT, 20)).toMatch(/Markdown or HTML/);
  });

  it('names the foreign number', () => {
    expect(narrativeProblem('The crew merged 15 fixes and three more.', INPUT, 20)).toBe(
      'the text holds numbers that are not in the facts: 15, three',
    );
  });
});
