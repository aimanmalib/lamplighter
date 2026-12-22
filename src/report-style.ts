/**
 * The stylesheet of the HTML report. Every colour is a custom property; light and dark follow the reader's system.
 * The page is a blue hour: its body is morning, its head is still night, the same in light and dark, with the street of
 * lamps drawn on it. Below 48rem each table row becomes a stacked block whose cells name their column beside their
 * value, so a 320 px screen never scrolls sideways. Above it words in table cells never break inside, except in cells
 * marked `wrap`.
 * The drawn shapes are selected by their own classes alone, with no ancestor, because the page shows each `<symbol>`
 * through `<use>` and Chromium does not match the copy against ancestors outside the `<symbol>`.
 */
export const REPORT_STYLE = `
:root {
  color-scheme: light dark;
  --bg: #f3f6fa;
  --fg: #18213a;
  --muted: #4d5973;
  --link: #1f4fa3;
  --line: #cdd6e3;
  --panel: #e5ebf3;
  --night: #202b52;
  --night-fg: #f2f4fb;
  --night-muted: #b9c3de;
  --gas: #ffcf5c;
  --iron: #8d9ac0;
  --flag: #ff9a7a;
  accent-color: var(--link);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #131a30;
    --fg: #e6ebf5;
    --muted: #a7b2ca;
    --link: #9dc0ff;
    --line: #323d5c;
    --panel: #1c2542;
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
::selection { background: var(--gas); color: var(--night); }
main { max-width: 64rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
p, .lead, dl { max-width: 70ch; }
h1, h2 {
  font-family: ui-serif, "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
  font-weight: 600;
  text-wrap: balance;
}
h1 { font-size: 2.4rem; line-height: 1.15; margin: 0 0 0.75rem; }
h2 { font-size: 1.35rem; line-height: 1.3; margin: 2.75rem 0 0.5rem; }
main > section:first-child > h2 { margin-top: 0.5rem; }
p { margin: 0.5rem 0; }
.lead { color: var(--muted); }
a { color: var(--link); text-decoration-color: var(--link); text-underline-offset: 0.15em; }
a:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
dl { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0; margin: 0.5rem 0; }
dl > div { display: contents; }
dt, dd { padding: 0.35rem 0; border-bottom: 1px solid var(--line); }
dt { color: var(--muted); padding-right: 1rem; }
dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
table { width: 100%; border-collapse: collapse; margin: 0.75rem 0; font-size: 0.95rem; font-variant-numeric: tabular-nums; }
th, td { text-align: left; vertical-align: top; padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--line); }
th, td { overflow-wrap: normal; word-break: normal; }
td.wrap { overflow-wrap: anywhere; }
th { background: var(--panel); font-weight: 600; }
.night { background: var(--night); color: var(--night-fg); }
.night .inner { max-width: 64rem; margin: 0 auto; padding: 2rem 1rem 1.75rem; }
.night .lead { color: var(--night-muted); }
.night ::selection { background: var(--gas); color: var(--night); }
.sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
.iron { fill: var(--iron); }
.glass { fill: none; stroke: var(--iron); stroke-width: 1; stroke-linejoin: round; }
.glass.lit { fill: var(--gas); }
.glow { fill: var(--gas); opacity: 0.2; }
.flag { fill: var(--flag); }
.cable { fill: none; stroke: var(--iron); stroke-width: 2; }
.pin { fill: none; stroke: var(--iron); stroke-width: 1; }
.street { margin: 1.5rem 0 0; max-width: 100%; }
.hours { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; column-gap: 0; row-gap: 0.75rem; }
.hour { flex: 1 1 auto; min-width: 3.5rem; max-width: 100%; display: flex; flex-direction: column; }
.lamps {
  display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: flex-start;
  box-sizing: content-box; min-height: 3rem; padding: 0 0.25rem; border-bottom: 2px solid var(--iron);
}
.lamp { display: block; flex: none; width: 1rem; height: 3rem; }
.lamp.plug { height: calc(3rem + 2px); margin-bottom: -2px; background: var(--night); }
.lamp svg { display: block; width: 100%; height: 100%; }
.clock {
  position: relative; padding: 0.2rem 0 0 0.3rem;
  font-size: 0.8rem; font-variant-numeric: tabular-nums; color: var(--night-muted);
}
.clock::before { content: ""; position: absolute; left: 0; top: 0; height: 0.45rem; border-left: 1px solid var(--iron); }
.street figcaption { margin: 1rem 0 0; color: var(--night-muted); font-size: 0.9rem; }
.legend { list-style: none; margin: 0.5rem 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 0.25rem 1.25rem; }
.legend li { display: flex; align-items: flex-end; gap: 0.4rem; }
.key svg { display: block; width: 0.6rem; height: 1.8rem; }
@media (max-width: 47.99rem) {
  h1 { font-size: 1.8rem; }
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
@media print {
  :root {
    --bg: #ffffff;
    --fg: #111111;
    --muted: #333333;
    --night: #ffffff;
    --night-fg: #111111;
    --night-muted: #333333;
    --iron: #333333;
    --gas: #ffffff;
    --flag: #555555;
  }
  .night { border-bottom: 1px solid var(--iron); }
  .glow { fill: var(--iron); opacity: 0.2; }
}
`;
