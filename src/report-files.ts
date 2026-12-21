import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { ReportLinks } from './facts.js';
import { DEFAULT_LOCALES_DIR, LOCALES, Translator, type Locale, type Messages } from './i18n.js';
import { JOURNAL_FILE, verifyChain, type JournalEntry } from './journal.js';
import { toHtml } from './report-html.js';
import { toMarkdown } from './report-markdown.js';
import { buildReport } from './report.js';

export interface WriteReportOptions {
  links: ReportLinks;
  locale: Locale;
  defaultLocale: Locale;
  timeZone: string;
  localesDir?: string;
}

export const REPORT_BASE = 'MORNING-REPORT';

function translator(locale: Locale, dir: string): Translator {
  if (!LOCALES.includes(locale)) throw new Error(`unsupported locale ${JSON.stringify(locale)}`);
  const messages = JSON.parse(readFileSync(join(dir, `${locale}.json`), 'utf8')) as Messages;
  return new Translator(locale, messages);
}

function readEntries(file: string): JournalEntry[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as JournalEntry);
}

/** Writes through a temporary file and a rename, so a reader never sees half a report. */
function writeAtomically(dir: string, name: string, text: string): void {
  const temporary = join(dir, `.${name}.tmp`);
  writeFileSync(temporary, text, 'utf8');
  renameSync(temporary, join(dir, name));
}

/**
 * Writes the morning report of the night in `dir` as Markdown and HTML, after checking the journal's chain. The
 * journal is only read. Returns the two file names.
 */
export function writeReport(dir: string, opts: WriteReportOptions): [string, string] {
  const file = join(dir, JOURNAL_FILE);
  const check = verifyChain(file);
  if (!check.ok) throw new Error(`the journal chain is broken at line ${check.firstBadSeq ?? 0}: ${check.reason ?? 'unknown'}`);
  const entries = readEntries(file);
  const t = translator(opts.locale, opts.localesDir ?? DEFAULT_LOCALES_DIR);
  const doc = buildReport(entries, { links: opts.links, translator: t, timeZone: opts.timeZone, night: basename(resolve(dir)) });
  const base = opts.locale === opts.defaultLocale ? REPORT_BASE : `${REPORT_BASE}.${opts.locale}`;
  const names: [string, string] = [`${base}.md`, `${base}.html`];
  writeAtomically(dir, names[0], toMarkdown(doc));
  writeAtomically(dir, names[1], toHtml(doc, opts.locale));
  return names;
}
