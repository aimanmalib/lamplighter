import type { NightFacts } from './facts.js';

/** What finished on the street: a lit lamp, a dark lamp, a flagged lamp, or a gap where the plug was pulled. */
export type MarkKind = 'merged' | 'skipped' | 'needsYou' | 'plug';

/** The kinds in the order the legend names them. */
export const MARK_KINDS: readonly MarkKind[] = ['merged', 'skipped', 'needsYou', 'plug'];

export interface StreetMark {
  kind: MarkKind;
  /** ISO time of the fact. */
  time: string;
}

export interface StreetHour {
  /** Local clock hour, `HH:00`. */
  label: string;
  marks: StreetMark[];
}

/** The street as the report shows it: every text ready, every mark labelled with its local time. */
export interface ReportStreet {
  heading: string;
  caption: string;
  legend: { kind: MarkKind; text: string }[];
  hours: { label: string; marks: { kind: MarkKind; label: string }[] }[];
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

interface TimedMark extends StreetMark {
  ms: number;
}

interface LocalHour {
  /** Date and hour, so that the same clock hour on two dates stays two hours. */
  key: string;
  label: string;
  /** `HH:MM`. */
  time: string;
}

function localClock(timeZone: string): (ms: number) => LocalHour {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return (ms) => {
    const p: Record<string, string> = Object.fromEntries(format.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
    return { key: `${p.year}-${p.month}-${p.day}T${p.hour}`, label: `${p.hour}:00`, time: `${p.hour}:${p.minute}` };
  };
}

function timed(kind: MarkKind, time: string): TimedMark[] {
  const ms = Date.parse(time);
  return Number.isNaN(ms) ? [] : [{ kind, time, ms }];
}

/** The merged facts left after each merged needs-you fact took away one merged mark of its issue: one lamp per issue. */
function mergedLeft(facts: NightFacts): NightFacts['merged'] {
  const pending = new Map<string, number>();
  for (const n of facts.needsYou) {
    if (n.merged && n.issue !== '') pending.set(n.issue, (pending.get(n.issue) ?? 0) + 1);
  }
  return facts.merged.filter((m) => {
    const left = pending.get(m.issue) ?? 0;
    if (left === 0) return true;
    pending.set(m.issue, left - 1);
    return false;
  });
}

function marksOf(facts: NightFacts): TimedMark[] {
  const marks = [
    ...mergedLeft(facts).flatMap((m) => timed('merged', m.time)),
    ...facts.skipped.flatMap((s) => timed('skipped', s.time)),
    ...facts.needsYou.flatMap((n) => timed('needsYou', n.time)),
    ...facts.drills.flatMap((d) => timed('plug', d.time)),
  ];
  // Array.prototype.sort is stable: marks at the same time keep the order above.
  return marks.sort((a, b) => a.ms - b.ms);
}

function hourOf(hours: Map<string, StreetHour>, local: LocalHour): StreetHour {
  const known = hours.get(local.key);
  if (known !== undefined) return known;
  const hour: StreetHour = { label: local.label, marks: [] };
  hours.set(local.key, hour);
  return hour;
}

/**
 * The night as local clock hours, each with the marks that finished in it, in time order. The hours run from the hour of
 * `startedAt` to the later of `endedAt` and the last mark; an hour in which nothing finished stays, empty. Over 24
 * hours only the hours that hold marks are kept. No marks or no start: no street.
 */
export function nightStreet(facts: NightFacts, timeZone: string): StreetHour[] {
  const marks = marksOf(facts);
  const startMs = Date.parse(facts.startedAt ?? '');
  const lastMark = marks.at(-1);
  if (lastMark === undefined || Number.isNaN(startMs)) return [];
  // A mark journalled before the start would else fall off the street.
  const first = Math.min(startMs, marks[0]?.ms ?? startMs);
  const endMs = Date.parse(facts.endedAt ?? '');
  const last = Math.max(Number.isNaN(endMs) ? first : endMs, lastMark.ms);
  const local = localClock(timeZone);
  const hours = new Map<string, StreetHour>();
  if (last - first <= DAY_MS) {
    for (let ms = first; ms <= last; ms += HOUR_MS) hourOf(hours, local(ms));
    hourOf(hours, local(last));
  }
  for (const { kind, time, ms } of marks) hourOf(hours, local(ms)).marks.push({ kind, time });
  return [...hours.values()];
}

/** The street for the report, or `undefined` when there are no hours. */
export function reportStreet(facts: NightFacts, timeZone: string, t: (key: string) => string): ReportStreet | undefined {
  const hours = nightStreet(facts, timeZone);
  if (hours.length === 0) return undefined;
  const legend = MARK_KINDS.map((kind) => ({ kind, text: t(`report.street.${kind}`) }));
  const text = new Map(legend.map((l) => [l.kind, l.text]));
  const local = localClock(timeZone);
  return {
    heading: t('report.street.heading'),
    caption: t('report.street.caption'),
    legend,
    hours: hours.map((h) => ({
      label: h.label,
      marks: h.marks.map((m) => ({ kind: m.kind, label: `${text.get(m.kind) ?? m.kind}, ${local(Date.parse(m.time)).time}` })),
    })),
  };
}
