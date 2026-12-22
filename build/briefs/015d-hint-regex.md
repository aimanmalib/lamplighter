# Brief 015d — one SonarQube finding

This headless run has NO network. Do not commit; touch only `src/ready.ts`. Write files only with your file tools; in the shell run only the check command.

`typescript:S8786` in `src/ready.ts` line 57: a regular expression in `stderrHint` can take super-linear time. Give the same result without backtracking: plain string methods, or a pattern in which no two neighbouring parts can match the same character. Behaviour and tests stay as they are.

## Done when

Run ONLY `npx tsc --noEmit & npx vitest run test/ready.test.ts & wait`, get it clean, then stop.
