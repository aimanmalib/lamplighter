import { describe, expect, it } from 'vitest';
import type { JsonObject } from '../src/journal.js';
import { nextStep, nightDeadline, repeatedWork, replayNight, stepFailures } from '../src/night-state.js';
import { fakeIssue } from './crew-fakes.js';

type E = { event: string; data: JsonObject };
const e = (event: string, data: JsonObject = {}): E => ({ event, data });
const issueJson = (key: string): JsonObject => JSON.parse(JSON.stringify(fakeIssue(key))) as JsonObject;

describe('nightDeadline', () => {
  const night = { until: '08:00+08:00', maxHours: 12 };

  it('takes the next until after midnight when started in the evening', () => {
    // 22:00 local (+08:00) is 14:00Z; 08:00 local next day is 00:00Z.
    expect(nightDeadline(new Date('2026-03-01T14:00:00Z'), night).toISOString()).toBe('2026-03-02T00:00:00.000Z');
  });

  it('takes the same morning when started after midnight', () => {
    // 01:00 local on 2 March is 17:00Z on 1 March.
    expect(nightDeadline(new Date('2026-03-01T17:00:00Z'), night).toISOString()).toBe('2026-03-02T00:00:00.000Z');
  });

  it('is strictly after the start', () => {
    expect(nightDeadline(new Date('2026-03-02T00:00:00Z'), { ...night, maxHours: 30 }).toISOString()).toBe('2026-03-03T00:00:00.000Z');
  });

  it('is start + maxHours when that comes first', () => {
    expect(nightDeadline(new Date('2026-03-01T14:00:00Z'), { ...night, maxHours: 2.5 }).toISOString()).toBe('2026-03-01T16:30:00.000Z');
  });

  it('handles a negative offset', () => {
    // 20:00 at -05:00 is 01:00Z; 06:30 at -05:00 next day is 11:30Z.
    expect(nightDeadline(new Date('2026-03-02T01:00:00Z'), { until: '06:30-05:00', maxHours: 12 }).toISOString()).toBe(
      '2026-03-02T11:30:00.000Z',
    );
  });

  it('rejects a malformed until', () => {
    expect(() => nightDeadline(new Date(), { until: '8am', maxHours: 1 })).toThrow(/HH:MM/);
  });
});

describe('replayNight', () => {
  it('replays start, queue, attempts, open task and counters', () => {
    const entries = [
      e('night.started', { startedAt: '2026-03-01T14:00:00.000Z', deadline: '2026-03-02T00:00:00.000Z' }),
      e('queue.filled', { total: 4, issues: [issueJson('A'), issueJson('B'), issueJson('C'), issueJson('D')] }),
      e('task.started', { task: 'A@s', label: 'A', issue: issueJson('A'), baseSha: 's', number: 1 }),
      e('task.finished', { task: 'A@s', label: 'A', outcome: 'needs-you', failed: true }),
      e('task.dropped', { label: 'B', reason: 'no longer open' }),
      e('task.started', { task: 'C@t', label: 'C', issue: issueJson('C'), baseSha: 't', number: 2 }),
    ];
    const state = replayNight(entries);
    expect(state).toMatchObject({ startedAt: '2026-03-01T14:00:00.000Z', deadline: '2026-03-02T00:00:00.000Z', finished: false });
    expect(state.queue.map((i) => i.key)).toEqual(['D']);
    expect([...state.attempted].sort()).toEqual(['A', 'B', 'C']);
    expect(state.openTask).toEqual({ issue: fakeIssue('C'), baseSha: 't' });
    expect(state.tasksStarted).toBe(2);
    expect(state.consecutiveErrors).toBe(1);
  });

  it('resets consecutive errors on a success and on a pause, and sees the end', () => {
    const fail = e('task.finished', { task: 'x', failed: true });
    expect(replayNight([fail, fail]).consecutiveErrors).toBe(2);
    expect(replayNight([fail, e('task.finished', { task: 'y', failed: false }), fail]).consecutiveErrors).toBe(1);
    expect(replayNight([fail, fail, e('night.paused', { seconds: 1 })]).consecutiveErrors).toBe(0);
    expect(replayNight([e('night.finished', { reason: 'deadline' })]).finished).toBe(true);
    expect(replayNight([]).openTask).toBeUndefined();
  });

  it('uses the last queue.filled', () => {
    const state = replayNight([e('queue.filled', { issues: [issueJson('A')] }), e('queue.filled', { issues: [issueJson('Z'), { bad: 1 }] })]);
    expect(state.queue.map((i) => i.key)).toEqual(['Z']);
  });
});

