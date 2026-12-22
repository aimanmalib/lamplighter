import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BUDGET_USED, createFixer, feedbackText, SHELL_RULE } from '../src/agents/fixer.js';
import type { LamplighterConfig } from '../src/config.js';
import { fillPin, pinFileFor, pinSlug } from '../src/guards.js';
import { effectKey, Journal, type JsonObject, type OnceHandlers } from '../src/journal.js';
import type { StepContext, StepResults } from '../src/steps.js';
import { fakeTirion, FIXED_SOURCE, journalText, makeTarget, passingRun, pinText, redSuite, seedTarget, SOURCE, stepContext } from './target-repo.js';
import { targetConfig, timeOutOnce, tirionOk, TOKEN, type Seed, type Target, type TirionAction } from './target-repo.js';

let seed: Seed;
let cfg: LamplighterConfig;
let t: Target;
let pinFile: string;

const BRIEF: JsonObject = { brief: 'Replace the index loop with for...of; keep the sum. Test with [1, 2, 3] and [].', words: 16, reason: 'Safe.' };

function put(dir: string, file: string, text: string): void {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function fixerWith(actions: TirionAction[], journal: Journal = t.journal) {
  const tirion = fakeTirion(actions);
  return { tirion, fixer: createFixer({ config: cfg, workspace: t.workspace, tirion, journal }) };
}

/** Tirion's `tirion.finished` entry as `TirionFixer` journals it before the snapshot, then `put`. */
function journalledPut(journal: Journal, sessionId: string, file: string, text: string): TirionAction {
  return (dir, input) => {
    journal.append('fixer', 'tirion.finished', { label: input.label, sessionId });
    put(dir, file, text);
    return tirionOk(sessionId);
  };
}

/** A context whose effects append `effect.started` and then die, before or after `act`. */
function crashingContext(step: 'pin' | 'fix', results: StepResults, when: 'before-act' | 'after-act', meanwhile?: () => void, journal = t.journal): StepContext {
  return {
    task: t.task, step, results,
    effect: async <T>(name: string, handlers: OnceHandlers<T>): Promise<T> => {
      journal.append('fixer', 'effect.started', { key: effectKey(t.task.issue.key, t.baseSha, `${step}.${name}`) });
      if (when === 'after-act') await handlers.act();
      meanwhile?.();
      throw new Error('plug pulled');
    },
  };
}

const refused = (journal: Journal) => journal.entries().filter((e) => e.event === 'attempt.refused').map((e) => e.data.reason);

function expectCleanJournal(): void {
  const text = journalText(t);
  expect(text).not.toContain(t.root);
  expect(text).not.toContain(TOKEN);
}

beforeAll(async () => {
  seed = await seedTarget(targetConfig());
});

afterAll(() => seed.cleanup());

beforeEach(async () => {
  cfg = targetConfig();
  t = await makeTarget(cfg, seed);
  pinFile = pinFileFor(cfg, t.task.issue);
});

afterEach(() => t.cleanup());

describe('pin', () => {
  const results: StepResults = { brief: BRIEF };

  it('commits one pin that passes alone and executes the lines', async () => {
    const { tirion, fixer } = fixerWith([(dir) => put(dir, pinFile, pinText(3, 5))]);
    const out = await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(out).toEqual({ status: 'done', data: { commit: expect.stringMatching(/^[0-9a-f]{40}$/), file: pinFile, sessionId: 'session-1', attempts: 1 } });
    const commit = (out as { data: JsonObject }).data.commit as string;
    const ref = `refs/lamplighter/${pinSlug(t.task.issue)}/${t.baseSha.slice(0, 12)}/pin-1`;
    expect(t.git('rev-parse', ref)).toBe(commit);
    expect(t.git('rev-parse', `${commit}^`)).toBe(t.baseSha);
    const message = t.git('log', '-1', '--format=%B', commit);
    expect(message).toContain(`Pin lib/a.js before fixing ${t.task.issue.rule}\n\nSonar-Issue: ${t.task.issue.key}\nTirion-Session: session-1`);
    const input = tirion.inputs[0]!;
    expect(input).toMatchObject({ label: t.task.issue.key, worktree: t.dir, relativeWorktree: cfg.paths.workspace });
    expect(input.brief).toContain(BRIEF.brief as string);
    expect(input.brief).toContain(`only command you may run is: node ${pinFile}`);
    expect(input.brief).toContain(SHELL_RULE);
    expect(SHELL_RULE).toBe('- Read and search with your file tools, not with the shell; anything else in the shell is refused.');
    expect(input.brief).toContain('lib/a.js, lines 3-5');
    expectCleanJournal();
  });

  it('gives the second attempt the feedback, from a clean tree', async () => {
    const seen: boolean[] = [];
    const { tirion, fixer } = fixerWith([
      (dir) => put(dir, pinFile, pinText(9, 10)),
      (dir) => {
        seen.push(existsSync(join(dir, pinFile)));
        put(dir, pinFile, pinText(3, 5));
      },
    ]);
    const out = await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(out).toMatchObject({ status: 'done', data: { attempts: 2, sessionId: 'session-2' } });
    expect(seen).toEqual([false]);
    expect(tirion.inputs[0]!.brief).not.toContain('previous attempt was refused');
    expect(tirion.inputs[1]!.brief).toContain('previous attempt was refused');
    expect(tirion.inputs[1]!.brief).toContain('the pin test does not execute lines 3, 4, 5 of lib/a.js lines 3-5');
  });

  it('refuses a pin that passes but does not reach the lines', async () => {
    const { tirion, fixer } = fixerWith([(dir) => put(dir, pinFile, pinText(9, 10))]);
    const out = await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: 'unpinnable: the pin test does not execute lines 3, 4, 5 of lib/a.js lines 3-5' });
    expect(tirion.inputs).toHaveLength(cfg.limits.pinAttempts);
  });

  it('refuses a pin that fails on the current code and feeds back its output', async () => {
    cfg.limits.feedbackLines = 30;
    const { tirion, fixer } = fixerWith([(dir) => put(dir, pinFile, pinText(3, 5, "assert.equal(total([1]), 2, 'pin-mismatch');"))]);
    const out = await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you', reason: 'unpinnable: the pin test fails on the current code' });
    expect(tirion.inputs[1]!.brief).toContain('Last lines of the output');
    expect(tirion.inputs[1]!.brief).toContain('pin-mismatch');
    expectCleanJournal();
  });

  it('refuses a pin step that changes a source file too', async () => {
    passingRun(t);
    const { fixer } = fixerWith([
      (dir) => {
        put(dir, pinFile, pinText(3, 5));
        put(dir, 'lib/a.js', FIXED_SOURCE);
      },
    ]);
    const out = await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you', reason: `unpinnable: lib/a.js changed; only the pin test ${pinFile} may change` });
  });

  it('stops when Tirion fails or changes nothing', async () => {
    const failed = { ...tirionOk('s-x'), ok: false, needsYou: true, reason: 'tirion exited 3' };
    const { tirion, fixer } = fixerWith([() => failed, () => undefined]);
    const out = await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: 'unpinnable: Tirion changed nothing' });
    expect(tirion.inputs[1]!.brief).toContain('tirion exited 3');
  });

  it('does not run Tirion once the task budget is used up', async () => {
    passingRun(t);
    t.journal.append('planner', 'planner.finished', { label: t.task.issue.key, costUsdMicros: cfg.night.maxUsdPerTask * 1e6 });
    const { tirion, fixer } = fixerWith([(dir) => put(dir, pinFile, pinText(3, 5))]);
    const out = await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: `unpinnable: ${BUDGET_USED}` });
    expect(tirion.inputs).toHaveLength(0);
    expect(t.journal.entries().filter((e) => e.event === 'effect.started')).toHaveLength(1);
  });

  it('reuses the commit of a run that crashed after the snapshot', async () => {
    passingRun(t);
    const first = fixerWith([journalledPut(t.journal, 'session-1', pinFile, pinText(3, 5))]);
    await expect(first.fixer.pin(crashingContext('pin', results, 'after-act'))).rejects.toThrow('plug pulled');
    const landed = t.git('rev-parse', `refs/lamplighter/${pinSlug(t.task.issue)}/${t.baseSha.slice(0, 12)}/pin-1`);
    const reopened = Journal.open(t.journalDir);
    const key = effectKey(t.task.issue.key, t.baseSha, 'pin.tirion-1');
    expect(reopened.effectState(key).state).toBe('started');
    const again = fixerWith([() => { throw new Error('Tirion must not run again'); }], reopened);
    const out = await again.fixer.pin(stepContext(reopened, t.task, 'pin', results));
    expect(out).toEqual({ status: 'done', data: { commit: landed, file: pinFile, sessionId: 'session-1', attempts: 1 } });
    expect(again.tirion.inputs).toHaveLength(0);
    expect(reopened.entries().at(-1)).toMatchObject({ event: 'effect.done', data: { key, reconciled: true } });
    expectCleanJournal();
  });

  it('ignores a ref left by a run of another journal and runs Tirion again', async () => {
    passingRun(t);
    const earlier = fixerWith([journalledPut(t.journal, 'session-earlier', pinFile, pinText(3, 5))]);
    await expect(earlier.fixer.pin(crashingContext('pin', results, 'after-act'))).rejects.toThrow('plug pulled');
    const ref = `refs/lamplighter/${pinSlug(t.task.issue)}/${t.baseSha.slice(0, 12)}/pin-1`;
    const left = t.git('rev-parse', ref);
    const tonightDir = join(t.root, 'run-tonight');
    const tonight = Journal.open(tonightDir);
    const first = fixerWith([], tonight);
    await expect(first.fixer.pin(crashingContext('pin', results, 'before-act', undefined, tonight))).rejects.toThrow('plug pulled');
    const reopened = Journal.open(tonightDir);
    const again = fixerWith([journalledPut(reopened, 'session-tonight', pinFile, pinText(3, 5))], reopened);
    const out = await again.fixer.pin(stepContext(reopened, t.task, 'pin', results));
    expect(again.tirion.inputs).toHaveLength(1);
    expect(out).toMatchObject({ status: 'done', data: { sessionId: 'session-tonight', attempts: 1 } });
    const commit = (out as { data: JsonObject }).data.commit as string;
    expect(commit).not.toBe(left);
    expect(t.git('rev-parse', ref)).toBe(commit);
    const key = effectKey(t.task.issue.key, t.baseSha, 'pin.tirion-1');
    const done = reopened.entries().filter((e) => e.event === 'effect.done' && e.data.key === key);
    expect(done.map((e) => e.data.reconciled ?? false)).toEqual([false]);
  });

  it('runs Tirion again from a clean tree when the crash came before the snapshot', async () => {
    passingRun(t);
    const first = fixerWith([]);
    const halfway = (): void => {
      put(t.dir, pinFile, 'half written');
      put(t.dir, 'lib/a.js', `${SOURCE}// half edited\n`);
    };
    await expect(first.fixer.pin(crashingContext('pin', results, 'before-act', halfway))).rejects.toThrow('plug pulled');
    const reopened = Journal.open(t.journalDir);
    const seen: string[] = [];
    const again = fixerWith(
      [
        (dir) => {
          seen.push(existsSync(join(dir, pinFile)) ? 'pin present' : 'no pin', t.read('lib/a.js') === SOURCE ? 'source clean' : 'source dirty');
          put(dir, pinFile, pinText(3, 5));
        },
      ],
      reopened,
    );
    const out = await again.fixer.pin(stepContext(reopened, t.task, 'pin', results));
    expect(out).toMatchObject({ status: 'done', data: { attempts: 1 } });
    expect(seen).toEqual(['no pin', 'source clean']);
  });

  it('throws when no brief was handed over', async () => {
    const { fixer } = fixerWith([]);
    await expect(fixer.pin(stepContext(t.journal, t.task, 'pin', {}))).rejects.toThrow('handed over no brief');
  });
});

