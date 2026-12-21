import { safeHttpsUrl } from './report-markdown.js';
import { REPORT_STYLE } from './report-style.js';
import type { Cell, ReportDocument, Section, Table } from './report.js';

const ENTITIES: ReadonlyArray<[string, string]> = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
];
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; form-action 'none'; base-uri 'none'";

export function escapeHtml(text: string): string {
  let out = text;
  for (const [char, entity] of ENTITIES) out = out.replaceAll(char, entity);
  return out;
}

function cellHtml(cell: Cell, label: string): string {
  const url = safeHttpsUrl(cell.href);
  const text = escapeHtml(cell.text);
  const content = url === undefined || text === '' ? text : `<a href="${escapeHtml(url)}">${text}</a>`;
  const wrap = cell.wrap === true ? ' class="wrap"' : '';
  return `<td${wrap} data-label="${escapeHtml(label)}">${content}</td>`;
}

function tableHtml(table: Table, headingId: string): string[] {
  if (table.rows.length === 0) return [`<p>${escapeHtml(table.empty)}</p>`];
  const head = table.columns.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('');
  const rows = table.rows.map((cells) => {
    const tds = cells.map((cell, i) => cellHtml(cell, table.columns[i] ?? '')).join('');
    return `<tr>${tds}</tr>`;
  });
  return [`<table aria-labelledby="${headingId}">`, `<thead><tr>${head}</tr></thead>`, '<tbody>', ...rows, '</tbody>', '</table>'];
}

function sectionHtml(section: Section): string[] {
  const id = `h-${escapeHtml(section.id)}`;
  const out = [`<section aria-labelledby="${id}">`, `<h2 id="${id}">${escapeHtml(section.heading)}</h2>`];
  for (const paragraph of section.paragraphs) out.push(`<p>${escapeHtml(paragraph)}</p>`);
  if (section.list !== undefined) {
    out.push('<dl>');
    for (const { term, value } of section.list) out.push(`<div><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value)}</dd></div>`);
    out.push('</dl>');
  }
  if (section.table !== undefined) out.push(...tableHtml(section.table, id));
  out.push('</section>');
  return out;
}

/** The report as one self-contained HTML page: no script, no external request, every text escaped. */
export function toHtml(doc: ReportDocument, locale: string): string {
  const out = [
    '<!doctype html>',
    `<html lang="${escapeHtml(locale)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(doc.title)}</title>`,
    `<style>${REPORT_STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    `<h1>${escapeHtml(doc.title)}</h1>`,
    `<p class="lead">${escapeHtml(doc.lead)}</p>`,
  ];
  for (const section of doc.sections) out.push(...sectionHtml(section));
  out.push('</main>', '</body>', '</html>');
  return `${out.join('\n')}\n`;
}
