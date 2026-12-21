# Brief 007c — last SonarQube finding on pull request 8

`typescript:S8786` in `src/narrative.ts`: the `URL_LIKE` expression can backtrack. In `narrativeProblem`, replace it with a small helper without a regular expression that can backtrack: a text looks like a URL when it holds `://`, or, in any letter case, `www.` or `javascript:` at the start of a word. Nothing else changes; the refusal message stays. Add tests to `test/narrative.test.ts`: `https://x.example`, `ftp://x`, `WWW.x.example`,
`JavaScript:alert(1)` are refused; `the gate: OK` is not. Write files only with your file tools.

Run ONLY `npx tsc --noEmit` and `npx vitest run test/narrative.test.ts test/reporter.test.ts test/report.test.ts`, get both clean, then stop.
