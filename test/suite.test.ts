import { describe, expect, it } from 'vitest';
import type { LamplighterConfig } from '../src/config.js';
import { WITHHELD_MESSAGE } from '../src/steps.js';
import { failingTests, runSuite } from '../src/suite.js';
import type { CommandResult } from '../src/workspace.js';
import { testConfig } from './helpers.js';

describe('failingTests', () => {
  it('reads TAP lines, also indented, without the number and the directive', () => {
    const tap = ['TAP version 13', '# Subtest: sums', '    not ok 1 - adds up # took 12ms', 'not ok 2 - sums', 'ok 3 - halves', 'not ok 4', ''].join('\n');
    expect(failingTests(tap)).toEqual(['adds up', 'sums']);
  });

  it('reads spec lines without the duration', () => {
    const spec = ['▶ sums', '  ✖ adds up (12.3ms)', '  ✔ halves (0.4ms)', '✖ sums (13ms)', '✖ failing tests:', ''].join('\n');
    expect(failingTests(spec)).toEqual(['adds up', 'sums']);
  });

  it('skips TODO and SKIP directives', () => {
    expect(failingTests('not ok 1 - later # TODO not yet\nnot ok 2 - off # SKIP slow\nnot ok 3 - real # skip\nnot ok 4 - kept')).toEqual(['kept']);
  });

  it('lists each name once, at most max, each at most 80 characters', () => {
    const long = 'x'.repeat(100);
    expect(failingTests(`not ok 1 - a\n✖ a (1ms)\nnot ok 2 - ${long}`)).toEqual(['a', 'x'.repeat(80)]);
    expect(failingTests('not ok 1 - a\nnot ok 2 - b\nnot ok 3 - c', 2)).toEqual(['a', 'b']);
    expect(failingTests('all good\n')).toEqual([]);
  });

  it('withholds a name with an absolute path', () => {
    expect(failingTests('not ok 1 - reads /home/crew/secret.txt')).toEqual([WITHHELD_MESSAGE]);
  });
});

type Run = Pick<CommandResult, 'ok' | 'output' | 'timedOut'>;

function harness(results: Run[], reruns = 1) {
  const cfg: LamplighterConfig = testConfig();
  cfg.limits = { ...cfg.limits, suiteReruns: reruns };
  const commands: string[] = [];
  const events: Array<{ actor: string; event: string; data: Record<string, unknown> }> = [];
  const lines: string[] = [];
  const workspace = {
    run: async (command: string) => {
      commands.push(command);
      const next = results.shift();
      if (next === undefined) throw new Error('no more runs');
      return next as CommandResult;
    },
  };
  const journal = {
    append: (actor: string, event: string, data: Record<string, unknown> = {}) => {
      events.push({ actor, event, data });
      return undefined as never;
    },
    logLine: (actor: string, message: string) => {
      lines.push(`${actor}: ${message}`);
      return message;
    },
  };
  const run = () => runSuite({ config: cfg, workspace, journal }, { label: 'AZ-1', actor: 'fixer', failure: 'the suite fails' });
  return { cfg, commands, events, lines, run };
}

const GREEN: Run = { ok: true, output: '', timedOut: false };
const RED: Run = { ok: false, output: 'not ok 1 - adds up\n', timedOut: false };

describe('runSuite', () => {
  it('runs a green suite once', async () => {
    const h = harness([GREEN]);
    expect(await h.run()).toEqual({ flaky: 0 });
    expect(h.commands).toEqual([h.cfg.target.test]);
    expect(h.events).toEqual([]);
  });

  it('journals a red run that is green when repeated as flaky', async () => {
    const h = harness([RED, GREEN]);
    expect(await h.run()).toEqual({ flaky: 1 });
    expect(h.commands).toHaveLength(2);
    expect(h.events).toEqual([{ actor: 'fixer', event: 'suite.flaky', data: { label: 'AZ-1', tests: ['adds up'], repeats: 1 } }]);
    expect(h.lines).toEqual(['fixer: suite failed 1 of 2 runs on the same commit: adds up']);
  });

  it('names no test when the output has none', async () => {
    const h = harness([{ ...RED, output: 'AssertionError' }, GREEN]);
    await h.run();
    expect(h.lines).toEqual(['fixer: suite failed 1 of 2 runs on the same commit: no test named']);
  });

  it('refuses a suite that is red twice, naming the failing tests', async () => {
    const h = harness([RED, { ...RED, output: 'not ok 1 - adds up\nnot ok 2 - halves\ntrace' }]);
    expect(await h.run()).toEqual({
      flaky: 0,
      problem: { reason: 'the suite fails (adds up, halves)', output: 'Failing tests: adds up, halves\nnot ok 1 - adds up\nnot ok 2 - halves\ntrace' },
    });
    expect(h.events).toEqual([]);
  });

  it('keeps the reason without names and does not repeat with suiteReruns 0', async () => {
    const h = harness([{ ...RED, output: 'boom' }, GREEN], 0);
    expect(await h.run()).toEqual({ flaky: 0, problem: { reason: 'the suite fails', output: 'Failing tests: no test named\nboom' } });
    expect(h.commands).toHaveLength(1);
  });

  it('counts every red run before a green repeat', async () => {
    const h = harness([RED, RED, GREEN], 2);
    expect(await h.run()).toEqual({ flaky: 2 });
    expect(h.events[0]!.data).toEqual({ label: 'AZ-1', tests: ['adds up'], repeats: 2 });
  });

  it('throws when a run, also a repeat, runs out of time', async () => {
    const timedOut: Run = { ok: false, output: '', timedOut: true };
    await expect(harness([timedOut]).run()).rejects.toThrow('the test suite did not finish within');
    await expect(harness([RED, timedOut]).run()).rejects.toThrow('the test suite did not finish within');
  });
});