describe('fix', () => {
  let results: StepResults;
  let pin: string;

  beforeEach(async () => {
    put(t.dir, pinFile, pinText(3, 5));
    pin = (await t.workspace.snapshot({ parent: t.baseSha, ref: 'refs/lamplighter/test/pin', message: 'pin' }))!;
    results = { brief: BRIEF, pin: { commit: pin, file: pinFile, sessionId: 'session-p', attempts: 1 } };
  });

  it('commits the smallest fix on the pin commit', async () => {
    const { tirion, fixer } = fixerWith([(dir) => put(dir, 'lib/a.js', FIXED_SOURCE)]);
    const out = await fixer.fix(stepContext(t.journal, t.task, 'fix', results));
    expect(out).toEqual({
      status: 'done',
      data: { commit: expect.stringMatching(/^[0-9a-f]{40}$/), files: ['lib/a.js'], changedLines: 4, sessionId: 'session-1', attempts: 1 },
    });
    const commit = (out as { data: JsonObject }).data.commit as string;
    expect(t.git('rev-parse', `${commit}^`)).toBe(pin);
    expect(t.git('log', '-1', '--format=%s', commit)).toBe(`Fix ${t.task.issue.rule} in lib/a.js`);
    const prompt = tirion.inputs[0]!.brief;
    expect(prompt).toContain(t.task.issue.message);
    expect(prompt).toContain('Touch no test');
    expect(prompt).toContain(SHELL_RULE);
    expect(prompt).toContain(`at most ${cfg.limits.maxChangedFiles} files and ${cfg.limits.maxChangedLines} changed lines`);
    expectCleanJournal();
  });

  const extraLines = Array.from({ length: 12 }, (_, i) => `export const extra${i} = ${i};`).join('\n');
  /** The last column: the case is about the target's own commands, which then really run. */
  const refusals: Array<[string, TirionAction, string, boolean]> = [
    ['edits the pin file', (dir) => { put(dir, 'lib/a.js', FIXED_SOURCE); put(dir, pinFileFor(cfg, t.task.issue), pinText(3, 5, '// more')); }, 'is the pin test; a fix may not change it', false],
    ['edits a test', (dir) => { put(dir, 'lib/a.js', FIXED_SOURCE); put(dir, 'test/a.test.mjs', '// gone\n'); }, 'test/a.test.mjs is outside the source folders', false],
    ['edits package.json', (dir) => { put(dir, 'lib/a.js', FIXED_SOURCE); put(dir, 'package.json', '{}\n'); }, 'package.json is outside the source folders', false],
    ['changes too many lines', (dir) => put(dir, 'lib/a.js', `${FIXED_SOURCE}${extraLines}\n`), 'lines changed; at most', false],
    ['misses the issue lines', (dir) => put(dir, 'lib/a.js', SOURCE.replace('n / 2', 'n * 0.5')), 'no changed line in lib/a.js lines 3-5', false],
    ['adds a suppression comment', (dir) => put(dir, 'lib/a.js', SOURCE.replace('i++) {', 'i++) { // NOSONAR')), 'adds a NOSONAR comment', false],
    ['breaks the test suite', (dir) => put(dir, 'lib/a.js', FIXED_SOURCE.replace('sum += item;', 'sum += item * 2;')), 'the test suite fails with the fix', true],
  ];

  it.each(refusals)('refuses a fixer that %s', async (_name, action, reason, realCommands) => {
    if (!realCommands) passingRun(t);
    cfg.limits.fixAttempts = 1;
    const { fixer } = fixerWith([action]);
    const out = await fixer.fix(stepContext(t.journal, t.task, 'fix', results));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you' });
    expect((out as { reason: string }).reason).toMatch(/^no acceptable fix: /);
    expect((out as { reason: string }).reason).toContain(reason);
  });

  it('takes a fix whose suite is red once and green when repeated, and journals it as flaky', async () => {
    const commands = redSuite(t, cfg.target.test, 1);
    cfg.limits.fixAttempts = 1;
    const out = await fixerWith([(dir) => put(dir, 'lib/a.js', FIXED_SOURCE)]).fixer.fix(stepContext(t.journal, t.task, 'fix', results));
    expect(out).toMatchObject({ status: 'done', data: { attempts: 1 } });
    expect(commands.filter((c) => c === cfg.target.test)).toHaveLength(2);
    const flaky = t.journal.entries().filter((e) => e.event === 'suite.flaky');
    expect(flaky.map((e) => ({ actor: e.actor, ...e.data }))).toEqual([{ actor: 'fixer', label: t.task.issue.key, tests: ['adds up'], repeats: 1 }]);
  });

  it('refuses a fix whose suite is red twice and names the failing test in the next prompt', async () => {
    redSuite(t, cfg.target.test, 2, 'TAP version 13\nnot ok 1 - adds up\nnot ok 2 - halves # SKIP\n');
    const { tirion, fixer } = fixerWith([(dir) => put(dir, 'lib/a.js', FIXED_SOURCE)]);
    const out = await fixer.fix(stepContext(t.journal, t.task, 'fix', results));
    expect(out).toMatchObject({ status: 'done', data: { attempts: 2 } });
    expect(refused(t.journal)).toEqual(['the test suite fails with the fix (adds up)']);
    expect(tirion.inputs[1]!.brief).toContain('the test suite fails with the fix (adds up)\n\nFailing tests: adds up\n');
  });

  it('throws when no pin commit was handed over', async () => {
    const { fixer } = fixerWith([]);
    await expect(fixer.fix(stepContext(t.journal, t.task, 'fix', { brief: BRIEF }))).rejects.toThrow('step pin handed over no commit');
  });
});

