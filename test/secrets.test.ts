import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lastAssignment, readSecret, redact, SecretError } from '../src/secrets.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lamplighter-secrets-'));
  file = join(dir, 'secrets.env');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readSecret', () => {
  it('prefers a non-empty environment value', () => {
    writeFileSync(file, 'TOKEN=from-file\n');
    expect(readSecret('TOKEN', { env: { TOKEN: 'from-env' }, file })).toBe('from-env');
    expect(readSecret('TOKEN', { env: { TOKEN: '' }, file })).toBe('from-file');
  });

  it('reads the last assignment, with export, quotes and CRLF', () => {
    writeFileSync(file, '# c\nTOKEN=first\r\nOTHER=x\nexport TOKEN="se=cr et"\r\n');
    expect(readSecret('TOKEN', { env: {}, file })).toBe('se=cr et');
    writeFileSync(file, "TOKEN='single'\n");
    expect(readSecret('TOKEN', { env: {}, file })).toBe('single');
    writeFileSync(file, 'TOKEN="mismatched\'\n');
    expect(readSecret('TOKEN', { env: {}, file })).toBe('"mismatched\'');
  });

  it('never executes the file', () => {
    writeFileSync(file, 'TOKEN=$(touch pwned)\n');
    expect(readSecret('TOKEN', { env: {}, file })).toBe('$(touch pwned)');
    expect(lastAssignment('TOKENX=1\nTOKEN = 2', 'TOKEN')).toBe('2');
  });

  it('throws SecretError naming the variable, not a value or the path', () => {
    writeFileSync(file, 'OTHER=leak-me\nTOKEN=\n');
    for (const opts of [{ env: {}, file }, { env: {} }, { env: {}, file: join(dir, 'missing.env') }]) {
      try {
        readSecret('TOKEN', opts);
        throw new Error('expected a SecretError');
      } catch (err) {
        expect(err).toBeInstanceOf(SecretError);
        const message = (err as Error).message;
        expect(message).toContain('TOKEN');
        expect(message).not.toContain('leak-me');
        expect(message).not.toContain(dir);
      }
    }
  });

  it('rejects a bad name', () => {
    expect(() => readSecret('A-B', { env: {} })).toThrow(SecretError);
  });

  it('defaults to process.env', () => {
    process.env.LAMPLIGHTER_TEST_SECRET = 'x1';
    try {
      expect(readSecret('LAMPLIGHTER_TEST_SECRET')).toBe('x1');
    } finally {
      delete process.env.LAMPLIGHTER_TEST_SECRET;
    }
  });
});

describe('redact', () => {
  it('replaces every non-empty secret, longest first', () => {
    expect(redact('a abc abc b', ['abc', '', undefined, 'abcd'])).toBe('a *** *** b');
    expect(redact('xabcdx', ['abc', 'abcd'])).toBe('x***x');
    expect(redact('plain')).toBe('plain');
  });
});
