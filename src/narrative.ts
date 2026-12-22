import { compareCodeUnits, findAbsolutePath, type JsonObject } from './journal.js';
import type { NightFacts } from './facts.js';

/** Words separated by white space. */
export function countWords(text: string): number {
  const words = text.trim().split(/\s+/);
  return words[0] === '' ? 0 : words.length;
}

const MAX_REASONS = 5;

/** Splits text into the tokens whose numbers are checked; `,` and `.` stay inside a token (`1,204`, `6.5`). */
const TOKEN_SPLIT = /[\s()[\]{}<>"'`;:!?/\\|=*\u2018\u2019\u201C\u201D\u2013\u2014-]+/u;
const WORD_SPLIT = /[^\p{L}]+/u;
const PATH_SPLIT = /[\s'"`()[\]{}<>,;=]+/;
const DIGIT = /\d/;
const URL_WORD_STARTS = ['www.', 'javascript:'];
const WORD_CHAR = /\w/;
const HTML_TAG = /<\/?[a-z!][^<>]*>/i;
const MARKDOWN_LINE = /^[ \t]{0,3}(?:#{1,6}[ \t]|[-*+][ \t]|>|\d{1,9}[.)][ \t])/m;
const MARKDOWN_MARKS = ['**', '__', '`', '](', '~~'];
const TRAILING = new Set(['.', ',']);

/** Number words, from two / dua up; `one` and `satu` stay allowed, they are also pronouns. */
const NUMBER_WORDS: ReadonlySet<string> = new Set([
  'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'dozen', 'dozens', 'hundred', 'hundreds', 'thousand', 'thousands', 'million', 'millions',
  'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'lapan', 'delapan', 'sembilan',
  'sepuluh', 'sebelas', 'belas', 'puluh', 'puluhan', 'dosen', 'ratus', 'ratusan', 'seratus',
  'ribu', 'ribuan', 'seribu', 'juta', 'sejuta',
]);

type Kind = { kind: 'number'; value: number } | { kind: 'percent'; value: number } | { kind: 'exact'; text: string };

interface Allowed {
  numbers: Set<number>;
  percents: Set<number>;
  exact: Set<string>;
}

function reasons(list: ReadonlyArray<{ reason: string }>): string[] {
  return list.slice(0, MAX_REASONS).map((item) => item.reason);
}

function perRule(merged: NightFacts['merged']): JsonObject[] {
  const counts = new Map<string, number>();
  for (const m of merged) counts.set(m.rule, (counts.get(m.rule) ?? 0) + 1);
  return [...counts.keys()].sort(compareCodeUnits).map((rule) => ({ rule, merged: counts.get(rule) ?? 0 }));
}

/**
 * Only what the Reporter may talk about: counts, hours and reasons. No sha, no url, no issue key, and no money,
 * because the Reporter's own call costs money and would make its sum differ from the report's.
 */
export function narrativeInput(facts: NightFacts): JsonObject {
  return {
    hours: facts.hours,
    finished: facts.finished,
    stopReason: facts.stopReason,
    merged: facts.merged.length,
    mergedAndConfirmedClosedBySonarQube: facts.merged.filter((m) => m.confirmed).length,
    skipped: facts.skipped.length,
    needsYou: facts.needsYou.length,
    attemptsThrownAwayThenRetried: facts.undone.length,
    plannedCrashDrills: facts.drills.length,
    finishedWorkDoneAgainAfterRestarts: facts.repeated,
    unplannedRestarts: facts.unplannedRestarts,
    mergedPerRule: perRule(facts.merged),
    issuesBefore: facts.issues.before,
    issuesAfter: facts.issues.after,
    skippedReasons: reasons(facts.skipped),
    needsYouReasons: reasons(facts.needsYou),
    attemptsThrownAwayReasons: reasons(facts.undone),
  };
}

function stripEdges(token: string): string {
  let out = token;
  while (out.startsWith('$')) out = out.slice(1);
  while (out.length > 0 && TRAILING.has(out.at(-1)!)) out = out.slice(0, -1);
  return out;
}

function allDigits(text: string): boolean {
  if (text === '') return false;
  for (const char of text) if (char < '0' || char > '9') return false;
  return true;
}

/** `1,204`, `1204`, `6.50`: digits with optional groups of three after commas, then an optional fraction. */
function isNumber(token: string): boolean {
  const dot = token.indexOf('.');
  const whole = dot === -1 ? token : token.slice(0, dot);
  if (dot !== -1 && !allDigits(token.slice(dot + 1))) return false;
  const [first = '', ...groups] = whole.split(',');
  return allDigits(first) && groups.every((group) => group.length === 3 && allDigits(group));
}

function classify(token: string): Kind | undefined {
  if (!DIGIT.test(token)) return undefined;
  if (token.endsWith('%') && isNumber(token.slice(0, -1))) {
    return { kind: 'percent', value: Number(token.slice(0, -1).replaceAll(',', '')) };
  }
  if (isNumber(token)) return { kind: 'number', value: Number(token.replaceAll(',', '')) };
  return { kind: 'exact', text: token };
}

/** The digit-holding tokens of a text, with their edges stripped. */
function digitTokens(text: string): Array<{ token: string; kind: Kind }> {
  const out: Array<{ token: string; kind: Kind }> = [];
  for (const raw of text.split(TOKEN_SPLIT)) {
    const token = stripEdges(raw);
    const kind = classify(token);
    if (kind !== undefined) out.push({ token, kind });
  }
  return out;
}

function addText(allowed: Allowed, text: string): void {
  for (const { kind } of digitTokens(text)) {
    if (kind.kind === 'number') allowed.numbers.add(kind.value);
    else if (kind.kind === 'percent') allowed.percents.add(kind.value);
    else allowed.exact.add(kind.text);
  }
}

function collect(allowed: Allowed, value: unknown): void {
  if (typeof value === 'number') allowed.numbers.add(value);
  else if (typeof value === 'string') addText(allowed, value);
  else if (Array.isArray(value)) for (const item of value) collect(allowed, item);
  else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      addText(allowed, key);
      collect(allowed, item);
    }
  }
}

function permitted(kind: Kind, allowed: Allowed): boolean {
  if (kind.kind === 'number') return allowed.numbers.has(kind.value);
  if (kind.kind === 'percent') return allowed.percents.has(kind.value);
  return allowed.exact.has(kind.text);
}

/** Every token of `text` holding a digit that is not in `input`, then every number word, in order and once each. */
export function foreignNumbers(text: string, input: JsonObject): string[] {
  const allowed: Allowed = { numbers: new Set(), percents: new Set(), exact: new Set() };
  collect(allowed, input);
  const found = new Set<string>();
  for (const { token, kind } of digitTokens(text)) {
    if (!permitted(kind, allowed)) found.add(token);
  }
  for (const word of text.split(WORD_SPLIT)) {
    if (NUMBER_WORDS.has(word.toLowerCase())) found.add(word);
  }
  return [...found];
}

function hasAbsolutePath(text: string): boolean {
  return text.split(PATH_SPLIT).some((token) => token.length > 1 && findAbsolutePath(token) !== undefined);
}

function startsWord(text: string, at: number): boolean {
  return at === 0 || !WORD_CHAR.test(text.charAt(at - 1));
}

/** True when `text` holds `://`, or `www.` or `javascript:` in any letter case at the start of a word. */
function looksLikeUrl(text: string): boolean {
  if (text.includes('://')) return true;
  const lower = text.toLowerCase();
  return URL_WORD_STARTS.some((start) => {
    for (let at = lower.indexOf(start); at !== -1; at = lower.indexOf(start, at + 1)) {
      if (startsWord(lower, at)) return true;
    }
    return false;
  });
}

function hasMarkup(text: string): boolean {
  return HTML_TAG.test(text) || MARKDOWN_LINE.test(text) || MARKDOWN_MARKS.some((mark) => text.includes(mark));
}

/** Why `text` may not open the report, or `undefined` when it may. */
export function narrativeProblem(text: string, input: JsonObject, maxWords: number): string | undefined {
  const words = countWords(text);
  if (words === 0) return 'the text is empty';
  if (words > maxWords) return `the text has ${words} words; at most ${maxWords} are allowed`;
  if (looksLikeUrl(text)) return 'the text contains a URL';
  if (hasMarkup(text)) return 'the text contains Markdown or HTML';
  if (hasAbsolutePath(text)) return 'the text contains an absolute path';
  const foreign = foreignNumbers(text, input);
  if (foreign.length > 0) return `the text holds numbers that are not in the facts: ${foreign.join(', ')}`;
  return undefined;
}
