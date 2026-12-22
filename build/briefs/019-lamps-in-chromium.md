# Brief 019 — the lamps of the morning report are black in Chromium

No network, no commit. Only `src/report-style.ts` and `test/report.test.ts`; keep the public names. Write files only with your file tools.

In Chromium every lamp, glow and flag at the head of the HTML report is a black shape; WebKit paints them right. The rules in `src/report-style.ts` reach the shapes through an ancestor (`.sprite .glow`). The page shows each `<symbol>` through `<use>`, and Chromium does not match the copy against ancestors outside the `<symbol>`. The same rules without the ancestor were tried by hand and give the right colours in both browsers.

1. In `REPORT_STYLE`, every rule that paints a drawn shape selects the shape by its own classes alone: `.iron`, `.glass`, `.glass.lit`, `.glow`, `.flag`, `.cable`, `.pin`. This includes the `.glow` rule in the `@media print` block, which must stay after the base rule. Declarations and order stay. The rule for `.sprite` itself stays.
2. One sentence in the comment above `REPORT_STYLE` says why these selectors have no ancestor.
3. Correct the existing expectation on `.sprite .cable`.
4. A new test in `test/report.test.ts`, on the HTML that `toHtml` returns for a report with a street: collect every class used inside the `<symbol>` elements (at least the seven above). For each class, take every selector of the `<style>` element that names it, inside `@media` blocks too. There is at least one, and none holds a space or a combinator (`>`, `+`, `~`). The test must fail on the old stylesheet. Keep each function below a cognitive complexity of 15, and use no regular expression that can backtrack.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/report.test.ts`, get both clean, then stop. Report the last lines and anything you could not follow.
