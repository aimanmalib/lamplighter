import { describe, expect, it } from 'vitest';
import type { DrillFact, MergedFact, NeedsYouFact, NightFacts, SkippedFact } from '../src/facts.js';
import { nightStreet, type StreetHour } from '../src/street.js';

const UTC = 'UTC';
const REF = { rule: '', file: '', line: null, issueUrl: null };

function facts(over: Partial<NightFacts> = {}): NightFacts {
  return {
    started: true,
    startedAt: '2026-12-21T22:10:00.000Z',
    endedAt: '2026-12-22T01:30:00.000Z',
    hours: 0,
    finished: true,
    stopReason: null,
    rootHash: '',
    lines: 0,
    openTask: false,
    merged: [],
    skipped: [],
    needsYou: [],
    dropped: 0,
    undone: [],
    flakySuites: 0,
    drills: [],
    drillsPlanned: null,
    unplannedRestarts: 0,
    repeated: 0,
    issues: { before: null, after: null, afterAt: null, branch: 'main' },
    cost: { usd: 0, runs: 0, unaccounted: 0 },
    ...over,
  };
}

function merged(issue: string, time: string): MergedFact {
  return { ...REF, issue, time, pullRequest: null, url: null, analysisUrl: null, gate: '', mergeSha: '', commitUrl: null, confirmed: true };
}

function skipped(issue: string, time: string): SkippedFact {
  return { ...REF, issue, time, reason: '' };
}

function needsYou(issue: string, time: string, wasMerged = false): NeedsYouFact {
  return { ...REF, issue, time, step: null, reason: '', pullRequest: null, url: null, merged: wasMerged };
}

function drill(time: string): DrillFact {
  return { n: 1, signal: null, planned: true, time, resumed: true, resumedAt: null, step: null, of: null, stepName: null, task: null, repeated: 0 };
}

function shape(hours: StreetHour[]): string[] {
  return hours.map((h) => [h.label, ...h.marks.map((m) => m.kind)].join(' '));
}

describe('nightStreet', () => {
  it('puts every mark in its hour, in time order, and keeps the dark hours', () => {
    const street = nightStreet(
      facts({
        merged: [merged('A', '2026-12-21T22:40:00.000Z'), merged('C', '2026-12-22T00:05:00.000Z')],
        skipped: [skipped('S', '2026-12-21T22:40:00.000Z')],
        needsYou: [needsYou('N', '2026-12-21T22:15:00.000Z')],
        drills: [drill('2026-12-21T22:20:00.000Z')],
      }),
      UTC,
    );
    expect(shape(street)).toEqual(['22:00 needsYou plug merged skipped', '23:00', '00:00 merged', '01:00']);
    expect(street[0]!.marks[2]).toEqual({ kind: 'merged', time: '2026-12-21T22:40:00.000Z' });
  });

  it('draws one lamp for a merged issue that needs you', () => {
    const street = nightStreet(
      facts({
        merged: [merged('B', '2026-12-21T22:30:00.000Z'), merged('B', '2026-12-21T22:35:00.000Z'), merged('', '2026-12-21T22:36:00.000Z')],
        needsYou: [needsYou('B', '2026-12-21T22:50:00.000Z', true), needsYou('', '2026-12-21T22:55:00.000Z', true)],
      }),
      UTC,
    );
    expect(street[0]!.marks.map((m) => [m.kind, m.time.slice(11, 16)])).toEqual([
      ['merged', '22:35'],
      ['merged', '22:36'],
      ['needsYou', '22:50'],
      ['needsYou', '22:55'],
    ]);
  });

  it('runs on to the last mark across midnight, on two dates', () => {
    const street = nightStreet(
      facts({
        startedAt: '2026-12-21T23:50:00.000Z',
        endedAt: '2026-12-21T23:55:00.000Z',
        merged: [merged('A', '2026-12-21T23:59:00.000Z'), merged('B', '2026-12-22T00:01:00.000Z')],
      }),
      UTC,
    );
    expect(shape(street)).toEqual(['23:00 merged', '00:00 merged']);
  });

  it('keeps the same clock hour on two dates apart', () => {
    const street = nightStreet(
      facts({
        startedAt: '2026-12-21T22:00:00.000Z',
        endedAt: '2026-12-22T22:30:00.000Z',
        merged: [merged('A', '2026-12-21T22:10:00.000Z'), merged('B', '2026-12-22T22:10:00.000Z')],
      }),
      UTC,
    );
    // Over 24 hours: only the hours that hold marks.
    expect(shape(street)).toEqual(['22:00 merged', '22:00 merged']);
  });

  it('follows a half-hour zone', () => {
    const street = nightStreet(
      facts({
        startedAt: '2026-12-21T16:20:00.000Z', // 21:50 in Kolkata
        endedAt: '2026-12-21T18:40:00.000Z', // 00:10
        skipped: [skipped('S', '2026-12-21T16:35:00.000Z')], // 22:05
        merged: [merged('A', '2026-12-21T18:29:00.000Z')], // 23:59
      }),
      'Asia/Kolkata',
    );
    expect(shape(street)).toEqual(['21:00', '22:00 skipped', '23:00 merged', '00:00']);
  });

  it('is empty without marks or without a start, and leaves out a bad time', () => {
    expect(nightStreet(facts(), UTC)).toEqual([]);
    expect(nightStreet(facts({ startedAt: null, merged: [merged('A', '2026-12-21T22:40:00.000Z')] }), UTC)).toEqual([]);
    expect(nightStreet(facts({ merged: [merged('A', 'not a time')] }), UTC)).toEqual([]);
    const street = nightStreet(facts({ endedAt: 'never', merged: [merged('A', 'soon'), merged('B', '2026-12-21T23:40:00.000Z')] }), UTC);
    expect(shape(street)).toEqual(['22:00', '23:00 merged']);
  });
});
