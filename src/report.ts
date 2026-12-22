import { nightFacts, type IssueRef, type NightFacts, type ReportLinks } from './facts.js';
import type { Translator, Vars } from './i18n.js';
import type { JournalEntry, JsonObject } from './journal.js';
import { isRecord } from './json.js';
import { narrativeProblem } from './narrative.js';
import { STEPS } from './steps.js';
import { reportStreet, type ReportStreet } from './street.js';
import { wentWrongText } from './went-wrong.js';

/** One table cell: text, with an optional link. */
export interface Cell {
  text: string;
  href?: string;
  /** Long text such as a file name or a reason, which may break anywhere. */
  wrap?: true;
}

export interface Table {
  columns: string[];
  rows: Cell[][];
  /** Shown instead of the table when it has no rows. */
  empty: string;
}

export interface Definition {
  term: string;
  value: string;
}

export interface Section {
  id: string;
  heading: string;
  paragraphs: string[];
  list?: Definition[];
  table?: Table;
}

/** A small neutral document both renderers share, so Markdown and HTML can never disagree. */
export interface ReportDocument {
  title: string;
  lead: string;
  /** The night as a street with one lamp for each issue; only when there are hours. */
  street?: ReportStreet;
  sections: Section[];
}

export interface ReportOptions {
  links: ReportLinks;
  translator: Pick<Translator, 't' | 'locale'>;
  timeZone: string;
  /** The night's name, usually its folder. */
  night: string;
}

export const SHORT_SHA = 12;
const STOP_REASONS: ReadonlySet<string> = new Set(['stopped', 'deadline', 'budget', 'max-tasks', 'queue-empty']);
const STEP_SET: ReadonlySet<string> = new Set(STEPS);

interface Ctx {
  t: (key: string, vars?: Vars) => string;
  locale: string;
  facts: NightFacts;
  time: (iso: string | null) => string;
  date: (iso: string | null) => string;
}

