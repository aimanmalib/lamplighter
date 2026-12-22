# Brief 021b — find the summary by its id

No network, no commit. Only `test/reporter.test.ts`. Write files only with your file tools.

Since brief 021 the first section of the report is `went-wrong`, so the helper `summaryOf` in `test/reporter.test.ts`, which takes the first section, reads the wrong text and three tests fail. Make it find the section whose id is `summary`. Change no expectation.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/reporter.test.ts`, get both clean, then stop.
