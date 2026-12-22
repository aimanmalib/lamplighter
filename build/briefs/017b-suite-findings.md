# Brief 017b — two SonarQube findings in src/suite.ts

No network, no commit. Only `src/suite.ts`. Behaviour stays the same. Write files only with your file tools.

1. `typescript:S1135`, line 63: the doc comment of `tapName` holds a word SonarQube reads as an open task. Say it without that word, for example "a line whose directive excuses the failure". The code that compares the directive stays.
2. `typescript:S6557`, line 67: use `startsWith` instead of comparing `rest[0]`.

## Done when

Run ONLY `npx vitest run test/suite.test.ts`, get it clean, then stop. Report the last lines and anything you could not follow.
