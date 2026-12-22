import { describe, expect, it } from 'vitest';
import { EXIT_USAGE } from '../src/cli-shared.js';
import { main, USAGE } from '../src/cli.js';
import { testConfig } from './helpers.js';

function io(): { out: string[]; err: string[]; io: { out(line: string): void; err(line: string): void } } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line) } };
}

describe('cli: plug and ledger', () => {
  it('lists plug and ledger in the usage, never the hidden plug-crew', () => {
    expect(USAGE.some((line) => line.trimStart().startsWith('plug [--step 1..6] [--times n] [--keep]'))).toBe(true);
    expect(USAGE.some((line) => line.trimStart().startsWith('ledger '))).toBe(true);
    expect(USAGE.some((line) => line.includes('plug-crew'))).toBe(false);
  });

  it.each([[['plug', '--step', '9']], [['plug', '--times', '0']], [['plug', '--fast']], [['ledger', 'extra']]])(
    'answers %j with a usage error',
    async (argv) => {
      const cfg = testConfig();
      cfg.plug = { stepMs: 10, step: 4 };
      const t = io();
      expect(await main(argv, t.io, { loadConfig: () => cfg })).toBe(EXIT_USAGE);
      expect(t.err[0]).toMatch(/^error: /);
      expect(t.out).toEqual([]);
    },
  );

  it('needs exactly one folder for the hidden plug-crew', async () => {
    const t = io();
    expect(await main(['plug-crew'], t.io)).toBe(EXIT_USAGE);
  });
});
