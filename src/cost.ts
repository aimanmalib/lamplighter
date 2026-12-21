import type { LamplighterConfig } from './config.js';
import type { JournalEntry } from './journal.js';

export interface CostSummary {
  totalUsdMicros: number;
  /** Finished runs with a known cost. */
  runs: number;
  /** Started runs that never finished, plus finished runs whose cost is unknown. */
  unaccountedRuns: number;
  byLabel: Record<string, number>;
}

export interface BudgetLeft {
  nightUsd: number;
  taskUsd?: number;
  exhausted: boolean;
}

type Entry = Pick<JournalEntry, 'event' | 'data'>;

interface Tally extends CostSummary {
  unaccountedByLabel: Record<string, number>;
}

const NO_LABEL = '(none)';

function labelOf(entry: Entry): string {
  const label = entry.data.label;
  return typeof label === 'string' ? label : NO_LABEL;
}

function runKey(entry: Entry): string {
  return `${labelOf(entry)}\u0000${String(entry.data.attempt ?? '')}`;
}

function add(map: Record<string, number>, key: string, amount: number): void {
  map[key] = (map[key] ?? 0) + amount;
}

function tally(entries: readonly Entry[]): Tally {
  const out: Tally = { totalUsdMicros: 0, runs: 0, unaccountedRuns: 0, byLabel: {}, unaccountedByLabel: {} };
  const open = new Map<string, number>();
  for (const entry of entries) {
    if (entry.event === 'tirion.started') {
      open.set(runKey(entry), (open.get(runKey(entry)) ?? 0) + 1);
      continue;
    }
    if (!entry.event.endsWith('.finished')) continue;
    const cost = entry.data.costUsdMicros;
    if (entry.event === 'tirion.finished') {
      const pending = open.get(runKey(entry)) ?? 0;
      if (pending > 0) open.set(runKey(entry), pending - 1);
    }
    if (typeof cost === 'number' && Number.isInteger(cost)) {
      out.totalUsdMicros += cost;
      out.runs += 1;
      add(out.byLabel, labelOf(entry), cost);
    } else if (cost === null) {
      out.unaccountedRuns += 1;
      add(out.unaccountedByLabel, labelOf(entry), 1);
    }
  }
  for (const [key, count] of open) {
    if (count === 0) continue;
    out.unaccountedRuns += count;
    add(out.unaccountedByLabel, key.slice(0, key.indexOf('\u0000')), count);
  }
  return out;
}

/** Spend computed from journal entries only, so the journal stays the single source of truth. */
export function costSummary(entries: readonly Entry[]): CostSummary {
  const { totalUsdMicros, runs, unaccountedRuns, byLabel } = tally(entries);
  return { totalUsdMicros, runs, unaccountedRuns, byLabel };
}

/** Budget left for the night and, with `label`, for one task. Each unaccounted run costs `maxUsdPerTask`. */
export function budgetLeft(entries: readonly Entry[], night: LamplighterConfig['night'], label?: string): BudgetLeft {
  const t = tally(entries);
  const nightSpent = t.totalUsdMicros / 1e6 + t.unaccountedRuns * night.maxUsdPerTask;
  const out: BudgetLeft = { nightUsd: night.maxUsd - nightSpent, exhausted: false };
  if (label !== undefined) {
    const taskSpent = (t.byLabel[label] ?? 0) / 1e6 + (t.unaccountedByLabel[label] ?? 0) * night.maxUsdPerTask;
    out.taskUsd = night.maxUsdPerTask - taskSpent;
  }
  out.exhausted = out.nightUsd <= 0 || (out.taskUsd !== undefined && out.taskUsd <= 0);
  return out;
}
