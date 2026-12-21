import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fillPin, fixProblem, pinFileFor, pinProblem, type FixRules } from '../src/guards.js';
import type { FileChange } from '../src/workspace.js';
import { testConfig } from './helpers.js';

const PIN = 'test/pin-s1481-abcd1234.test.mjs';
const change = (file: string, over: Partial<FileChange> = {}): FileChange => ({ file, status: 'M', added: 1, deleted: 1, binary: false, ...over });

describe('pinProblem', () => {
  const rules = { pinFile: PIN, limits: { maxPinLines: 10 } };

  it('accepts exactly one new small text pin file', () => {
    expect(pinProblem([change(PIN, { status: 'A', added: 10, deleted: 0 })], rules)).toBeUndefined();
  });

  it.each<[string, FileChange[], string]>([
    ['no change', [], `the pin test ${PIN} was not written`],
    ['another file', [change(PIN, { status: 'A' }), change('lib/a.js')], `lib/a.js changed; only the pin test ${PIN} may change`],
    ['only another file', [change('test/other.mjs', { status: 'A' })], 'test/other.mjs changed'],
    ['a modified pin', [change(PIN)], `${PIN} must be a new file (status M)`],
    ['a binary pin', [change(PIN, { status: 'A', binary: true })], `${PIN} is binary`],
    ['a long pin', [change(PIN, { status: 'A', added: 11 })], `${PIN} has 11 lines; at most 10 are allowed`],
  ])('rejects %s', (_name, changes, reason) => {
    expect(pinProblem(changes, rules)).toContain(reason);
  });
});

describe('fixProblem', () => {
  const rules: FixRules = {
    issue: { file: 'lib/a.js', startLine: 10, endLine: 12 },
    pinFile: PIN,
    sources: ['lib/', 'src'],
    limits: { maxChangedFiles: 2, maxChangedLines: 6 },
  };

  it('accepts a small fix of the issue lines', () => {
    expect(fixProblem([change('lib/a.js'), change('src/b.js', { added: 2, deleted: 2 })], [{ start: 12, end: 13 }], rules)).toBeUndefined();
    expect(fixProblem([change('lib/a.js')], [{ start: 9, end: 10 }], rules)).toBeUndefined();
    expect(fixProblem([change('src')], [{ start: 10, end: 10 }], { ...rules, issue: { file: 'src', startLine: 10, endLine: undefined } })).toBeUndefined();
  });

  it.each<[string, FileChange[], string]>([
    ['no change', [], 'the fix changed no file'],
    ['the pin file', [change('lib/a.js'), change(PIN)], `${PIN} is the pin test`],
    ['a file outside the sources', [change('lib/a.js'), change('srcx/b.js')], 'srcx/b.js is outside the source folders (lib/, src)'],
    ['a binary file', [change('lib/a.js', { binary: true })], 'lib/a.js is binary'],
    ['an added file', [change('lib/a.js'), change('lib/new.js', { status: 'A' })], 'lib/new.js must be modified'],
    ['a deleted file', [change('lib/a.js', { status: 'D' })], '(status D)'],
    ['too many files', [change('lib/a.js'), change('lib/b.js'), change('lib/c.js')], '3 files changed; at most 2'],
    ['too many lines', [change('lib/a.js', { added: 4, deleted: 3 })], '7 lines changed; at most 6'],
    ['missing issue file', [change('lib/b.js')], 'lib/a.js is not changed'],
  ])('rejects %s', (_name, changes, reason) => {
    expect(fixProblem(changes, [{ start: 10, end: 10 }], rules)).toContain(reason);
  });

  it('needs a hunk inside the issue lines', () => {
    expect(fixProblem([change('lib/a.js')], [{ start: 1, end: 9 }, { start: 13, end: 14 }], rules)).toBe('no changed line in lib/a.js lines 10-12');
    expect(fixProblem([change('lib/a.js')], [], rules)).toBe('no changed line in lib/a.js lines 10-12');
    const noLines = { ...rules, issue: { file: 'lib/a.js', startLine: undefined, endLine: undefined } };
    expect(fixProblem([change('lib/a.js')], [{ start: 1, end: 9 }], noLines)).toBe('the issue in lib/a.js has no line range to change');
  });
});

describe('pinFileFor and fillPin', () => {
  it('builds the slug from the rule and the hashed key', () => {
    const key = 'AZ_x:Key/1';
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 8);
    const file = pinFileFor(testConfig(), { key, rule: 'typescript:S1481' });
    expect(file).toBe(`test/pin-s1481-${hash}.test.mjs`);
    expect(pinFileFor(testConfig(), { key, rule: 'Weird_Repo:Rule.X' })).toBe(`test/pin-rule-x-${hash}.test.mjs`);
  });

  it('fills every {pinFile}', () => {
    expect(fillPin('node --test {pinFile} && cat {pinFile}', 'test/p.mjs')).toBe('node --test test/p.mjs && cat test/p.mjs');
  });
});
