import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nightFacts } from '../src/facts.js';
import { loadLocale, localeKeys, type Locale, type Vars } from '../src/i18n.js';
import { JOURNAL_FILE, verifyChain, type JournalEntry, type JsonObject } from '../src/journal.js';
import { narrativeInput } from '../src/narrative.js';
import { writeReport } from '../src/report-files.js';
import { escapeHtml, toHtml } from '../src/report-html.js';
import { escapeMarkdown, toMarkdown } from '../src/report-markdown.js';
import { REPORT_STYLE } from '../src/report-style.js';
import { buildReport, type ReportDocument } from '../src/report.js';
import { wentWrongText } from '../src/went-wrong.js';
import { tempDirs } from './crew-fakes.js';
import { A, appendCounted, LINKS, MERGE_A, openNight, PULL, T0, writeNight, type NightWriter } from './night-journal.js';

const dirs = tempDirs('lamplighter-report-');
afterEach(() => dirs.cleanup());

const ZONE = 'Asia/Kuala_Lumpur';
const NARRATIVE = 'The crew merged 2 fixes in 6.5 hours. 2 tasks need you. Open issues went from 40 to 38.';
const OPTIONS = { links: LINKS, locale: 'en' as Locale, defaultLocale: 'en' as Locale, timeZone: ZONE };
const SECTION_IDS = ['went-wrong', 'summary', 'at-a-glance', 'merged', 'undone', 'skipped', 'needs-you', 'drills', 'issues', 'cost', 'proof'];

function withNarrative(w: NightWriter, text = NARRATIVE, input?: JsonObject): void {
  const facts = narrativeInput(nightFacts(w.journal.entries(), LINKS));
  w.journal.append('reporter', 'report.narrative', { text, problem: null, locale: 'en', maxWords: 120, input: input ?? facts });
}

function fullNight(): { dir: string; w: NightWriter } {
  const dir = dirs.make();
  const w = writeNight(dir);
  appendCounted(w);
  withNarrative(w);
  return { dir, w };
}

function translator(locale: Locale = 'en', used?: Set<string>) {
  const inner = loadLocale(locale);
  return {
    locale: inner.locale,
    t: (key: string, vars?: Vars) => {
      used?.add(key);
      return inner.t(key, vars);
    },
  };
}

function build(entries: readonly JournalEntry[], locale: Locale = 'en', used?: Set<string>): ReportDocument {
  return buildReport(entries, { links: LINKS, translator: translator(locale, used), timeZone: ZONE, night: 'night-1' });
}

function section(doc: ReportDocument, id: string) {
  const found = doc.sections.find((s) => s.id === id);
  if (found === undefined) throw new Error(`no section ${id}`);
  return found;
}

/** An in-memory entry; facts and the builder never check the chain. */
function entry(seq: number, event: string, data: JsonObject = {}): JournalEntry {
  const t = new Date(Date.parse(T0) + seq * 60_000).toISOString();
  return { t, seq, actor: 'test', event, data, prev: '', hash: String(seq).padStart(64, '0') };
}

function numbersOf(text: string): string[] {
  return (text.match(/\d+(?:[.:,]\d+)*/g) ?? []).sort();
}

function markdownNumbers(md: string): string[] {
  return numbersOf(md.replaceAll(/\]\([^)]*\)/g, ']').replaceAll('\\', ''));
}

function htmlNumbers(html: string): string[] {
  const body = html.slice(html.indexOf('<body>')).replaceAll(/<[^>]*>/g, ' ');
  const text = body.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&');
  return numbersOf(text);
}

/** The text between each `open` and the next `close` after it. */
function between(text: string, open: string, close: string): string[] {
  const found: string[] = [];
  let start = text.indexOf(open);
  while (start !== -1) {
    const end = text.indexOf(close, start + open.length);
    if (end === -1) break;
    found.push(text.slice(start + open.length, end));
    start = text.indexOf(open, end + close.length);
  }
  return found;
}

