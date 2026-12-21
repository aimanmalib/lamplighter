# Brief 002b — fixes from SonarQube on the crew's own code

Follow-up to brief 002 (already in this checkout). This headless run has NO network: do not run `npm install`, `git push`, `gh`, the
scanner or `tirion`. Do not run `npm run build`. Do not commit. Touch only the files named below and their tests. Behaviour must not change.

## Open on the main branch (the six oldest issues of this project)

- `typescript:S7781` ×2 `src/config.ts` (`formatAjvError`, JSON pointer escaping): `replaceAll()` with string literals.
- `typescript:S6353` `src/i18n.ts` (placeholder regex): `\w` instead of `[A-Za-z0-9_]`.
- `typescript:S6606` `src/journal.ts` (`canonicalJson`): `??` instead of the ternary, only if `undefined` handling stays identical.
- `typescript:S3776` `src/journal.ts` (`findAbsolutePath`): cognitive complexity 19 → ≤ 15 by extracting helpers; same paths found, same order.
- `typescript:S7755` `src/journal.ts` (`verifyChain`/`Journal` last entry): `.at(-1)`.

## Found in review of brief 002

1. **A hung request must not hang the night.** `SonarClient.get` calls `fetch` without a time limit. Add required config
   `sonar.requestTimeoutSeconds: 30` (positive number, described in the schema), a `requestTimeoutMs` client option, and pass
   `signal: AbortSignal.timeout(requestTimeoutMs)` on every attempt. A timeout is handled like a network error (retried at most twice). A
   timeout while the body is being read must also end in a `SonarError`, retried in the same way, not reported as "malformed response".
2. **`openIssues` must never return a part.** Today an empty page ends the loop even when fewer than `total` issues were read. Throw a
   `SonarError` in that case.

Each needs a regression test that fails on the present code: a fake `fetch` that only settles when its `signal` aborts (use a small
`requestTimeoutMs`), one whose body read hangs, and a page 2 that comes back empty while `total` says 501.

## Found by SonarQube on pull request 3 (gate OK, seven open issues)

- `typescript:S6551` `src/cost.ts` line 33: 'entry.data.attempt ?? ''' may use Object's default stringification format ('[object Object]') when stringified.
- `typescript:S3776` `src/cost.ts` line 40: Refactor this function to reduce its Cognitive Complexity from 17 to the 15 allowed.
- `typescript:S7776` `src/github.ts` line 38: `STATES` should be a `Set`, and use `STATES.has()` to check existence or non-existence.
- `typescript:S4624` `src/scanner.ts` line 83: Refactor this code to not use nested template literals.
- `typescript:S7776` `src/sonar.ts` line 90: `GATE_STATUSES` should be a `Set`, and use `GATE_STATUSES.has()` to check existence or non-existence.
- `typescript:S7776` `src/sonar.ts` line 91: `DONE_STATUSES` should be a `Set`, and use `DONE_STATUSES.has()` to check existence or non-existence.
- `typescript:S4624` `src/sonar.ts` line 121: Refactor this code to not use nested template literals.

Also close the remaining uncovered line if a real case reaches it. Keep every file ≤ 400 lines and every function at complexity ≤ 15, so no new issue appears.
Do not rename exported names.

## Done when

`npx tsc --noEmit` clean and `npx vitest run` green. Report the final lines.