describe('nextStep and stepFailures', () => {
  const done = (task: string, step: string) => e('step.finished', { task, step });
  it('finds the first unfinished step of this task only', () => {
    expect(nextStep([], 'T')).toBe(1);
    expect(nextStep([done('T', 'brief'), done('T', 'pin'), done('U', 'fix')], 'T')).toBe(3);
    const all = ['brief', 'pin', 'fix', 'verify', 'merge', 'record'].map((s) => done('T', s));
    expect(nextStep(all, 'T')).toBe(7);
  });

  it('counts step.failed per task and step', () => {
    const f = (task: string, step: string) => e('step.failed', { task, step });
    expect(stepFailures([f('T', 'fix'), f('T', 'fix'), f('T', 'pin'), f('U', 'fix')], 'T', 'fix')).toBe(2);
  });
});

describe('repeatedWork', () => {
  const k = 'A@s#fix.land';
  it('counts nothing for a clean run and for reconciled or retried effects', () => {
    const clean = [e('effect.started', { key: k }), e('effect.done', { key: k })];
    expect(repeatedWork(clean)).toEqual({ sideEffects: 0, steps: 0, retried: 0 });
    const reconciled = [e('effect.started', { key: k }), e('effect.done', { key: k, reconciled: true })];
    expect(repeatedWork(reconciled)).toEqual({ sideEffects: 0, steps: 0, retried: 0 });
    const retried = [e('effect.started', { key: k }), e('effect.started', { key: k }), e('effect.done', { key: k })];
    expect(repeatedWork(retried)).toEqual({ sideEffects: 0, steps: 0, retried: 1 });
  });

  it('counts effects and steps done again', () => {
    const entries = [
      e('step.started', { task: 'A@s', step: 'fix' }),
      e('effect.started', { key: k }),
      e('effect.done', { key: k }),
      e('step.finished', { task: 'A@s', step: 'fix' }),
      e('step.started', { task: 'A@s', step: 'fix' }),
      e('effect.started', { key: k }),
      e('effect.done', { key: k }),
      e('step.started', { task: 'B@s', step: 'fix' }),
    ];
    expect(repeatedWork(entries)).toEqual({ sideEffects: 2, steps: 1, retried: 0 });
    expect(repeatedWork(entries, 'A@s')).toEqual({ sideEffects: 2, steps: 1, retried: 0 });
    expect(repeatedWork(entries, 'B@s')).toEqual({ sideEffects: 0, steps: 0, retried: 0 });
  });

  it('skips step entries whose task or step is not a string', () => {
    const entries = [
      e('step.finished', { task: { id: 'A@s' }, step: 'fix' }),
      e('step.started', { task: { id: 'A@s' }, step: 'fix' }),
      e('step.finished', { step: 'fix' }),
      e('step.started', { step: 'fix' }),
      e('step.finished', { task: 'A@s', step: ['fix'] }),
      e('step.started', { task: 'A@s', step: ['fix'] }),
      e('step.finished', { task: 'A@s', step: 'fix' }),
      e('step.started', { task: 'A@s', step: 'fix' }),
    ];
    expect(repeatedWork(entries)).toEqual({ sideEffects: 0, steps: 1, retried: 0 });
  });
});
