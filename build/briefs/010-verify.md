# Brief 010 — check the night

Module six of **Lamplighter**, part three. Read what brief 008 added (`src/cli.ts`, `src/crew.ts`, `src/drill.ts`, `src/journal-file.ts`, `src/crew-lock.ts`), then `src/facts.ts`, `src/night-state.ts`, `src/agents/gatekeeper.ts` (`gate.receipt`), `src/sonar.ts`, `src/github.ts`, `docs/decisions/0009` and `0011`, `src/report.ts` for the root hash. This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`. Write files only with your file tools; in the shell run only the two check commands at the end.

Hard rules: Node 22 ESM, TypeScript strict, `.js` import suffix, files ≤ 400 lines, English, changing values live in `lamplighter.config.json`. SonarQube analyses this with a strict profile: cognitive complexity ≤ 15 per function, a `Set` for
membership lists, `for…of`, `.at(-1)`, `replaceAll`, `??=`, no nested ternaries, no nested template literals, `node:` imports, no more than 7 parameters.

## 1. `npm run verify -- <night> [--offline]`

`src/verify.ts` holds the checks as data `{ id, status: 'pass' | 'fail' | 'note' | 'skipped', text }[]`; `src/verify-remote.ts` the ones that ask SonarQube and GitHub. It takes the night from `resolveNight` and writes nothing. It trusts the journal for nothing that can be asked elsewhere.
From the files:
- `chain`: verified, not torn; text with lines and root hash. A broken chain fails, and the other checks still run on the good part.
- `hours`: `night.finished` exists and the hours are at least `night.minHours` of the CURRENT config, so a night that ran with a smaller setting does not pass.
- `silence` (note): the longest time between two journal lines, with both times, so a sleeping night is visible.
- `hands`: no event or actor that starts with `human`.
- `repeats`: side effects and steps repeated = 0.
- `drills`: at least one drill, every pulled drill resumed, planned = pulled; fewer pulled than planned is a `note` that names both numbers. Restarts that were no drill are a `note`.
- `receipts`: every merge has a `gate.receipt` before it, for the same issue and pull request, status `OK`, `revision` = the merge result's `revision`, and `fetchedAt` at most 60 seconds before `mergedAt` (GitHub's times have whole seconds: allow 1 second either way).
- `report`: `MORNING-REPORT.md` exists and contains the journal's root hash.
- `checksums`: when `SHA256SUMS` exists, every file it lists matches (`<hex>  <relative path>`; a path that leaves the folder fails). Without the file: `skipped`.
From SonarQube and GitHub, once per merge, at most four at a time, in stable output order:
- `gate #<pr>`: `sonar.pullRequest(pr)` says `OK` and its `commitSha` equals the journalled `revision`.
- `merge #<pr>`: `viewPullRequest` says `MERGED`, head sha = `revision`, merge sha = the journal's.
- `issue #<pr>`: `sonar.issue(key, { branch })` is closed. When the report itself lists the merge as not confirmed: `note`.
- `unlisted`: the merged pull requests of the target's base branch (a new method in `GitHub`: number, head branch, merge time) whose merge time lies within the night are exactly the ones in the journal. One the journal does not know fails.
A question that got no answer is a `fail` with the reason, never a pass. `--offline` marks all of these `skipped`, and the last line says that SonarQube and GitHub were not asked. `SonarClient` accepts an empty token: no `Authorization` header then, so a public project can be checked by anyone; `verify` uses the token when there is one (`readSecret`, no error when missing).
Output: one line per check (`pass`, `FAIL`, `note`, `skip`), then a summary line with the counts and the number of merges checked. Exit 0 without a `fail`, 1 with one, 2 for a usage error. A night without merges passes the merge checks with the text `no merges`.

## 2. Command

Add `verify` to the table in `src/cli.ts` and as an npm script in the same form as the others. Another brief adds `plug` and `ledger` at the same time: change nothing else there, and keep the command itself in `src/verify-command.ts`.

## 3. Tests (vitest)

- `test/verify.test.ts`: a good night (journal built with the real `Journal` and a fake clock) passes; then one change at a time and the right check fails: a changed byte, 5.99 hours, a small `minHours` in the journal's own header, `human.input`, a merge without a receipt, a receipt for another commit, an old receipt, a report with another hash, a wrong checksum; SonarQube says `ERROR`, another commit, no such pull
  request, throws; GitHub not merged, another merge sha, an unlisted merge; the issue still open; `--offline` skips and says so. Reading changes no file.
- `test/sonar.test.ts`: no `Authorization` header with an empty token. `test/github.test.ts`: the new method.
Expected values are set in the tests, never read from the shipped config.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/verify.test.ts test/cli.test.ts test/sonar.test.ts test/github.test.ts`, get both clean, then stop. No mutation checks, no `npm run build`. Report the last lines and anything in this brief you could not follow.
