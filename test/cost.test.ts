import { describe, expect, it } from 'vitest';
import { budgetLeft, costSummary, taskSpentUsd } from '../src/cost.js';
import type { JournalEntry } from '../src/journal.js';
import { testConfig } from './helpers.js';

type Entry = Pick<JournalEntry, 'event' | 'data'>;
const started = (label: string, attempt = 1): Entry => ({ event: 'tirion.started', data: { label, attempt } });
const finished = (label: string, cost: number | null, attempt = 1): Entry => ({
  event: 'tirion.finished',
  data: { label, attempt, costUsdMicros: cost },
});
const night = testConfig().night; // maxUsd 10, maxUsdPerTask 2

describe('costSummary', () => {
  it('sums finished entries by label', () => {
    const entries = [
      started('A'), finished('A', 500_000),
      started('A', 2), finished('A', 250_000, 2),
      started('B'), finished('B', 1_000_000),
      { event: 'planner.finished', data: { costUsdMicros: 10 } },
      { event: 'other.finished', data: { costUsdMicros: 1.5 } },
      { event: 'run.started', data: {} },
    ];
    expect(costSummary(entries)).toEqual({ totalUsdMicros: 1_750_010, runs: 4, unaccountedRuns: 0, byLabel: { A: 750_000, B: 1_000_000, '(none)': 10 } });
  });

  it('counts a started run without a finish and a finish without a cost as unaccounted', () => {
    const entries = [started('A'), finished('A', 100), started('A', 2), started('B'), finished('B', null)];
    expect(costSummary(entries)).toMatchObject({ totalUsdMicros: 100, runs: 1, unaccountedRuns: 2 });
    expect(costSummary([started('A'), started('A'), finished('A', 1)]).unaccountedRuns).toBe(1);
  });

  it('pairs runs by attempt, whatever its JSON type', () => {
    const run = (event: string, attempt: unknown): Entry =>
      ({ event, data: { label: 'A', ...(attempt === undefined ? {} : { attempt }), costUsdMicros: 1 } }) as Entry;
    const pairs = [undefined, null, 'x', true, { n: 1 }, [1, 2]].flatMap((a) => [run('tirion.started', a), run('tirion.finished', a)]);
    expect(costSummary(pairs).unaccountedRuns).toBe(0);
    expect(costSummary([run('tirion.started', { n: 1 }), run('tirion.finished', { n: 2 })]).unaccountedRuns).toBe(1);
    expect(costSummary([run('tirion.started', null), run('tirion.finished', undefined)]).unaccountedRuns).toBe(0);
  });
});

describe('taskSpentUsd', () => {
  it('sums the known cost of one task only', () => {
    const entries = [started('A'), finished('A', 500_000), started('A', 2), finished('A', 250_000, 2), started('B'), finished('B', 1_000_000)];
    expect(taskSpentUsd(entries, 'A')).toBeCloseTo(0.75);
    expect(taskSpentUsd(entries, 'C')).toBe(0);
    expect(taskSpentUsd([], 'A')).toBe(0);
  });

  it('leaves interrupted and unknown-cost runs to the night budget', () => {
    const entries = [started('A'), finished('A', 500_000), started('A', 2), started('A', 3), finished('A', null, 3)];
    expect(taskSpentUsd(entries, 'A')).toBeCloseTo(0.5);
    const left = budgetLeft(entries, night, 'A');
    expect(left.nightUsd).toBeCloseTo(10 - 0.5 - 2 * 2);
  });
});

describe('budgetLeft', () => {
  it('charges each unaccounted run at maxUsdPerTask', () => {
    const entries = [started('A'), finished('A', 500_000), started('A', 2)];
    const left = budgetLeft(entries, night, 'A');
    expect(left.nightUsd).toBeCloseTo(10 - 0.5 - 2);
    expect(left.taskUsd).toBeCloseTo(2 - 0.5 - 2);
    expect(left.exhausted).toBe(true);
    const other = budgetLeft(entries, night, 'B');
    expect(other).toEqual({ nightUsd: 7.5, taskUsd: 2, exhausted: false });
    expect(budgetLeft(entries, night)).toEqual({ nightUsd: 7.5, exhausted: false });
  });

  it('is exhausted when the night budget is spent', () => {
    const entries = [started('A'), finished('A', 6_000_000), started('B'), finished('B', 4_000_000)];
    expect(budgetLeft(entries, night)).toEqual({ nightUsd: 0, exhausted: true });
    expect(budgetLeft([], night, 'A')).toEqual({ nightUsd: 10, taskUsd: 2, exhausted: false });
  });
});