describe('attempt.refused', () => {
  const results: StepResults = { brief: BRIEF };

  function refusals(journal: Journal): JsonObject[] {
    return journal.entries().filter((e) => e.event === 'attempt.refused').map((e) => ({ actor: e.actor, ...e.data }));
  }

  it('journals every refused attempt once', async () => {
    cfg.limits.pinAttempts = 2;
    const { fixer } = fixerWith([(dir) => put(dir, pinFile, pinText(9, 10)), () => undefined]);
    await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(refusals(t.journal)).toEqual([
      { actor: 'fixer', label: t.task.issue.key, step: 'pin', attempt: 1, reason: 'the pin test does not execute lines 3, 4, 5 of lib/a.js lines 3-5' },
      { actor: 'fixer', label: t.task.issue.key, step: 'pin', attempt: 2, reason: 'Tirion changed nothing' },
    ]);
    const reopened = Journal.open(t.journalDir);
    const again = fixerWith([], reopened);
    const out = await again.fixer.pin(stepContext(reopened, t.task, 'pin', results));
    expect(out).toMatchObject({ status: 'stop', outcome: 'needs-you' });
    expect(again.tirion.inputs).toHaveLength(0);
    expect(refusals(reopened)).toHaveLength(2);
  });

  it('does not journal a refusal twice when the handler runs again after a crash', async () => {
    cfg.limits.pinAttempts = 2;
    const first = fixerWith([
      (dir) => put(dir, pinFile, pinText(9, 10)),
      () => {
        throw new Error('plug pulled');
      },
    ]);
    await expect(first.fixer.pin(stepContext(t.journal, t.task, 'pin', results))).rejects.toThrow('plug pulled');
    expect(refusals(t.journal)).toHaveLength(1);
    const reopened = Journal.open(t.journalDir);
    const again = fixerWith([(dir) => put(dir, pinFile, pinText(3, 5))], reopened);
    const out = await again.fixer.pin(stepContext(reopened, t.task, 'pin', results));
    expect(out).toMatchObject({ status: 'done', data: { attempts: 2 } });
    expect(again.tirion.inputs).toHaveLength(1);
    expect(refusals(reopened)).toEqual([
      { actor: 'fixer', label: t.task.issue.key, step: 'pin', attempt: 1, reason: 'the pin test does not execute lines 3, 4, 5 of lib/a.js lines 3-5' },
    ]);
  });

  it('journals a refused fix attempt with its step', async () => {
    passingRun(t);
    put(t.dir, pinFile, pinText(3, 5));
    const pin = (await t.workspace.snapshot({ parent: t.baseSha, ref: 'refs/lamplighter/test/pin', message: 'pin' }))!;
    cfg.limits.fixAttempts = 1;
    const { fixer } = fixerWith([(dir) => put(dir, 'lib/a.js', SOURCE.replace('i++) {', 'i++) { // NOSONAR'))]);
    await fixer.fix(stepContext(t.journal, t.task, 'fix', { ...results, pin: { commit: pin, file: pinFile, sessionId: 's', attempts: 1 } }));
    expect(refusals(t.journal)).toMatchObject([{ step: 'fix', attempt: 1, reason: expect.stringContaining('NOSONAR') }]);
  });

  it('journals nothing when the budget is used up', async () => {
    t.journal.append('planner', 'planner.finished', { label: t.task.issue.key, costUsdMicros: cfg.night.maxUsdPerTask * 1e6 });
    const { fixer } = fixerWith([(dir) => put(dir, pinFile, pinText(3, 5))]);
    await fixer.pin(stepContext(t.journal, t.task, 'pin', results));
    expect(refusals(t.journal)).toEqual([]);
  });
});

