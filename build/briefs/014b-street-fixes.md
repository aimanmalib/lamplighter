# Brief 014b — three faults seen in the screenshots of the night street

This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`, the config files. Write files only with your file tools; in the shell run only the check command at the end. Change nothing beyond this list.

1. `src/report-style.ts`: the ground line of an hour without marks stands 2 px higher than its neighbours in the same row, because the border counts inside the minimum height of `.lamps`. All ground lines in a row must be on one level.
2. The plug must really break the street. Now the ground line runs on under it, while the legend calls it a gap. In a `plug` mark the drawing covers the ground line of the hour: the line stops at the left edge of the mark, the drawing continues it as a cable at the same height and thickness, plug and socket face each other with a clear gap, and the line starts again at the right edge. Draw plug and socket about twice as high as now, so they are easy to see at 16 px wide. In the legend the same drawing stands at the foot of its key.
3. The thin lines under the rows of the numbers list are broken by the column gap. Make each row one unbroken line (for example no column gap, and padding on the term instead). `grid-template-columns: minmax(0, 1fr)` stays exactly once.

Add an assertion to `test/report.test.ts` for each where the text of the style can show it.

## Done when

Run ONLY `npx tsc --noEmit && npx vitest run test/report.test.ts test/street.test.ts`, get it clean, then stop.
