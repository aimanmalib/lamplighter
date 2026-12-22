import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, parseJson } from './json.js';
import type { SonarIssue } from './sonar.js';
import { taskId, type StepName } from './steps.js';

/** One side effect per line, `{ pid, key }`: the rehearsal crew's whole outside world. */
export const WORLD_FILE = 'world.jsonl';
/** `{ stepMs }`, written by `npm run plug` before the first crew process starts. */
export const PLUG_SETTINGS_FILE = 'plug.json';

/** The one issue of every rehearsal night: a fixed fake key and base sha. */
export const PLUG_ISSUE: SonarIssue = {
  key: 'PLUG-1',
  rule: 'typescript:S1481',
  severity: 'MINOR',
  file: 'src/rehearsal.ts',
  startLine: 1,
  endLine: 1,
  message: 'Rehearsal issue: nothing is changed anywhere.',
};
export const PLUG_SHA = '0123456789abcdef0123456789abcdef01234567';
export const PLUG_TASK = taskId({ issue: PLUG_ISSUE, baseSha: PLUG_SHA });

/** The key of a step's side effect in the journal and in `world.jsonl`. */
export function worldKey(step: StepName): string {
  return `${PLUG_TASK}#${step}.land`;
}

/** The keys in `world.jsonl`, one per line, in order; lines that do not parse are left out. */
export function readWorld(dir: string): string[] {
  let text: string;
  try {
    text = readFileSync(join(dir, WORLD_FILE), 'utf8');
  } catch {
    return [];
  }
  const keys: string[] = [];
  for (const line of text.split('\n')) {
    const value = parseJson(line);
    if (isRecord(value) && typeof value.key === 'string') keys.push(value.key);
  }
  return keys;
}

/** `stepMs` from `plug.json`; throws when it is missing or no positive integer. */
export function readStepMs(dir: string): number {
  let value: unknown;
  try {
    value = parseJson(readFileSync(join(dir, PLUG_SETTINGS_FILE), 'utf8'));
  } catch {
    value = undefined;
  }
  const stepMs = isRecord(value) ? value.stepMs : undefined;
  if (typeof stepMs !== 'number' || !Number.isInteger(stepMs) || stepMs < 1) throw new Error(`${PLUG_SETTINGS_FILE} holds no stepMs`);
  return stepMs;
}
