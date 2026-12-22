import { safeHttpsUrl } from './report-markdown.js';
import { REPORT_STYLE } from './report-style.js';
import type { Cell, ReportDocument, Section, Table } from './report.js';
import { MARK_KINDS, type MarkKind, type ReportStreet } from './street.js';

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

// The lamps, 16 by 48 units with the ground at y = 48, told apart by shape; colours come from the classes alone.
// The plug is 16 by 50: it hangs over the 2 px ground line of its hour, covers it, and carries it on as a cable at
// y = 49 up to the plug, then from the socket on; plug and socket face each other across a clear gap.
const POST = '<rect class="iron" x="7.25" y="13" width="1.5" height="35"/><rect class="iron" x="5" y="46.5" width="6" height="1.5"/>';
const CAP = '<path class="iron" d="M5 5.5 8 2.5 11 5.5Z"/>';
const LANTERN = 'M3.5 5.5H12.5L10.5 13H5.5Z';
const OUTLINED = `${POST}<path class="glass" d="${LANTERN}"/>${CAP}`;
const DRAWINGS: Readonly<Record<MarkKind, string>> = {
  merged: `<path class="glow" d="M5.5 13H10.5L15 48H1Z"/>${POST}<path class="glass lit" d="${LANTERN}"/>${CAP}`,
  skipped: OUTLINED,
  needsYou: `${OUTLINED}<path class="flag" d="M8.75 16 15 19 8.75 22Z"/>`,
  plug: [
    '<path class="cable" d="M0 49H2.5M16 49H13.5"/>',
    '<rect class="iron" x="2.5" y="40" width="4" height="10" rx="0.75"/>',
    '<path class="pin" d="M6.5 43H8.5M6.5 47H8.5"/>',
    '<rect class="glass" x="10.5" y="38.5" width="3" height="11" rx="0.75"/>',
  ].join(''),
};
const VIEW_BOXES: Readonly<Record<MarkKind, string>> = {
  merged: '0 0 16 48',
  skipped: '0 0 16 48',
  needsYou: '0 0 16 48',
  plug: '0 0 16 50',
};

function sprite(): string {
  const symbols = MARK_KINDS.map((kind) => `<symbol id="lamp-${kind}" viewBox="${VIEW_BOXES[kind]}">${DRAWINGS[kind]}</symbol>`);
  return `<svg class="sprite" aria-hidden="true" focusable="false">${symbols.join('')}</svg>`;
}

function lampArt(kind: MarkKind): string {
  return `<svg aria-hidden="true" viewBox="${VIEW_BOXES[kind]}"><use href="#lamp-${escapeHtml(kind)}"/></svg>`;
}

function markHtml(kind: MarkKind, label: string): string {
  const text = escapeHtml(label);
  return `<span class="lamp ${escapeHtml(kind)}" role="img" aria-label="${text}" title="${text}">${lampArt(kind)}</span>`;
}

function streetHtml(street: ReportStreet): string[] {
  const hours = street.hours.map((h) => {
    const lamps = h.marks.map((m) => markHtml(m.kind, m.label)).join('');
    return `<li class="hour"><span class="lamps">${lamps}</span><span class="clock">${escapeHtml(h.label)}</span></li>`;
  });
  const legend = street.legend.map((l) => `<li><span class="key ${escapeHtml(l.kind)}">${lampArt(l.kind)}</span>${escapeHtml(l.text)}</li>`);
  return [
    sprite(),
    `<figure class="street" role="group" aria-label="${escapeHtml(street.heading)}">`,
    '<ol class="hours">',
    ...hours,
    '</ol>',
    '<figcaption>',
    `<p>${escapeHtml(street.caption)}</p>`,
    '<ul class="legend">',
    ...legend,
    '</ul>',
    '</figcaption>',
    '</figure>',
  ];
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
    '<header class="night">',
    '<div class="inner">',
    `<h1>${escapeHtml(doc.title)}</h1>`,
    `<p class="lead">${escapeHtml(doc.lead)}</p>`,
  ];
  if (doc.street !== undefined) out.push(...streetHtml(doc.street));
  out.push('</div>', '</header>', '<main>');
  for (const section of doc.sections) out.push(...sectionHtml(section));
  out.push('</main>', '</body>', '</html>');
  return `${out.join('\n')}\n`;
}