function clock(timeZone: string): { time: Ctx['time']; date: Ctx['date'] } {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = (iso: string | null): Record<string, string> | undefined => {
    const ms = Date.parse(iso ?? '');
    if (Number.isNaN(ms)) return undefined;
    return Object.fromEntries(format.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  };
  return {
    time: (iso) => {
      const p = parts(iso);
      return p === undefined ? (iso ?? '') : `${p.hour}:${p.minute}`;
    },
    date: (iso) => {
      const p = parts(iso);
      return p === undefined ? (iso ?? '') : `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
    },
  };
}

function cell(text: string, href?: string | null): Cell {
  return href === undefined || href === null ? { text } : { text, href };
}

function wrapCell(text: string): Cell {
  return { text, wrap: true };
}

function whereText(c: Ctx, ref: IssueRef): string {
  return ref.line === null ? ref.file : c.t('report.values.line', { file: ref.file, line: ref.line });
}

function where(c: Ctx, ref: IssueRef): Cell {
  return wrapCell(whereText(c, ref));
}

/** The rule without its language prefix (`S1481`), or the issue key without a rule; linked to the issue. */
function issueCell(ref: IssueRef): Cell {
  const rule = ref.rule.slice(ref.rule.indexOf(':') + 1);
  return cell(rule === '' ? ref.issue : rule, ref.issueUrl);
}

function stepText(c: Ctx, step: string | null): string {
  if (step === null) return '';
  return STEP_SET.has(step) ? c.t(`report.steps.${step}`) : step;
}

function pullRequestCell(c: Ctx, pullRequest: number | null, url: string | null, merged = false): Cell {
  if (pullRequest === null) return cell('');
  return cell(c.t(merged ? 'report.values.mergedPullRequest' : 'report.values.pullRequest', { n: pullRequest }), url);
}

function table(c: Ctx, columns: string[], rows: Cell[][], empty: string): Table {
  return { columns: columns.map((name) => c.t(`report.columns.${name}`)), rows, empty: c.t(`report.empty.${empty}`) };
}

/** The narrative when it may be shown, else the text saying why there is none. */
function narrativeEntryText(c: Ctx, entry: JournalEntry): { text: string; shown: boolean } {
  const { text, problem, locale, maxWords } = entry.data;
  if (typeof text !== 'string') {
    const why = typeof problem === 'string' ? c.t('report.summary.missing', { problem }) : c.t('report.summary.none');
    return { text: why, shown: false };
  }
  if (typeof locale === 'string' && locale !== c.locale) return { text: c.t('report.summary.none'), shown: false };
  const input: JsonObject = isRecord(entry.data.input) ? (entry.data.input as JsonObject) : {};
  const limit = typeof maxWords === 'number' && Number.isInteger(maxWords) && maxWords > 0 ? maxWords : Number.POSITIVE_INFINITY;
  // The journal could have been edited: the numbers check runs again on the journalled input.
  const again = narrativeProblem(text, input, limit);
  if (again === undefined) return { text, shown: true };
  return { text: c.t('report.summary.missing', { problem: again }), shown: false };
}

function wentWrong(c: Ctx): Section {
  const text = wentWrongText(c.facts, { t: c.t, where: (ref) => whereText(c, ref) });
  return { id: 'went-wrong', heading: c.t('report.sections.wentWrong'), paragraphs: [text] };
}

function summary(c: Ctx, entries: readonly JournalEntry[]): Section {
  const entry = entries.findLast((e) => e.event === 'report.narrative');
  const opening = entry === undefined ? { text: c.t('report.summary.none'), shown: false } : narrativeEntryText(c, entry);
  const paragraphs = opening.shown ? [opening.text, c.t('report.summary.note')] : [opening.text];
  return { id: 'summary', heading: c.t('report.summary.heading'), paragraphs };
}

function glance(c: Ctx): Section {
  const f = c.facts;
  const { before, after } = f.issues;
  const issues = before === null || after === null ? c.t('report.values.unknown') : c.t('report.values.change', { before, after });
  const resumed = f.drills.filter((d) => d.resumed).length;
  const row = (term: string, value: string): Definition => ({ term: c.t(`report.glance.${term}`), value });
  const list = [
    row('merged', String(f.merged.length)),
    row('confirmed', c.t('report.values.of', { n: f.merged.filter((m) => m.confirmed).length, total: f.merged.length })),
    row('skipped', String(f.skipped.length)),
    row('needsYou', String(f.needsYou.length)),
    row('undone', String(f.undone.length)),
    row('flaky', String(f.flakySuites)),
    row('drills', c.t('report.values.of', { n: resumed, total: f.drills.length })),
    row('repeated', String(f.repeated)),
    row('issues', issues),
    row('cost', c.t('report.values.usd', { amount: f.cost.usd.toFixed(2) })),
    row('hours', f.hours.toFixed(1)),
  ];
  return { id: 'at-a-glance', heading: c.t('report.sections.atAGlance'), paragraphs: [], list };
}

function merged(c: Ctx): Section {
  const rows = c.facts.merged.map((m) => [
    issueCell(m),
    where(c, m),
    pullRequestCell(c, m.pullRequest, m.url),
    cell(c.t('report.values.analysis', { gate: m.gate }), m.analysisUrl),
    cell(m.mergeSha.slice(0, SHORT_SHA), m.commitUrl),
    cell(m.confirmed ? c.t('report.values.yes') : c.t('report.values.notConfirmed')),
    cell(c.time(m.time)),
  ]);
  const columns = ['issue', 'where', 'pullRequest', 'gate', 'commit', 'closed', 'time'];
  return {
    id: 'merged',
    heading: c.t('report.sections.merged'),
    paragraphs: [c.t('report.text.merged')],
    table: table(c, columns, rows, 'merged'),
  };
}

function undone(c: Ctx): Section {
  const rows = c.facts.undone.map((u) => [
    issueCell(u),
    where(c, u),
    cell(stepText(c, u.step)),
    cell(u.attempt === null ? '' : String(u.attempt)),
    wrapCell(u.reason),
    cell(c.time(u.time)),
  ]);
  return {
    id: 'undone',
    heading: c.t('report.sections.undone'),
    paragraphs: [c.t('report.text.undone')],
    table: table(c, ['issue', 'where', 'step', 'attempt', 'reason', 'time'], rows, 'undone'),
  };
}

function skipped(c: Ctx): Section {
  const rows = c.facts.skipped.map((s) => [issueCell(s), where(c, s), wrapCell(s.reason), cell(c.time(s.time))]);
  return {
    id: 'skipped',
    heading: c.t('report.sections.skipped'),
    paragraphs: [c.t('report.text.skipped')],
    table: table(c, ['issue', 'where', 'reason', 'time'], rows, 'skipped'),
  };
}

function needsYou(c: Ctx): Section {
  const rows = c.facts.needsYou.map((n) => [
    issueCell(n),
    where(c, n),
    cell(stepText(c, n.step)),
    wrapCell(n.reason),
    pullRequestCell(c, n.pullRequest, n.url, n.merged),
    cell(c.time(n.time)),
  ]);
  return {
    id: 'needs-you',
    heading: c.t('report.sections.needsYou'),
    paragraphs: [c.t('report.text.needsYou')],
    table: table(c, ['issue', 'where', 'step', 'reason', 'pullRequest', 'time'], rows, 'needsYou'),
  };
}

function resumedText(c: Ctx, drill: NightFacts['drills'][number]): string {
  if (!drill.resumed) return c.t('report.values.notResumed');
  if (drill.step === null || drill.stepName === null) return c.t('report.values.betweenTasks');
  return c.t('report.values.step', { step: drill.step, of: drill.of ?? STEPS.length, name: c.t(`report.steps.${drill.stepName}`) });
}

function drills(c: Ctx): Section {
  const rows = c.facts.drills.map((d) => [cell(c.time(d.time)), cell(resumedText(c, d)), cell(String(d.repeated))]);
  const paragraphs = [c.t('report.text.drills')];
  if (c.facts.unplannedRestarts > 0) paragraphs.push(c.t('report.text.restarts', { n: c.facts.unplannedRestarts }));
  return {
    id: 'drills',
    heading: c.t('report.sections.drills'),
    paragraphs,
    table: table(c, ['pulledAt', 'resumed', 'repeated'], rows, 'drills'),
  };
}

function issues(c: Ctx): Section {
  const { before, after, afterAt, branch } = c.facts.issues;
  const text =
    before === null || after === null
      ? c.t('report.text.issuesUnknown')
      : c.t('report.text.issuesMeasured', { branch, before, after, time: c.time(afterAt) });
  return { id: 'issues', heading: c.t('report.sections.issues'), paragraphs: [text] };
}

function cost(c: Ctx): Section {
  const { usd, runs, unaccounted } = c.facts.cost;
  const paragraphs = [c.t('report.text.cost', { amount: usd.toFixed(2), runs })];
  if (unaccounted > 0) paragraphs.push(c.t('report.text.costUnknown', { n: unaccounted }));
  return { id: 'cost', heading: c.t('report.sections.cost'), paragraphs };
}

function proof(c: Ctx): Section {
  const paragraphs = [c.t('report.text.proof', { lines: c.facts.lines }), c.t('report.rootHash', { hash: c.facts.rootHash })];
  return { id: 'proof', heading: c.t('report.sections.proof'), paragraphs };
}

function stopReasonText(c: Ctx): string {
  const reason = c.facts.stopReason;
  return reason !== null && STOP_REASONS.has(reason) ? c.t(`report.stopReason.${reason}`) : c.t('report.stopReason.other');
}

function lead(c: Ctx, timeZone: string): string {
  const f = c.facts;
  if (!f.started) return c.t('report.lead.notStarted');
  const vars = { start: c.date(f.startedAt), end: c.date(f.endedAt), zone: timeZone, hours: f.hours.toFixed(1) };
  if (!f.finished) return c.t('report.lead.unfinished', vars);
  return c.t('report.lead.finished', { ...vars, reason: stopReasonText(c) });
}

/** The morning report as a document, from the journal entries alone. */
export function buildReport(entries: readonly JournalEntry[], opts: ReportOptions): ReportDocument {
  const { translator } = opts;
  const c: Ctx = {
    t: (key, vars) => translator.t(key, vars),
    locale: translator.locale,
    facts: nightFacts(entries, opts.links),
    ...clock(opts.timeZone),
  };
  const street = reportStreet(c.facts, opts.timeZone, (key) => c.t(key));
  return {
    title: c.t('report.title', { night: opts.night }),
    lead: lead(c, opts.timeZone),
    ...(street === undefined ? {} : { street }),
    sections: [
      wentWrong(c),
      summary(c, entries),
      glance(c),
      merged(c),
      undone(c),
      skipped(c),
      needsYou(c),
      drills(c),
      issues(c),
      cost(c),
      proof(c),
    ],
  };
}
