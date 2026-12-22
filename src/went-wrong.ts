import type { IssueRef, NightFacts } from './facts.js';
import type { Vars } from './i18n.js';

/** The words the paragraph needs: the translator, and the text for a file and its line. */
export interface WentWrongWords {
  t: (key: string, vars?: Vars) => string;
  where(ref: IssueRef): string;
}

const KEY = 'report.wentWrong';
const STOPS: ReadonlySet<string> = new Set(['.', '!', '?']);

/** `report.wentWrong.<name>.one` or `.many`, with the count as `n`. */
function counted(words: WentWrongWords, name: string, n: number): string {
  return words.t(`${KEY}.${name}.${n === 1 ? 'one' : 'many'}`, { n });
}

function reasonText(words: WentWrongWords, reason: string): string {
  const trimmed = reason.trim();
  return trimmed === '' ? words.t(`${KEY}.noReason`) : trimmed;
}

/** The reason as a sentence: it ends with a full stop unless it already ends with `.`, `!` or `?`. */
function sentence(text: string): string {
  return STOPS.has(text.slice(-1)) ? text : `${text}.`;
}

/** The text without the full stops, exclamation and question marks at its end. */
function withoutStop(text: string): string {
  let end = text.length;
  while (end > 0 && STOPS.has(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

function place(words: WentWrongWords, n: NightFacts['needsYou'][number]): string {
  const at = n.file === '' ? n.issue : words.where(n);
  if (n.pullRequest === null) return at;
  const pullRequest = words.t('report.values.pullRequest', { n: n.pullRequest });
  return `${at} (${pullRequest})`;
}

function needsYou(facts: NightFacts, words: WentWrongWords): string[] {
  if (facts.needsYou.length === 0) return [];
  const byReason = new Map<string, string[]>();
  for (const n of facts.needsYou) {
    const reason = reasonText(words, n.reason);
    const places = byReason.get(reason) ?? [];
    places.push(place(words, n));
    byReason.set(reason, places);
  }
  const lines = [...byReason].map(([reason, places]) => `${places.join(', ')}: ${sentence(reason)}`);
  return [counted(words, 'needsYou', facts.needsYou.length), ...lines];
}

function undone(facts: NightFacts, words: WentWrongWords): string[] {
  if (facts.undone.length === 0) return [];
  const reasons = new Set(facts.undone.map((u) => withoutStop(reasonText(words, u.reason))));
  const why = words.t(`${KEY}.undoneReasons`, { reasons: [...reasons].join('; ') });
  return [counted(words, 'undone', facts.undone.length), why];
}

/** The plain counts, in the order the paragraph names them. */
function counts(facts: NightFacts): [string, number][] {
  return [
    ['flaky', facts.flakySuites],
    ['dropped', facts.dropped],
    ['notResumed', facts.drills.filter((d) => !d.resumed).length],
    ['restarts', facts.unplannedRestarts],
    ['repeated', facts.repeated],
  ];
}

/** What went wrong in the night, as one paragraph made from the facts alone. */
export function wentWrongText(facts: NightFacts, words: WentWrongWords): string {
  const sentences = [...needsYou(facts, words), ...undone(facts, words)];
  for (const [name, n] of counts(facts)) if (n > 0) sentences.push(counted(words, name, n));
  if (!facts.finished) sentences.push(words.t(`${KEY}.unfinished`));
  if (sentences.length === 0) return words.t(`${KEY}.nothing`);
  return sentences.join(' ');
}
