import { describe, expect, it } from 'vitest';
import { safeMessage, STEP_ACTORS, stepNumber, STEPS, taskId, WITHHELD_MESSAGE } from '../src/steps.js';
import { fakeIssue } from './crew-fakes.js';

describe('steps', () => {
  it('lists the six steps with their actors and 1-based numbers', () => {
    expect(STEPS).toEqual(['brief', 'pin', 'fix', 'verify', 'merge', 'record']);
    expect(STEPS.map((s) => STEP_ACTORS[s])).toEqual(['planner', 'fixer', 'fixer', 'verifier', 'gatekeeper', 'verifier']);
    expect(STEPS.map((s) => stepNumber(s))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('names a task by issue key and base sha', () => {
    expect(taskId({ issue: fakeIssue('AX-9'), baseSha: 'abc' })).toBe('AX-9@abc');
  });
});

describe('safeMessage', () => {
  it.each([
    ['plain message', new Error('gate is ERROR'), 'gate is ERROR'],
    ['non-error value', 42, '42'],
    ['relative path', new Error('cannot read src/a.ts'), 'cannot read src/a.ts'],
    ['web URL', new Error('GET https://sonar.example/api/issues/search failed'), 'GET https://sonar.example/api/issues/search failed'],
    ['web URL with home in it', new Error('see https://example.com/home/x'), 'see https://example.com/home/x'],
    ['a lone slash', new Error('3 / 4 done'), '3 / 4 done'],
  ])('keeps a %s', (_name, error, expected) => {
    expect(safeMessage(error)).toBe(expected);
  });

  it.each([
    ['leading absolute path', new Error('/srv/x is missing')],
    ['mid-sentence quoted path', new Error("ENOENT: no such file or directory, open '/srv/x'")],
    ['path in parentheses', new Error('failed (/opt/lamplighter/state)')],
    ['home folder', new Error('tilde ~/secrets.env')],
    ['Windows path', new Error('cannot open C:\\Users\\x')],
    ['users folder inside a word', new Error('at file:/Users/x/a.js')],
  ])('withholds a %s', (_name, error) => {
    expect(safeMessage(error)).toBe(WITHHELD_MESSAGE);
  });
});