describe('a command that runs out of time', () => {
  it.each(['pin', 'fix'] as const)('fails step %s, refuses nothing, and a new process checks the same commit', async (step) => {
    passingRun(t);
    const results: StepResults = { brief: BRIEF };
    if (step === 'fix') {
      put(t.dir, pinFile, pinText(3, 5));
      const pin = (await t.workspace.snapshot({ parent: t.baseSha, ref: 'refs/lamplighter/test/pin', message: 'pin' }))!;
      results.pin = { commit: pin, file: pinFile, sessionId: 's', attempts: 1 };
    }
    const [command, name, file, text] =
      step === 'pin'
        ? [fillPin(cfg.target.pinCoverage, pinFile), 'the coverage run of the pin test', pinFile, pinText(3, 5)]
        : [cfg.target.test, 'the test suite', 'lib/a.js', FIXED_SOURCE];
    const heads = timeOutOnce(t, command);
    const first = fixerWith([(dir) => put(dir, file, text)]);
    await expect(first.fixer[step](stepContext(t.journal, t.task, step, results))).rejects.toThrow(`${name} did not finish within ${cfg.target.commandTimeoutSeconds} s`);
    const reopened = Journal.open(t.journalDir);
    const again = fixerWith([() => { throw new Error('Tirion must not run again'); }], reopened);
    const out = await again.fixer[step](stepContext(reopened, t.task, step, results));
    expect(out).toMatchObject({ status: 'done', data: { sessionId: 'session-1', attempts: 1 } });
    expect(again.tirion.inputs).toHaveLength(0);
    expect(heads).toEqual([1, 2].map(() => (out as { data: JsonObject }).data.commit));
    expect(reopened.entries().filter((e) => e.event === 'attempt.refused')).toEqual([]);
  });
});

describe('feedbackText', () => {
  it('adds only the last lines of the output', () => {
    expect(feedbackText({ reason: 'it failed' }, 2)).toBe('it failed');
    expect(feedbackText({ reason: 'it failed', output: 'a\nb\nc\n' }, 2)).toBe('it failed\n\nLast lines of the output:\nb\nc');
    const problem = { reason: 'red (x)', output: 'Failing tests: x\na\nb\nc' };
    expect(feedbackText(problem, 1)).toBe('red (x)\n\nFailing tests: x\n\nLast lines of the output:\nc');
    expect(feedbackText({ reason: 'red', output: 'Failing tests: no test named' }, 1)).toBe('red\n\nFailing tests: no test named');
  });
});
