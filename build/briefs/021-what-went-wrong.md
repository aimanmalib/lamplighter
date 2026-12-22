# Brief 021 — the morning report opens with what went wrong

No network, no commit. Only `src/went-wrong.ts` (new), `src/report.ts`, `locales/en.json`, `locales/ms.json`, `test/went-wrong.test.ts` (new) and `test/report.test.ts`. Write files only with your file tools. `src/facts.ts` already counts everything needed; do not change it.

A person who opens the report in the morning must read the failures before the wins. The first section of the report, before the reporter's summary, is `went-wrong` ("What went wrong"): exactly one paragraph, made by code from `NightFacts`, never by a model.

1. `src/went-wrong.ts` exports `wentWrongText(facts: NightFacts, words: { t; where(ref: IssueRef): string }): string`. It joins these sentences with one space, in this order, and leaves out each one whose count is 0:
   - Issues that need a person: a count sentence, then one sentence per distinct reason, in order of first appearance: the places that share the reason, joined with `, `, then `: `, then the reason. A place is `where(ref)`, or the issue key when the file is empty, followed by ` (#24)` when it has a pull request. Trim the reason; end it with a full stop unless it already ends with `.`, `!` or `?`. An empty reason reads as a "no reason recorded" text.
   - Attempts thrown away before anything was pushed: a count sentence, then the distinct reasons, each once, in one sentence.
   - Runs of the target's test suite that were red and then green on the same commit (`flakySuites`).
   - Queued issues dropped because SonarQube no longer listed them as open (`dropped`).
   - Drills the crew did not resume from; restarts that were not a drill; finished work done again (`repeated`).
   - The night had not finished when the report was made (`!facts.finished`).
   With none of these, the text is one sentence saying that the journal records nothing that went wrong.
2. All words are in `locales/*.json` under `report.wentWrong`, the same keys in both files, with a `one` and a `many` text for each count, so English reads "1 issue needs you." and "3 issues need you.". The heading is `report.sections.wentWrong`: "What went wrong" and "Apa yang tidak kena". Malay is plain standard Malay, not Indonesian; "Planner" stays as it is.
3. `buildReport` puts the section first. Reuse the existing text for "file line n" from `where` in `src/report.ts`; do not write it twice. `src/report.ts` must stay below 330 lines. The renderers do not change: they already escape every paragraph.
4. Tests. `test/went-wrong.test.ts`: every sentence with one and with many; grouping of two issues that share a reason; a reason with and without its full stop; an empty reason; an issue without a file; the sentence for a clean finished night; an unfinished and an empty journal never get that clean sentence. `test/report.test.ts`: `SECTION_IDS` starts with `went-wrong`; in both Markdown and HTML its heading comes before the summary heading and holds the failures of `fullNight()`; adapt the test that every text key is used. Hostile journal text in a reason stays escaped in this paragraph as well.
5. Each function stays below a cognitive complexity of 15. No regular expression that can backtrack, no nested template literal, no nested conditional expression.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/went-wrong.test.ts test/report.test.ts`, get both clean, then stop. Report the last lines and anything you could not follow.
