import { describe, expect, it } from 'vitest';
import { nightFacts, type IssueRef, type NeedsYouFact, type NightFacts, type UndoneFact } from '../src/facts.js';
import { loadLocale } from '../src/i18n.js';
import { wentWrongText } from '../src/went-wrong.js';
import { LINKS } from './night-journal.js';

const en = loadLocale('en');
const words = {
  t: en.t.bind(en),
  where: (ref: IssueRef) => (ref.line === null ? ref.file : en.t('report.values.line', { file: ref.file, line: ref.line })),
};

/** A finished night where nothing went wrong. */
function clean(over: Partial<NightFacts> = {}): NightFacts {
  return { ...nightFacts([], LINKS), started: true, finished: true, ...over };
}

function ref(issue: string, file: string, line: number | null): IssueRef {
  return { issue, rule: '', file, line, issueUrl: null };
}

function needs(issue: string, file: string, reason: string, pullRequest: number | null = null): NeedsYouFact {
  return { ...ref(issue, file, 3), step: 'verify', reason, pullRequest, url: null, merged: false, time: '' };
}

function undone(reason: string): UndoneFact {
  return { ...ref('AZ-U', 'src/u.ts', 1), step: 'fix', attempt: 1, reason, time: '' };
}

function drill(resumed: boolean): NightFacts['drills'][number] {
  return { n: 1, signal: null, planned: true, time: '', resumed, resumedAt: null, step: null, of: null, stepName: null, task: null, repeated: 0 };
}

const text = (over: Partial<NightFacts>) => wentWrongText(clean(over), words);

describe('wentWrongText', () => {
  it('says so in one sentence for a clean finished night', () => {
    expect(wentWrongText(clean(), words)).toBe('The journal records nothing that went wrong.');
  });

  it('never calls an unfinished or an empty journal clean', () => {
    expect(text({ finished: false })).toBe('The night had not finished when this report was made.');
    expect(wentWrongText(nightFacts([], LINKS), words)).toBe('The night had not finished when this report was made.');
  });

  it('counts the issues that need a person, one and many', () => {
    expect(text({ needsYou: [needs('AZ-1', 'src/a.ts', 'stuck')] })).toBe('1 issue needs you. src/a.ts line 3: stuck.');
    const many = text({ needsYou: [needs('AZ-1', 'src/a.ts', 'one'), needs('AZ-2', 'src/b.ts', 'two'), needs('AZ-3', 'src/c.ts', 'three')] });
    expect(many).toBe('3 issues need you. src/a.ts line 3: one. src/b.ts line 3: two. src/c.ts line 3: three.');
  });

  it('groups the places that share a reason, in order of first appearance, with their pull requests', () => {
    const needsYou = [needs('AZ-1', 'src/a.ts', 'gate red', 24), needs('AZ-2', 'src/b.ts', 'other'), needs('AZ-3', 'src/c.ts', '  gate red ')];
    expect(text({ needsYou })).toBe('3 issues need you. src/a.ts line 3 (#24), src/c.ts line 3: gate red. src/b.ts line 3: other.');
  });

  it('keeps a full stop, an exclamation or a question mark, and adds one when missing', () => {
    const needsYou = [needs('AZ-1', 'a.ts', 'Done.'), needs('AZ-2', 'b.ts', 'Why?'), needs('AZ-3', 'c.ts', 'Stop!'), needs('AZ-4', 'd.ts', 'no stop')];
    expect(text({ needsYou })).toBe('4 issues need you. a.ts line 3: Done. b.ts line 3: Why? c.ts line 3: Stop! d.ts line 3: no stop.');
  });

  it('reads an empty reason as no reason recorded, and names an issue without a file by its key', () => {
    expect(text({ needsYou: [needs('AZ-9', '', '   ', 7)] })).toBe('1 issue needs you. AZ-9 (#7): no reason recorded.');
  });

  it('counts the attempts thrown away and gives each reason once', () => {
    expect(text({ undone: [undone('tests fail.')] })).toBe('1 attempt was thrown away before anything was pushed. Why: tests fail.');
    expect(text({ undone: [undone('tests fail'), undone(' tests fail. '), undone('lint'), undone('')] })).toBe(
      '4 attempts were thrown away before anything was pushed. Why: tests fail; lint; no reason recorded.',
    );
  });

  it('counts flaky suites, dropped issues, unresumed drills, restarts and repeated work, one and many', () => {
    expect(text({ flakySuites: 1 })).toBe("1 run of the target's test suite was red and then green on the same commit.");
    expect(text({ flakySuites: 2 })).toBe("2 runs of the target's test suite were red and then green on the same commit.");
    expect(text({ dropped: 1 })).toBe('1 queued issue was dropped because SonarQube no longer listed it as open.');
    expect(text({ dropped: 2 })).toBe('2 queued issues were dropped because SonarQube no longer listed them as open.');
    expect(text({ drills: [drill(false), drill(true)] })).toBe('The crew did not resume from 1 drill.');
    expect(text({ drills: [drill(false), drill(false)] })).toBe('The crew did not resume from 2 drills.');
    expect(text({ unplannedRestarts: 1 })).toBe('1 restart was not a drill.');
    expect(text({ unplannedRestarts: 2 })).toBe('2 restarts were not a drill.');
    expect(text({ repeated: 1 })).toBe('1 piece of finished work was done again.');
    expect(text({ repeated: 2 })).toBe('2 pieces of finished work were done again.');
  });

  it('joins every sentence with one space, in order', () => {
    const all = text({
      finished: false,
      needsYou: [needs('AZ-1', 'a.ts', 'r')],
      undone: [undone('u')],
      flakySuites: 1,
      dropped: 1,
      drills: [drill(false)],
      unplannedRestarts: 1,
      repeated: 1,
    });
    expect(all).toBe(
      [
        '1 issue needs you. a.ts line 3: r.',
        '1 attempt was thrown away before anything was pushed. Why: u.',
        "1 run of the target's test suite was red and then green on the same commit.",
        '1 queued issue was dropped because SonarQube no longer listed it as open.',
        'The crew did not resume from 1 drill.',
        '1 restart was not a drill.',
        '1 piece of finished work was done again.',
        'The night had not finished when this report was made.',
      ].join(' '),
    );
  });
});
