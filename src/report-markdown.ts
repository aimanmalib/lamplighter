import type { Cell, ReportDocument, Section, Table } from './report.js';

const SPECIAL = ['|', '`', '<', '*', '_', '[', ']'];
const LINE_BREAKS = ['\r\n', '\r', '\n', '\u2028', '\u2029'];

/** Journal text as inline Markdown that cannot change the layout. */
export function escapeMarkdown(text: string): string {
  let out = text.replaceAll('\\', '\\\\');
  for (const mark of SPECIAL) out = out.replaceAll(mark, `\\${mark}`);
  for (const lineBreak of LINE_BREAKS) out = out.replaceAll(lineBreak, ' ');
  return out;
}

/** The URL when it is `https:`, encoded so that it cannot end the link or the table cell; else `undefined`. */
export function safeHttpsUrl(href: string | undefined): string | undefined {
  if (href === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  return url.protocol === 'https:' ? url.href : undefined;
}

function markdownUrl(url: string): string {
  return url.replaceAll('(', '%28').replaceAll(')', '%29').replaceAll('|', '%7C').replaceAll(' ', '%20');
}

function cellText(cell: Cell): string {
  const text = escapeMarkdown(cell.text);
  const url = safeHttpsUrl(cell.href);
  return url === undefined || text === '' ? text : `[${text}](${markdownUrl(url)})`;
}

function tableLines(table: Table): string[] {
  if (table.rows.length === 0) return ['', escapeMarkdown(table.empty)];
  const row = (cells: string[]): string => `| ${cells.join(' | ')} |`;
  return [
    '',
    row(table.columns.map((c) => escapeMarkdown(c))),
    row(table.columns.map(() => '---')),
    ...table.rows.map((cells) => row(cells.map((c) => cellText(c)))),
  ];
}

function sectionLines(section: Section): string[] {
  const out = [`## ${escapeMarkdown(section.heading)}`];
  for (const paragraph of section.paragraphs) out.push('', escapeMarkdown(paragraph));
  if (section.list !== undefined) {
    out.push('');
    for (const { term, value } of section.list) out.push(`- ${escapeMarkdown(term)}: ${escapeMarkdown(value)}`);
  }
  if (section.table !== undefined) out.push(...tableLines(section.table));
  return out;
}

/** The report as Markdown. */
export function toMarkdown(doc: ReportDocument): string {
  const out = [`# ${escapeMarkdown(doc.title)}`, '', escapeMarkdown(doc.lead)];
  for (const section of doc.sections) out.push('', ...sectionLines(section));
  return `${out.join('\n')}\n`;
}
