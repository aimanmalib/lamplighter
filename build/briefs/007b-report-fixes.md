# Brief 007b — fixes from SonarQube, a live Reporter run and the first screenshots

Read `src/facts.ts`, `src/narrative.ts`, `src/report.ts`, `src/report-style.ts`, `src/agents/reporter.ts`, `src/agents/gatekeeper.ts` and their tests, plus `test/night-journal.ts`. Same hard rules as brief 007 (strict SonarQube profile, complexity ≤ 15, files ≤ 400 lines, no visible words in `src/`, no new dependency). `locales/` already holds the
one new key (`report.values.mergedPullRequest`); do not edit it. Write files only with your file tools; in the shell run ONLY the two check commands at the end.

1. SonarQube on the pull request: `typescript:S7750` in `src/agents/gatekeeper.ts` `journalledReceipt` (use one `findLast`), `typescript:S8786` for the `NUMBER` expression in `src/narrative.ts` (backtracking). Recognise a number without that expression, for example by splitting at the first `.` and checking the comma groups with small linear checks. Same behaviour: `1,204`, `1204`, `6.50`, `14` are numbers, `1,2`, `1.2.3` are exact tokens.
2. `hours` must never be rounded up: 5.99 hours is `5.9`, because six hours is a claim people check. Round down to one decimal.
3. A merge that landed is always listed in `merged`, also when the journal ends before the task finished (a report made in the middle of the night). Such a task still sets `openTask`.
4. The money in the summary differed from the table (1.84 and 1.86), because the Reporter's own call costs money too. Remove `costUsd` from `narrativeInput`.
5. Clearer input names, because the agent wrote "1 repeat" and "1 fix was undone" for a fix that was merged on the next attempt: in `narrativeInput` rename `undone` to `attemptsThrownAwayThenRetried`, `undoneReasons` to `attemptsThrownAwayReasons`, `repeated` to `finishedWorkDoneAgainAfterRestarts`, `drills` to `plannedCrashDrills`, `confirmed` to `mergedAndConfirmedClosedBySonarQube`. Instructions: add that nothing may be
   compared with things outside the JSON (prices, coffee, other teams), and that zero counts need no mention, except that finished work done again after drills may be reported as 0.
6. `summary.note` appears only when a narrative is shown; not under `summary.missing` or `summary.none`.
7. The `issue` cell shows the rule without its language prefix (`S1481` for `typescript:S1481`; the issue key when the rule is empty), linked to the issue on SonarQube: `<sonarHost>/project/issues?id=<project>&issues=<key>&open=<key>`, encoded, `null` when host or project is empty. Put `issueUrl` in the facts next to the other urls. A row for an unknown issue still renders.
8. In "Needs you" every pull request number is a link; when its merge landed the text is `report.values.mergedPullRequest`.
9. Style: on the desktop screenshot words broke in the middle (`Issu e`, `22:4 0`, `rec ord`). `main` may be up to `64rem` wide with paragraphs, lead and the definition list at most `70ch`; in tables above 640 px words never break inside (`overflow-wrap: normal; word-break: normal` on `th, td`), only cells holding a file name or a reason may break anywhere. Give those cells a class or attribute through the neutral document (for example `wrap: true` on a cell), not
   by matching text. At 641 to 800 px wide the page must still not scroll sideways: raise the stacking breakpoint from 640 px to `48rem`. In the stacked layout put each label and value side by side (a grid of `7.5rem` and the rest) so a phone page is about half as long, and keep the definition list in two columns there too. The visually hidden `thead` must not extend past the page.
10. Tests for each point (a regression test that fails on the old code), in the existing files. Split a test or source file before it passes 400 lines.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/facts.test.ts test/narrative.test.ts test/reporter.test.ts test/report.test.ts test/gatekeeper.test.ts test/i18n.test.ts`, get both clean, then stop. Report the last lines and anything you could not follow.
