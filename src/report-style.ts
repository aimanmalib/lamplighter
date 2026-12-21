/**
 * The stylesheet of the HTML report. Every colour is a custom property; light and dark follow the reader's system.
 * Below 48rem each table row becomes a stacked block whose cells name their column beside their value, so a 320 px
 * screen never scrolls sideways. Above it words in table cells never break inside, except in cells marked `wrap`.
 */
export const REPORT_STYLE = `
:root {
  color-scheme: light dark;
  --bg: #fbfaf7;
  --fg: #1d1c1a;
  --muted: #5a554d;
  --link: #0a58a8;
  --line: #d8d3c8;
  --panel: #f1eee6;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161519;
    --fg: #ebe8e2;
    --muted: #aaa498;
    --link: #8cb9ff;
    --line: #3b3934;
    --panel: #212026;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 1rem;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
main { max-width: 64rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
p, .lead, dl { max-width: 70ch; }
h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 0.75rem; }
h2 { font-size: 1.2rem; line-height: 1.3; margin: 2rem 0 0.5rem; padding-top: 0.5rem; border-top: 1px solid var(--line); }
p { margin: 0.5rem 0; }
.lead { color: var(--muted); }
a { color: var(--link); }
a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
dl { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.25rem 1rem; margin: 0.5rem 0; }
dl > div { display: contents; }
dt { color: var(--muted); }
dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; margin: 0.75rem 0; font-size: 0.95rem; }
th, td { text-align: left; vertical-align: top; padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--line); }
th, td { overflow-wrap: normal; word-break: normal; }
td.wrap { overflow-wrap: anywhere; }
th { background: var(--panel); font-weight: 600; }
@media (max-width: 47.99rem) {
  table { position: relative; }
  table, tbody, tr { display: block; width: 100%; }
  thead {
    position: absolute; top: 0; left: 0; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0;
    overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap;
  }
  thead tr { width: 1px; height: 1px; padding: 0; margin: 0; border: 0; }
  tr { border: 1px solid var(--line); border-radius: 0.4rem; margin: 0 0 0.75rem; padding: 0.25rem 0.5rem; background: var(--panel); }
  td {
    display: grid; grid-template-columns: 7.5rem minmax(0, 1fr); gap: 0 0.75rem;
    border-bottom: 0; padding: 0.2rem 0; overflow-wrap: anywhere;
  }
  td::before { content: attr(data-label); font-weight: 600; color: var(--muted); }
}
`;