/** Every selector of a stylesheet, inside `@media` blocks too; at-rule preludes are not selectors. */
function cssSelectors(css: string): string[] {
  return css.split('{').slice(0, -1).flatMap((part) => {
    const prelude = part.slice(Math.max(part.lastIndexOf('}'), part.lastIndexOf(';')) + 1).trim();
    return prelude.startsWith('@') ? [] : prelude.split(',').map((s) => s.trim());
  });
}

function classesOf(selector: string): string[] {
  return selector.split('.').slice(1).map((part) => part.split(/[^\w-]/)[0]!);
}

describe('buildReport', () => {
  it('builds the sections in order from the journal', () => {
    const { w } = fullNight();
    const t = loadLocale('en');
    const doc = build(w.journal.entries());
    expect(doc.sections.map((s) => s.id)).toEqual(SECTION_IDS);
    expect(doc.title).toBe(t.t('report.title', { night: 'night-1' }));
    expect(doc.lead).toBe(
      t.t('report.lead.finished', { start: '2026-12-21 22:00', end: '2026-12-22 04:30', zone: ZONE, hours: '6.5', reason: t.t('report.stopReason.deadline') }),
    );
    expect(section(doc, 'summary').paragraphs).toEqual([NARRATIVE, t.t('report.summary.note')]);
    expect(section(doc, 'at-a-glance').list!.map((d) => d.value)).toEqual([
      '2',
      t.t('report.values.of', { n: 1, total: 2 }),
      '1',
      '2',
      '1',
      '0',
      t.t('report.values.of', { n: 2, total: 2 }),
      '1',
      t.t('report.values.change', { before: 40, after: 38 }),
      t.t('report.values.usd', { amount: '1.84' }),
      '6.5',
    ]);
  });

  it('fills the tables with links where they belong', () => {
    const { w } = fullNight();
    const t = loadLocale('en');
    const doc = build(w.journal.entries());
    const [a, b] = section(doc, 'merged').table!.rows;
    expect(a).toEqual([
      { text: 'S1481', href: 'https://sonar.example/project/issues?id=crew%20target&issues=AZ-A&open=AZ-A' },
      { text: t.t('report.values.line', { file: 'src/a.ts', line: 12 }), wrap: true },
      { text: '#11', href: `${PULL}11` },
      { text: t.t('report.values.analysis', { gate: 'OK' }), href: 'https://sonar.example/dashboard?id=crew%20target&pullRequest=11' },
      { text: MERGE_A.slice(0, 12), href: `https://github.com/crew-owner/target/commit/${MERGE_A}` },
      { text: t.t('report.values.yes') },
      { text: '22:40' },
    ]);
    expect(b![5]).toEqual({ text: t.t('report.values.notConfirmed') });
    const needs = section(doc, 'needs-you').table!.rows;
    expect(needs.map((row) => row[4])).toEqual([
      { text: t.t('report.values.mergedPullRequest', { n: 12 }), href: `${PULL}12` },
      { text: '#14', href: `${PULL}14` },
    ]);
    expect(needs.map((row) => row[3])).toEqual([
      { text: 'merged, but SonarQube still lists the issue', wrap: true },
      { text: 'The quality gate is ERROR on the pull request (new_coverage).', wrap: true },
    ]);
    expect(section(doc, 'skipped').table!.rows[0]![0]!.text).toBe('S1854');
    expect(needs.map((row) => row[2]!.text)).toEqual([t.t('report.steps.record'), t.t('report.steps.verify')]);
    const drills = section(doc, 'drills');
    expect(drills.table!.rows.map((row) => row.map((c) => c.text))).toEqual([
      ['22:20', t.t('report.values.step', { step: 3, of: 6, name: t.t('report.steps.fix') }), '1'],
      ['22:50', t.t('report.values.betweenTasks'), '0'],
    ]);
    expect(drills.paragraphs).toContain(t.t('report.text.restarts', { n: 1 }));
    expect(section(doc, 'issues').paragraphs).toEqual([t.t('report.text.issuesMeasured', { branch: 'main', before: 40, after: 38, time: '04:35' })]);
    expect(section(doc, 'cost').paragraphs).toEqual([
      t.t('report.text.cost', { amount: '1.84', runs: 7 }),
      t.t('report.text.costUnknown', { n: 1 }),
    ]);
    expect(section(doc, 'proof').paragraphs[1]).toBe(t.t('report.rootHash', { hash: w.journal.head() }));
  });

  it('refuses a tampered narrative on the journalled input', () => {
    const dir = dirs.make();
    const w = writeNight(dir);
    withNarrative(w, 'The crew merged 99 fixes.');
    const t = loadLocale('en');
    const summary = section(build(w.journal.entries()), 'summary').paragraphs;
    expect(summary).toEqual([t.t('report.summary.missing', { problem: 'the text holds numbers that are not in the facts: 99' })]);
    withNarrative(w, NARRATIVE, { merged: 2 });
    expect(section(build(w.journal.entries()), 'summary').paragraphs[0]).toMatch(/6\.5/);
    expect(section(build(w.journal.entries()), 'summary').paragraphs[0]).not.toBe(NARRATIVE);
  });

  it('leaves out a narrative written for another locale', () => {
    const { w } = fullNight();
    expect(section(build(w.journal.entries(), 'ms'), 'summary').paragraphs).toEqual([loadLocale('ms').t('report.summary.none')]);
    expect(section(build([]), 'summary').paragraphs).toEqual([loadLocale('en').t('report.summary.none')]);
  });

  it('names an issue by its key without a rule, and renders a row for an unknown issue', () => {
    const doc = build([
      entry(0, 'night.started', { startedAt: T0 }),
      entry(1, 'task.started', { task: 'K', label: 'AZ-K', issue: { key: 'AZ-K' } }),
      entry(2, 'task.finished', { task: 'K', label: 'AZ-K', outcome: 'skipped', reason: 'r' }),
      entry(3, 'attempt.refused', { label: 'AZ-UNKNOWN', step: 'fix', attempt: 1, reason: 'r' }),
      entry(4, 'task.finished', { outcome: 'needs-you', reason: 'r' }),
    ]);
    const issues = 'https://sonar.example/project/issues?id=crew%20target';
    expect(section(doc, 'skipped').table!.rows[0]![0]).toEqual({ text: 'AZ-K', href: `${issues}&issues=AZ-K&open=AZ-K` });
    expect(section(doc, 'undone').table!.rows[0]![0]).toEqual({ text: 'AZ-UNKNOWN', href: `${issues}&issues=AZ-UNKNOWN&open=AZ-UNKNOWN` });
    expect(section(doc, 'needs-you').table!.rows[0]![0]).toEqual({ text: '' });
    expect(toHtml(doc, 'en')).toContain('<td data-label="Issue"></td>');
  });

  it('renders an unfinished and an empty journal', () => {
    const t = loadLocale('en');
    const unfinished = build(writeNight(dirs.make(), { finish: false }).journal.entries());
    expect(unfinished.lead).toBe(t.t('report.lead.unfinished', { start: '2026-12-21 22:00', end: '2026-12-22 00:30', zone: ZONE, hours: '2.5' }));
    const empty = build([]);
    expect(empty.lead).toBe(t.t('report.lead.notStarted'));
    expect(section(empty, 'merged').table!.rows).toEqual([]);
    expect(section(empty, 'summary').paragraphs[0]).toBe(t.t('report.summary.none'));
    expect(toMarkdown(empty)).toContain(t.t('report.empty.merged'));
    expect(toHtml(empty, 'en')).toContain(t.t('report.empty.drills'));
  });

  it('uses every report text key in some rendering', () => {
    const used = new Set<string>();
    for (const locale of ['en', 'ms'] as Locale[]) {
      build(fullNight().w.journal.entries(), locale, used);
      build(writeNight(dirs.make(), { finish: false }).journal.entries(), locale, used);
      build([], locale, used);
      const w = writeNight(dirs.make());
      withNarrative(w, 'Merged 99.');
      build(w.journal.entries(), locale, used);
    }
    for (const reason of ['stopped', 'budget', 'max-tasks', 'queue-empty', 'deadline', 'something else']) {
      build([entry(0, 'night.started', { startedAt: T0 }), entry(60, 'night.finished', { reason })], 'en', used);
    }
    const odd: JournalEntry[] = [entry(0, 'night.started'), entry(1, 'drill.pulled', { n: 1 })];
    for (const [i, step] of ['brief', 'pin', 'merge'].entries()) {
      odd.push(entry(2 + i, 'task.finished', { task: `T${i}`, label: `K${i}`, outcome: 'needs-you', reason: 'r', step }));
    }
    build(odd, 'en', used);
    // Every count, once as one and once as many, with an empty reason.
    for (const n of [1, 2]) {
      const facts = { ...nightFacts([], LINKS), finished: true, flakySuites: n, dropped: n, unplannedRestarts: n, repeated: n };
      const unresumed = { ...nightFacts(odd, LINKS).drills[0]!, resumed: false };
      const needs = nightFacts(odd, LINKS).needsYou.slice(0, n).map((x) => ({ ...x, reason: '' }));
      const undone = Array.from({ length: n }, () => ({ ...needs[0]!, step: 'fix', attempt: 1 }));
      const t = translator('en', used);
      wentWrongText({ ...facts, drills: Array.from({ length: n }, () => unresumed), needsYou: needs, undone }, { t: t.t, where: (r) => r.file });
    }
    const all = localeKeys(loadLocale('en').messages).filter((key) => key.startsWith('report.'));
    expect([...used].sort()).toEqual(all);
  });
});

