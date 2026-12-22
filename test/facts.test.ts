import { afterEach, describe, expect, it } from 'vitest';
import { nightFacts } from '../src/facts.js';
import { Journal, ZERO_HASH, type JournalEntry } from '../src/journal.js';
import { tempDirs } from './crew-fakes.js';
import { appendCounted, idOf, LINKS, MERGE_A, MERGE_B, openNight, PULL, REASONS, stepDone, T0, taskStarted, writeNight, A } from './night-journal.js';

const ISSUES = 'https://sonar.example/project/issues?id=crew%20target';

const dirs = tempDirs('lamplighter-facts-');
afterEach(() => dirs.cleanup());

function at(minutes: number): string {
  return new Date(Date.parse(T0) + minutes * 60_000).toISOString();
}

describe('nightFacts', () => {
  it('reads every fact of the night from the journal', () => {
    const w = writeNight(dirs.make());
    appendCounted(w);
    const entries = w.journal.entries();
    const f = nightFacts(entries, LINKS);
    expect(f).toMatchObject({
      started: true,
      startedAt: T0,
      endedAt: at(390),
      hours: 6.5,
      finished: true,
      stopReason: 'deadline',
      rootHash: w.journal.head(),
      lines: entries.length,
      openTask: false,
      dropped: 1,
      flakySuites: 0,
      drillsPlanned: 2,
      unplannedRestarts: 1,
      repeated: 1,
      issues: { before: 40, after: 38, afterAt: at(395), branch: 'main' },
      cost: { usd: 1.84, runs: 7, unaccounted: 1 },
    });
    expect(f.merged).toEqual([
      {
        issue: 'AZ-A',
        rule: 'typescript:S1481',
        file: 'src/a.ts',
        line: 12,
        issueUrl: `${ISSUES}&issues=AZ-A&open=AZ-A`,
        pullRequest: 11,
        url: `${PULL}11`,
        analysisUrl: 'https://sonar.example/dashboard?id=crew%20target&pullRequest=11',
        gate: 'OK',
        mergeSha: MERGE_A,
        commitUrl: `https://github.com/crew-owner/target/commit/${MERGE_A}`,
        confirmed: true,
        time: at(40),
      },
      expect.objectContaining({ issue: 'AZ-B', rule: 'typescript:S1128', pullRequest: 12, mergeSha: MERGE_B, confirmed: false, time: at(110) }),
    ]);
    expect(f.skipped).toEqual([
      { issue: 'AZ-C', rule: 'typescript:S1854', file: 'src/c.ts', line: 7, issueUrl: `${ISSUES}&issues=AZ-C&open=AZ-C`, reason: REASONS.skipped, time: at(130) },
    ]);
    expect(f.needsYou).toEqual([
      expect.objectContaining({ issue: 'AZ-B', step: 'record', reason: REASONS.notClosed, pullRequest: 12, url: `${PULL}12`, merged: true }),
      expect.objectContaining({ issue: 'AZ-D', step: 'verify', reason: REASONS.gate, pullRequest: 14, url: `${PULL}14`, merged: false }),
    ]);
    expect(f.undone).toEqual([
      expect.objectContaining({ issue: 'AZ-A', rule: 'typescript:S1481', step: 'fix', attempt: 1, reason: REASONS.refused, time: at(10) }),
    ]);
    expect(f.drills).toEqual([
      { n: 1, signal: 'SIGKILL', planned: true, time: at(20), resumed: true, resumedAt: at(25), step: 3, of: 6, stepName: 'fix', task: idOf(A), repeated: 1 },
      { n: 2, signal: 'SIGKILL', planned: true, time: at(50), resumed: true, resumedAt: at(52), step: null, of: null, stepName: null, task: null, repeated: 0 },
    ]);
  });

  it('takes the open issues after from the last record step when they were not counted', () => {
    const f = nightFacts(writeNight(dirs.make()).journal.entries(), LINKS);
    expect(f.issues).toEqual({ before: 40, after: 39, afterAt: at(45), branch: 'main' });
  });

  it('counts a started, unfinished task nowhere but in openTask', () => {
    const w = writeNight(dirs.make(), { finish: false });
    const f = nightFacts(w.journal.entries(), LINKS);
    expect(f.finished).toBe(false);
    expect(f.stopReason).toBeNull();
    expect(f.openTask).toBe(true);
    expect(f.endedAt).toBe(at(150));
    expect(f.hours).toBe(2.5);
    expect(f.needsYou.map((n) => n.issue)).toEqual(['AZ-B']);
    expect(f.skipped).toEqual([]);
  });

  it('counts the suite runs that failed and passed when repeated', () => {
    const w = openNight(dirs.make());
    w.journal.append('night', 'night.started', { startedAt: T0 });
    w.journal.append('fixer', 'suite.flaky', { label: 'AZ-A', tests: ['adds up'], repeats: 1 });
    w.journal.append('verifier', 'suite.flaky', { label: 'AZ-A', tests: [], repeats: 1 });
    expect(nightFacts(w.journal.entries(), LINKS).flakySuites).toBe(2);
  });

  it('rounds the hours down, never up', () => {
    const w = openNight(dirs.make());
    w.journal.append('night', 'night.started', { startedAt: T0 });
    w.at(359.4); // 5.99 hours
    w.journal.append('night', 'night.finished', { reason: 'deadline' });
    expect(nightFacts(w.journal.entries(), LINKS).hours).toBe(5.9);
  });

  it('lists a merge that landed in a task the journal ends inside, which still leaves a task open', () => {
    const w = openNight(dirs.make());
    w.journal.append('night', 'night.started', { startedAt: T0 });
    taskStarted(w.journal, A, 1);
    w.at(40);
    stepDone(w.journal, A, 'merge', { pullRequest: 11, url: `${PULL}11`, mergeSha: MERGE_A, gate: 'OK' });
    const f = nightFacts(w.journal.entries(), LINKS);
    expect(f.merged).toEqual([expect.objectContaining({ issue: 'AZ-A', pullRequest: 11, mergeSha: MERGE_A, confirmed: false, time: at(40) })]);
    expect(f.openTask).toBe(true);
    expect(f.needsYou).toEqual([]);
  });

  it('links an issue on SonarQube only with a host, a project and a key', () => {
    const w = writeNight(dirs.make());
    expect(nightFacts(w.journal.entries(), { ...LINKS, sonarHost: '' }).merged[0]!.issueUrl).toBeNull();
    expect(nightFacts(w.journal.entries(), { ...LINKS, sonarProject: '' }).skipped[0]!.issueUrl).toBeNull();
    const odd = nightFacts(w.journal.entries(), { ...LINKS, sonarHost: 'https://s.example', sonarProject: 'a&b' });
    expect(odd.undone[0]!.issueUrl).toBe('https://s.example/project/issues?id=a%26b&issues=AZ-A&open=AZ-A');
  });

  it('leaves a drill without a later resume unresumed and counts restarts that answer no drill', () => {
    const w = openNight(dirs.make());
    w.journal.append('night', 'night.started', { startedAt: T0, drills: 'none' });
    w.journal.append('night', 'night.resumed', {});
    w.at(10);
    w.journal.append('drill', 'drill.pulled', { n: 1, signal: 'SIGKILL', planned: true });
    const f = nightFacts(w.journal.entries(), LINKS);
    expect(f.drills).toEqual([expect.objectContaining({ n: 1, resumed: false, resumedAt: null, step: null, repeated: 0 })]);
    expect(f.unplannedRestarts).toBe(1);
    expect(f.drillsPlanned).toBeNull();
  });

  it('gives one resume to one drill', () => {
    const w = openNight(dirs.make());
    w.journal.append('drill', 'drill.pulled', { n: 1 });
    w.journal.append('drill', 'drill.pulled', { n: 2 });
    w.journal.append('night', 'night.resumed', {});
    const f = nightFacts(w.journal.entries(), LINKS);
    expect(f.drills.map((d) => d.resumed)).toEqual([true, false]);
    expect(f.unplannedRestarts).toBe(0);
  });

  it('tolerates an empty journal and odd fields', () => {
    const empty = nightFacts([], LINKS);
    expect(empty).toMatchObject({ started: false, startedAt: null, endedAt: null, hours: 0, lines: 0, rootHash: ZERO_HASH });
    expect(empty.issues).toEqual({ before: null, after: null, afterAt: null, branch: 'main' });
    const j = Journal.open(dirs.make());
    j.append('night', 'night.started', { startedAt: 42, openIssues: 'many' });
    j.append('night', 'task.started', { task: 7, issue: 'x' });
    j.append('fixer', 'attempt.refused', { label: 3 });
    j.append('night', 'task.finished', { outcome: 'odd' });
    j.append('gatekeeper', 'step.finished', { task: null, step: 'merge', status: 'done', result: 'x' });
    j.append('drill', 'drill.pulled', {});
    const f = nightFacts(j.entries() as JournalEntry[], { ...LINKS, sonarHost: '', repo: 'nope' });
    expect(f.startedAt).toBe(j.entries()[0]!.t);
    expect(f.issues.before).toBeNull();
    expect(f.needsYou).toEqual([expect.objectContaining({ issue: '', step: null, reason: '', pullRequest: null, merged: false, issueUrl: null })]);
    expect(f.undone).toEqual([expect.objectContaining({ issue: '', step: '', attempt: null })]);
    expect(f.openTask).toBe(true);
    expect(f.drills[0]).toMatchObject({ n: null, signal: null, planned: false });
  });
});
