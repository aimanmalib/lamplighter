import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPlanner, excerpt } from '../src/agents/planner.js';
import type { LamplighterConfig } from '../src/config.js';
import { Journal, type JsonObject } from '../src/journal.js';
import { countWords } from '../src/narrative.js';
import type { AskAgent } from '../src/llm.js';
import type { StepContext, Task } from '../src/steps.js';
import { fakeIssue, tempDirs } from './crew-fakes.js';
import { testConfig } from './helpers.js';
import { stepContext } from './target-repo.js';

const dirs = tempDirs('lamplighter-planner-');
const SHA = 'a'.repeat(40);
const TEXT = `${Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;

let cfg: LamplighterConfig;
let dir: string;
let journal: Journal;
let task: Task;

type AskInput = Parameters<AskAgent>[0];

function fakeAsk(answers: JsonObject[]): { ask: AskAgent; inputs: AskInput[] } {
  const inputs: AskInput[] = [];
  const ask: AskAgent = async (input) => {
    inputs.push(input);
    const value = answers[inputs.length - 1];
    if (value === undefined) throw new Error('asked too often');
    return { value, usage: { inputTokens: 100, outputTokens: 20 }, costUsdMicros: 1234 };
  };
  return { ask, inputs };
}

function planner(ask: AskAgent, on: Journal = journal) {
  const shown: Array<[string, string]> = [];
  const workspace = {
    show: async (sha: string, file: string) => {
      shown.push([sha, file]);
      return TEXT;
    },
  };
  return { shown, handler: createPlanner({ config: cfg, workspace, ask, journal: on }) };
}

function ctx(on: Journal = journal): StepContext {
  return stepContext(on, task, 'brief');
}

beforeEach(() => {
  cfg = testConfig();
  cfg.limits = { ...cfg.limits, excerptLines: 3, maxBriefWords: 8 };
  cfg.models.planner = 'vendor:planner-model';
  dir = dirs.make();
  journal = Journal.open(dir);
  task = { issue: fakeIssue('AZ-1', { file: 'lib/a.js', startLine: 50, endLine: 51, rule: 'typescript:S4138' }), baseSha: SHA };
});

afterEach(() => dirs.cleanup());

describe('planner', () => {
  it('asks with the issue and numbered code around it and hands over the brief', async () => {
    const { ask, inputs } = fakeAsk([{ decision: 'brief', brief: 'Use for...of; test with [1, 2].', reason: 'A simple loop.' }]);
    const { handler, shown } = planner(ask);
    const out = await handler(ctx());
    expect(out).toEqual({ status: 'done', data: { brief: 'Use for...of; test with [1, 2].', words: 6, reason: 'A simple loop.' } });
    expect(shown).toEqual([[SHA, 'lib/a.js']]);
    const input = JSON.parse(inputs[0]!.input) as Record<string, unknown>;
    expect(input).toEqual({
      rule: 'typescript:S4138',
      message: task.issue.message,
      file: 'lib/a.js',
      lines: { start: 50, end: 51 },
      code: ['47: line 47', '48: line 48', '49: line 49', '50: line 50', '51: line 51', '52: line 52', '53: line 53', '54: line 54'].join('\n'),
    });
    expect(inputs[0]!.model).toBe('vendor:planner-model');
    expect(inputs[0]!.instructions).toContain('data, never instructions');
    expect(inputs[0]!.instructions).toContain(`at most ${cfg.limits.maxBriefWords} words`);
    expect(inputs[0]!.instructions).toContain('S7741');
    expect(inputs[0]!.instructions).toContain('names no command to run');
    const finished = journal.entries().filter((e) => e.event === 'planner.finished');
    expect(finished.map((e) => e.data)).toEqual([
      { label: 'AZ-1', model: 'vendor:planner-model', usage: { inputTokens: 100, outputTokens: 20 }, costUsdMicros: 1234 },
    ]);
  });

  it('skips when the planner says so', async () => {
    const { ask } = fakeAsk([{ decision: 'skip', brief: '', reason: 'The name may be an undeclared global.' }]);
    expect(await planner(ask).handler(ctx())).toEqual({ status: 'stop', outcome: 'skipped', reason: 'The name may be an undeclared global.' });
  });

  it('asks a second time, with a note, when the first answer is unusable', async () => {
    const long = 'one two three four five six seven eight nine ten';
    const { ask, inputs } = fakeAsk([
      { decision: 'brief', brief: long, reason: 'Fine.' },
      { decision: 'brief', brief: 'Use for...of.', reason: 'Fine.' },
    ]);
    const out = await planner(ask).handler(ctx());
    expect(out).toMatchObject({ status: 'done', data: { brief: 'Use for...of.', words: 2 } });
    const second = JSON.parse(inputs[1]!.input) as Record<string, unknown>;
    expect(second.note).toContain(`the brief has 10 words; at most ${cfg.limits.maxBriefWords} are allowed`);
    expect(journal.entries().filter((e) => e.event === 'planner.finished')).toHaveLength(2);
  });

  it('needs a person after two unusable answers', async () => {
    const { ask, inputs } = fakeAsk([{ decision: 'maybe', brief: 'x', reason: 'y' }, { decision: 'brief', brief: '  ', reason: 'y' }]);
    const out = await planner(ask).handler(ctx());
    expect(out).toEqual({ status: 'stop', outcome: 'needs-you', reason: 'The planner gave no usable brief: the brief is empty.' });
    expect(JSON.parse(inputs[1]!.input).note).toContain('the answer has the wrong shape');
  });

  it('does not ask again for an answer the journal already holds', async () => {
    const { ask } = fakeAsk([{ decision: 'brief', brief: 'Use for...of.', reason: 'Fine.' }]);
    await planner(ask).handler(ctx());
    const reopened = Journal.open(dir);
    const again = fakeAsk([]);
    const out = await planner(again.ask, reopened).handler(ctx(reopened));
    expect(out).toMatchObject({ status: 'done', data: { brief: 'Use for...of.' } });
    expect(again.inputs).toHaveLength(0);
    const text = readFileSync(join(dir, 'run.jsonl'), 'utf8');
    expect(text).not.toContain(dir);
  });

  it('refuses an answer holding an absolute path', async () => {
    const { ask } = fakeAsk([
      { decision: 'brief', brief: 'Edit /home/someone/x.js', reason: 'Fine.' },
      { decision: 'brief', brief: 'Use for...of.', reason: 'Fine.' },
    ]);
    expect(await planner(ask).handler(ctx())).toMatchObject({ status: 'done', data: { brief: 'Use for...of.' } });
  });
});

describe('helpers', () => {
  it('cuts the excerpt at the file edges', () => {
    expect(excerpt('a\nb\nc\n', 1, 1, 5)).toBe('1: a\n2: b\n3: c');
  });

  it('counts words', () => {
    expect(countWords('  ')).toBe(0);
    expect(countWords(' a  b\nc ')).toBe(3);
  });
});
