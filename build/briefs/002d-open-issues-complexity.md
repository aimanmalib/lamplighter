# Brief 002d — last SonarQube finding on pull request 3

NO network; do not commit; do not run `npm run build`. Touch only `src/sonar.ts`. Behaviour and messages must not change.

- `typescript:S3776` `src/sonar.ts` (`openIssues`): cognitive complexity 16, allowed 15. Extract reading and checking one page into a private method
  that returns `{ total, issues }`; the loop keeps the "empty page" and "more than 10 000" refusals. The file stays ≤ 400 lines.

Then run only `npx tsc --noEmit` and `npx vitest run test/sonar.test.ts`, report the final lines and stop. Do not run anything else.
