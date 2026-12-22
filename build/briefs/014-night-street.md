# Brief 014 — the night street: one lamp for each issue in the morning report

This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`, the config files. Write files only with your file tools; in the shell run only the check command at the end. Keep functions under complexity 15, use a `Set` for membership checks, modules under 400 lines. Suppress no rule.

The morning report is correct but looks like any page. It gets one picture of its own, drawn by code from the journal: a street at night with one lamp for each issue. The texts are ready in `locales/*.json` under `report.street`.

## 1. Data: new `src/street.ts`

`nightStreet(facts: NightFacts, timeZone: string): StreetHour[]`, pure, with
`type MarkKind = 'merged' | 'skipped' | 'needsYou' | 'plug'`, `interface StreetMark { kind: MarkKind; time: string }` (ISO time of the fact) and `interface StreetHour { label: string; marks: StreetMark[] }`.

- Marks: every `merged`, `skipped`, `needsYou` fact, and a `plug` for every drill, sorted by time (stable). One lamp per issue: a needs-you fact with `merged: true` removes the merged mark with the same non-empty `issue`, once; the flag stays. A fact whose time cannot be parsed is left out.
- Hours are local clock hours in `timeZone`, label `HH:00`, from the hour of `startedAt` to the later of `endedAt` and the last mark, in order. An hour in which nothing finished is kept with no marks: a dark stretch is a fact too. A mark is in the hour of its local time, also in a zone with a half-hour offset and across midnight. The same clock hour on two dates is two hours. Bound the loop: when the range is over 24 hours, keep only the hours that hold marks.
- No marks at all, or no `startedAt`: an empty list.

`ReportDocument` gains an optional `street?: { heading: string; caption: string; legend: { kind: MarkKind; text: string }[]; hours: { label: string; marks: { kind: MarkKind; label: string }[] }[] }`, set in `buildReport` only when there are hours. A mark's `label` is its legend text plus its local time, for example `lit: merged, 22:40`. The legend always names all four kinds, in the order above. If `src/report.ts` would grow past 340 lines, put the building function in `src/street.ts`.

## 2. Markdown

After the lead and before the first section, when `street` is set: the caption as a paragraph, then a fenced `text` block with one line per hour, `22:00  * * . / !` (label, two spaces, marks joined by a space; an empty hour is the label alone), then the legend as one line: `* lit: merged, . dark: skipped, ! flag: needs you, / gap: plug pulled`, with the marks in inline code. No `h2`. Marks: merged `*`, skipped `.`, needsYou `!`, plug `/`.

## 3. HTML

The page is morning; its head is still night. Wrap title, lead and street in `<header class="night">` before `<main>`, full width, with an inner `<div class="inner">` that has the same 64rem width and side padding as `main`. `main` keeps only the sections. An empty journal still gets the header, without the street.

The street is a `<figure class="street" role="group" aria-label="HEADING">` holding:

- `<ol class="hours">`, one `<li class="hour">` per hour, with `<span class="lamps">` and below it `<span class="clock">22:00</span>`. The number test compares the visible text of both formats, so no other digits may appear as text.
- each mark is `<span class="lamp KIND" role="img" aria-label="LABEL" title="LABEL"><svg aria-hidden="true" viewBox="0 0 16 48"><use href="#lamp-KIND"/></svg></span>`; every text escaped. `href` tests in `test/report.test.ts` demand https links: allow exactly `#lamp-…` there and nothing else.
- one hidden `<svg>` with the four `<symbol>`s, only when there is a street.
- `<figcaption>`: the caption, then the legend as a list, each entry with its own small lamp drawing (`aria-hidden`) and its text.

The drawings, 16 by 48 units, ground at y = 48, told apart by SHAPE and not by colour alone, coloured only through classes and custom properties:
- `merged`: iron post, a four-sided lantern (wider at the top, small cap) filled with gaslight, and a pale cone of light from the lantern to the ground, 14 units wide at the ground, same colour at about 0.2 opacity.
- `skipped`: the same post and lantern, only outlined, no fill, no cone.
- `needsYou`: the outlined lamp with a filled pennant flying from the post, in the flag colour.
- `plug`: no lamp. A cable from the left and one from the right along the ground, with a plug end and a socket end that do not meet.

## 4. Style (`src/report-style.ts`)

- The palette is a blue hour, not cream. Light: `--bg #f3f6fa`, `--fg #18213a`, `--muted #4d5973`, `--link #1f4fa3`, `--line #cdd6e3`, `--panel #e5ebf3`. Dark: `--bg #131a30`, `--fg #e6ebf5`, `--muted #a7b2ca`, `--link #9dc0ff`, `--line #323d5c`, `--panel #1c2542`. The head is the same in both: `--night #202b52`, `--night-fg #f2f4fb`, `--night-muted #b9c3de`, `--gas #ffcf5c`, `--iron #8d9ac0`, `--flag #ff9a7a`. Colours only in custom property lines, as the test demands.
- Type: headings in `ui-serif, "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif`, weight 600, `text-wrap: balance`; h1 about 2.4rem on wide screens and 1.8rem below 48rem, h2 1.35rem. Body keeps the system sans. Tables use tabular numerals.
- Hours are a wrapping flex row without gaps, so the ground runs on: each hour `flex: 1 1 auto; min-width: 3.5rem` with a 2px iron ground line under its lamps; `.lamps` wraps and has a minimum height of one lamp, lamps stand on the ground at the left, 1rem wide and 3rem high; rows of hours 0.75rem apart. The hour label is 0.8rem, tabular, `--night-muted`, with a short tick up to the ground line at its left edge. No sideways overflow at 320 px, also when one hour holds 40 marks. The last row may stretch.
- Section headings lose their rule above; the space above a heading (2.75rem) separates sections. The numbers list becomes rows with a thin line under each, still two columns inside `max-width: 70ch`; its two-column text `grid-template-columns: minmax(0, 1fr)` stays exactly once.
- `::selection`, `accent` focus rings and link underlines (offset 0.15em) come from the palette. No animation, no transition, no gradient, no shadow, no `backdrop-filter`, no uppercase.
- Printing: `@media print` keeps the head readable without background colours (dark text and iron outlines on white).
- Every string that `test/report.test.ts` demands of the style stays, except where this brief changes it.

## Tests

New `test/street.test.ts` for the data (order, one lamp for a merged issue that needs you, empty hours, midnight, half-hour zone `Asia/Kolkata`, a range over 24 hours, no marks, bad time). In `test/report.test.ts`: both formats draw the same marks in the same order; the head holds the only `h1`; an empty journal has no `<svg`; a hostile label is escaped; numbers still agree. Update a test only where this brief changes what it asserts.

## Done when

Run ONLY `npx tsc --noEmit && npx vitest run test/street.test.ts test/report.test.ts test/reporter.test.ts test/locales.test.ts` (leave out a file that does not exist), get it clean, then stop. Report the last lines and anything you could not follow.
