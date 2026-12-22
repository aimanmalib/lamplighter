import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXIT_OK, EXIT_USAGE } from '../src/cli-shared.js';
import { main } from '../src/cli.js';
import { verifyConfig, writeGoodNight } from './verify-night.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lamplighter-cli-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function io(): { out: string[]; err: string[]; io: { out: (line: string) => void; err: (line: string) => void } } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line) } };
}

describe('verify command', () => {
  it('is listed in the help', async () => {
    const h = io();
    expect(await main(['help'], h.io)).toBe(EXIT_OK);
    expect(h.out.some((line) => line.trim().startsWith('verify <night> [--offline]'))).toBe(true);
  });

  it('exits 2 without a night or with an unknown option', async () => {
    const h = io();
    expect(await main(['verify'], h.io, { loadConfig: () => verifyConfig() })).toBe(EXIT_USAGE);
    expect(h.err[0]).toBe('error: verify needs exactly one night');
    expect(await main(['verify', 'x', '--fast'], h.io, { loadConfig: () => verifyConfig() })).toBe(EXIT_USAGE);
    expect(await main(['verify', 'no-such-night-here'], h.io, { loadConfig: () => verifyConfig() })).toBe(EXIT_USAGE);
  });

  it('checks a good night offline: exit 0, the last line says nothing was asked', async () => {
    writeGoodNight(dir);
    const h = io();
    expect(await main(['verify', dir, '--offline'], h.io, { loadConfig: () => verifyConfig() })).toBe(EXIT_OK);
    expect(h.err).toEqual([]);
    expect(h.out.at(-1)).toBe('SonarQube and GitHub were not asked (--offline)');
  });
});