describe('renderers', () => {
  it('open with what went wrong, before the summary, in Markdown and HTML', () => {
    const t = loadLocale('en');
    const doc = build(fullNight().w.journal.entries());
    const [text] = section(doc, 'went-wrong').paragraphs;
    expect(section(doc, 'went-wrong').paragraphs).toHaveLength(1);
    expect(text).toBe(
      [
        '2 issues need you.',
        'src/b.ts line 3 (#12): merged, but SonarQube still lists the issue.',
        'src/d.ts line 20 (#14): The quality gate is ERROR on the pull request (new_coverage).',
        '1 attempt was thrown away before anything was pushed. Why: the test suite fails with the fix.',
        '1 queued issue was dropped because SonarQube no longer listed it as open.',
        '1 restart was not a drill.',
        '1 piece of finished work was done again.',
      ].join(' '),
    );
    const md = toMarkdown(doc);
    const mdHeading = md.indexOf(`## ${escapeMarkdown(t.t('report.sections.wentWrong'))}`);
    expect(mdHeading).toBeGreaterThan(-1);
    expect(mdHeading).toBeLessThan(md.indexOf(`## ${escapeMarkdown(t.t('report.summary.heading'))}`));
    expect(md.indexOf(escapeMarkdown(text!))).toBeGreaterThan(mdHeading);
    const html = toHtml(doc, 'en');
    const htmlHeading = html.indexOf(`<h2 id="h-went-wrong">${t.t('report.sections.wentWrong')}</h2>`);
    expect(htmlHeading).toBeGreaterThan(-1);
    expect(htmlHeading).toBeLessThan(html.indexOf('<h2 id="h-summary">'));
    expect(html).toContain(`<h2 id="h-went-wrong">${t.t('report.sections.wentWrong')}</h2>\n<p>${escapeHtml(text!)}</p>`);
  });

  it('hold the same numbers in Markdown and HTML', () => {
    const { w } = fullNight();
    const doc = build(w.journal.entries());
    const md = toMarkdown(doc);
    const html = toHtml(doc, 'en');
    expect(markdownNumbers(md).length).toBeGreaterThan(40);
    expect(htmlNumbers(html)).toEqual(markdownNumbers(md));
  });

  it('keep hostile journal text harmless', () => {
    const w = openNight(dirs.make());
    const j = w.journal;
    const evil = 'a | b `c` [x](javascript:alert(1)) <script>alert(2)</script> *_\\\n| new row';
    j.append('night', 'night.started', { startedAt: T0 });
    j.append('night', 'task.started', { task: 'H', label: 'AZ-H', issue: { ...A, key: 'AZ-H', file: '<script>x</script>.ts' } });
    const result = { pullRequest: 5, url: 'javascript:alert(1)', mergeSha: 'f'.repeat(40), gate: '<img src=x onerror=alert(1)>' };
    j.append('gatekeeper', 'step.finished', { task: 'H', step: 'merge', status: 'done', result });
    j.append('night', 'task.finished', { task: 'H', label: 'AZ-H', outcome: 'needs-you', reason: evil, step: 'record' });
    const doc = buildReport(j.entries(), { links: { ...LINKS, repo: 'x' }, translator: translator(), timeZone: ZONE, night: '<b>n</b>' });
    const html = toHtml(doc, 'en');
    expect(html).not.toMatch(/<script|<img|<b>|javascript:alert\(1\)"|href="javascript/i);
    expect(html).toContain('&lt;script&gt;');
    const wentWrong = section(doc, 'went-wrong').paragraphs[0]!;
    expect(wentWrong).toContain('<script>alert(2)</script>');
    expect(html).toContain(`<p>${escapeHtml(wentWrong)}</p>`);
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;.ts line 12 (#5): a | b');
    const md = toMarkdown(doc);
    expect(md).not.toMatch(/(?<!\\)\]\(javascript:/);
    expect(md).not.toMatch(/(?<!\\)<script/);
    const tables: string[][] = [[]];
    for (const line of md.split('\n')) {
      if (line.startsWith('|')) tables.at(-1)!.push(line);
      else if (tables.at(-1)!.length > 0) tables.push([]);
    }
    const filled = tables.filter((rows) => rows.length > 0);
    expect(filled).toHaveLength(2);
    for (const rows of filled) {
      const pipes = rows.map((line) => line.match(/(?<!\\)\|/g)?.length);
      expect(new Set(pipes).size).toBe(1);
    }
    expect(md.split('\n').some((line) => line.startsWith('| new row'))).toBe(false);
  });

  it('writes a semantic, self-contained page', () => {
    const { w } = fullNight();
    const html = toHtml(build(w.journal.entries()), 'en');
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html.match(/<h2[ >]/g)).toHaveLength(SECTION_IDS.length);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain('<th scope="col">');
    expect(html).toContain('<table aria-labelledby="h-merged">');
    expect(html).toContain('<dl>');
    expect(html).toContain('data-label="');
    expect(html).toContain('<td class="wrap" data-label="Where">');
    expect(html).not.toMatch(/<td class="wrap" data-label="(?:Issue|Time)"/);
    expect(html).not.toMatch(/<script|<link|<img|<iframe|url\(|http:\/\//i);
    for (const [, href] of html.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(/^(?:https:\/\/|#lamp-(?:merged|skipped|needsYou|plug)$)/);
  });

  it('draw the same marks in the same order in Markdown and HTML', () => {
    const doc = build(fullNight().w.journal.entries());
    expect(doc.street).toBeDefined();
    const md = toMarkdown(doc);
    const html = toHtml(doc, 'en');
    const block = md.slice(md.indexOf('```text\n') + 8, md.indexOf('\n```\n'));
    const signs: Record<string, string> = { '*': 'merged', '.': 'skipped', '!': 'needsYou', '/': 'plug' };
    const fromMd = block.split('\n').map((line) => {
      const [label, marks = ''] = line.split('  ');
      return [label, ...marks.split(' ').filter((m) => m !== '').map((m) => signs[m])].join(' ');
    });
    const fromHtml = [...html.matchAll(/<li class="hour"><span class="lamps">(.*?)<\/span><span class="clock">([^<]*)<\/span><\/li>/g)].map(
      ([, lamps, label]) => [label, ...[...lamps!.matchAll(/<span class="lamp (\w+)"/g)].map((m) => m[1])].join(' '),
    );
    expect(fromHtml).toEqual(fromMd);
    expect(fromMd.join(' ')).toMatch(/merged/);
    // B merged and needs you: one lamp, a flag.
    expect(fromMd.join(' ').match(/merged/g)).toHaveLength(1);
    expect(md.indexOf('```text')).toBeLessThan(md.indexOf('## '));
    expect(md).toContain('`*` lit: merged, `.` dark: skipped, `!` flag: needs you, `/` gap: plug pulled');
    expect(html).toContain('aria-label="lit: merged, 22:40"');
  });

  it('hold the only h1 in the night head, and draw nothing for an empty journal', () => {
    const html = toHtml(build(fullNight().w.journal.entries()), 'en');
    const head = html.slice(html.indexOf('<header class="night">'), html.indexOf('</header>'));
    expect(head).toMatch(/<h1>/);
    expect(head).toContain('<figure class="street" role="group" aria-label="The street at night">');
    expect(html.slice(html.indexOf('</header>')).match(/<h1[ >]/g)).toBeNull();
    expect(html.indexOf('</header>')).toBeLessThan(html.indexOf('<main>'));
    const empty = build([]);
    expect(empty.street).toBeUndefined();
    const emptyHtml = toHtml(empty, 'en');
    expect(emptyHtml).toContain('<header class="night">');
    expect(emptyHtml).not.toContain('<svg');
    expect(toMarkdown(empty)).not.toContain('```');
  });

  it('break the ground line with the plug: a cable from edge to edge, plug and socket apart', () => {
    const html = toHtml(build(fullNight().w.journal.entries()), 'en');
    const symbol = /<symbol id="lamp-plug" viewBox="0 0 16 50">(.*?)<\/symbol>/.exec(html)?.[1];
    expect(symbol).toBeDefined();
    expect(symbol).toContain('<path class="cable" d="M0 49H2.5M16 49H13.5"/>');
    const heights = [...symbol!.matchAll(/height="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(10);
    expect(html).toContain('<span class="key plug"><svg aria-hidden="true" viewBox="0 0 16 50">');
    expect(html).toMatch(/<span class="lamp plug"[^>]*><svg aria-hidden="true" viewBox="0 0 16 50">/);
    expect(html).toContain('<symbol id="lamp-merged" viewBox="0 0 16 48">');
  });

  it('select every drawn shape by its own classes alone, so Chromium paints the copies <use> shows', () => {
    const html = toHtml(build(fullNight().w.journal.entries()), 'en');
    const symbols = between(html, '<symbol ', '</symbol>');
    const classes = new Set(symbols.flatMap((s) => between(s, 'class="', '"')).flatMap((c) => c.split(' ')));
    expect([...classes]).toEqual(expect.arrayContaining(['iron', 'glass', 'lit', 'glow', 'flag', 'cable', 'pin']));
    const selectors = between(html, '<style>', '</style>').flatMap(cssSelectors);
    for (const name of classes) {
      const naming = selectors.filter((s) => classesOf(s).includes(name));
      expect(naming, name).not.toHaveLength(0);
      for (const selector of naming) expect([' ', '>', '+', '~'].filter((c) => selector.includes(c)), selector).toEqual([]);
    }
    // The print glow overrides the base glow.
    expect(selectors.lastIndexOf('.glow')).toBeGreaterThan(selectors.indexOf('.glow'));
  });

  it('escape a hostile street label', () => {
    const doc = build(fullNight().w.journal.entries());
    const evil = '"><script>alert(1)</script>';
    doc.street!.hours[0]!.marks[0]!.label = evil;
    doc.street!.heading = evil;
    doc.street!.legend[0]!.text = evil;
    const html = toHtml(doc, 'en');
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('aria-label="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(toMarkdown(doc)).not.toMatch(/(?<!\\)<script/);
  });

  it('style every colour through custom properties and stack tables on narrow screens', () => {
    expect(REPORT_STYLE).toContain('prefers-color-scheme: dark');
    expect(REPORT_STYLE).toContain('main { max-width: 64rem;');
    expect(REPORT_STYLE).toContain('p, .lead, dl { max-width: 70ch; }');
    expect(REPORT_STYLE).toContain('th, td { overflow-wrap: normal; word-break: normal; }');
    expect(REPORT_STYLE).toContain('td.wrap { overflow-wrap: anywhere; }');
    expect(REPORT_STYLE).toContain('content: attr(data-label)');
    expect(REPORT_STYLE).toContain('@media (max-width: 47.99rem)');
    expect(REPORT_STYLE).toContain('grid-template-columns: 7.5rem minmax(0, 1fr)');
    expect(REPORT_STYLE).not.toContain('639.98px');
    // The definition list keeps its two columns when stacked.
    expect(REPORT_STYLE.match(/grid-template-columns: minmax\(0, 1fr\)/g)).toHaveLength(1);
    expect(REPORT_STYLE).toMatch(/thead \{[^}]*position: absolute; top: 0; left: 0; width: 1px;[^}]*overflow: hidden;/);
    expect(REPORT_STYLE).toContain('table { position: relative; }');
    expect(REPORT_STYLE).toContain('system-ui');
    expect(REPORT_STYLE).not.toMatch(/backdrop-filter|animation|transition|text-transform|uppercase/);
    // Every ground line of a row on one level: the border does not count inside the minimum height.
    expect(REPORT_STYLE).toMatch(/\.lamps \{[^}]*box-sizing: content-box; min-height: 3rem;[^}]*border-bottom: 2px solid var\(--iron\);/);
    // The plug hangs over the ground line, hides it, and its cable carries it on at the same thickness.
    expect(REPORT_STYLE).toContain('.lamp.plug { height: calc(3rem + 2px); margin-bottom: -2px; background: var(--night); }');
    expect(REPORT_STYLE).toContain('\n.cable { fill: none; stroke: var(--iron); stroke-width: 2; }');
    // The lines under the numbers list run unbroken: no column gap, the term keeps its distance by padding.
    expect(REPORT_STYLE).toMatch(/dl \{[^}]*gap: 0;/);
    expect(REPORT_STYLE).not.toMatch(/dl \{[^}]*gap: 0 /);
    expect(REPORT_STYLE).toContain('dt { color: var(--muted); padding-right: 1rem; }');
    for (const line of REPORT_STYLE.split('\n')) {
      if (/#[0-9a-f]{3,8}\b|rgb|hsl/i.test(line)) expect(line.trim()).toMatch(/^--/);
    }
  });
});

describe('writeReport', () => {
  it('writes both files from a checked journal, the same bytes each time, without touching the journal', () => {
    const { dir, w } = fullNight();
    const journalBefore = readFileSync(join(dir, JOURNAL_FILE));
    expect(writeReport(dir, OPTIONS)).toEqual(['MORNING-REPORT.md', 'MORNING-REPORT.html']);
    const md = readFileSync(join(dir, 'MORNING-REPORT.md'), 'utf8');
    const html = readFileSync(join(dir, 'MORNING-REPORT.html'), 'utf8');
    writeReport(dir, OPTIONS);
    expect(readFileSync(join(dir, 'MORNING-REPORT.md'), 'utf8')).toBe(md);
    expect(readFileSync(join(dir, 'MORNING-REPORT.html'), 'utf8')).toBe(html);
    expect(readFileSync(join(dir, JOURNAL_FILE)).equals(journalBefore)).toBe(true);
    const hash = verifyChain(join(dir, JOURNAL_FILE)).rootHash;
    expect(hash).toBe(w.journal.head());
    expect(md).toContain(hash);
    expect(html).toContain(hash);
    for (const text of [md, html]) {
      for (const path of [dir, tmpdir(), process.cwd(), '/home/', '/Users/']) expect(text).not.toContain(path);
    }
  });

  it('names another locale in the file names and renders it without a missing key', () => {
    const { dir } = fullNight();
    expect(writeReport(dir, { ...OPTIONS, locale: 'ms' })).toEqual(['MORNING-REPORT.ms.md', 'MORNING-REPORT.ms.html']);
    const ms = loadLocale('ms');
    expect(readFileSync(join(dir, 'MORNING-REPORT.ms.html'), 'utf8')).toContain('<html lang="ms">');
    expect(readFileSync(join(dir, 'MORNING-REPORT.ms.md'), 'utf8')).toContain(ms.t('report.sections.proof'));
  });

  it('renders an empty journal file', () => {
    const dir = dirs.make();
    writeFileSync(join(dir, JOURNAL_FILE), '');
    expect(writeReport(dir, OPTIONS)).toHaveLength(2);
  });

  it('refuses a broken chain', () => {
    const { dir } = fullNight();
    const file = join(dir, JOURNAL_FILE);
    writeFileSync(file, readFileSync(file, 'utf8').replace('deadline', 'budget'));
    expect(() => writeReport(dir, OPTIONS)).toThrow(/broken/);
  });
});
