# Brief 018 — the Reporter aims below its word limit

No network, no commit. Only `src/agents/reporter.ts` and `test/reporter.test.ts`; keep the public names. Write files only with your file tools.

In the second rehearsal both answers of the Reporter were a few words over the limit (125 of 120), so the morning report had no summary. A model cannot count words exactly.

1. `reporterInstructions(maxWords, locale)` names a target below the limit: `Write about <target> words in <language> and never more than <maxWords>, …`, with `target` = 60 % of `maxWords`, rounded down, at least 1. The rest of the line stays.
2. The note for the second attempt ends with one more sentence: `Write at most <target> words.`
3. The check of the answer stays at `maxWords`.
4. Tests: the instructions name both numbers for 120; the second request holds the sentence. Correct existing expectations.

## Done when

Run ONLY `npx vitest run test/reporter.test.ts`, get it clean, then stop. Report the last lines and anything you could not follow.
