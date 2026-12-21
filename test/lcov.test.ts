import { describe, expect, it } from 'vitest';
import { coversRange, parseLcov } from '../src/lcov.js';

const TRACE = [
  'TN:',
  'SF:./lib\\parse.js',
  'FN:1,parse',
  'DA:1,1',
  'DA:2,0',
  'DA:3,4',
  'end_of_record',
  'SF:lib/other.js',
  'DA:10,2',
  'end_of_record',
  'DA:99,1',
  'SF:lib/parse.js',
  'DA:2,3',
  'DA:5,0',
  'DA:bad,1',
  'end_of_record',
  '',
].join('\r\n');

describe('parseLcov', () => {
  it('merges a file listed twice, normalizes paths and ignores lines outside a record', () => {
    const lcov = parseLcov(TRACE);
    expect([...lcov.keys()]).toEqual(['lib/parse.js', 'lib/other.js']);
    expect(Object.fromEntries(lcov.get('lib/parse.js') ?? [])).toEqual({ 1: 1, 2: 3, 3: 4, 5: 0 });
    expect(Object.fromEntries(lcov.get('lib/other.js') ?? [])).toEqual({ 10: 2 });
  });

  it('returns an empty map for empty text', () => {
    expect(parseLcov('').size).toBe(0);
  });
});

describe('coversRange', () => {
  const lcov = parseLcov(TRACE);

  it('is covered when every measured line was hit', () => {
    expect(coversRange(lcov, 'lib/parse.js', { start: 1, end: 4 })).toEqual({ covered: true, measured: 3, missed: [] });
    expect(coversRange(lcov, './lib/parse.js', { start: 2, end: 2 }).covered).toBe(true);
  });

  it('lists missed lines', () => {
    expect(coversRange(lcov, 'lib/parse.js', { start: 3, end: 6 })).toEqual({ covered: false, measured: 2, missed: [5] });
  });

  it('is not covered without a measured line or without the file', () => {
    expect(coversRange(lcov, 'lib/parse.js', { start: 6, end: 9 })).toEqual({ covered: false, measured: 0, missed: [] });
    expect(coversRange(lcov, 'lib/none.js', { start: 1, end: 9 })).toEqual({ covered: false, measured: 0, missed: [] });
  });
});
