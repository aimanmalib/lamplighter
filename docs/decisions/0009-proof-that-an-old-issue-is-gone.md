# 0009. Prove that an old issue is gone on the main branch, not in the pull request

- Status: accepted
- Date: 2026-12-22
- Supersedes: decision 4 of [0004](0004-sonarqube-analysis-from-host.md) (the rest of 0004 stands)

## Context

ADR 0004 let the Verifier pass a fix when the pull request gate is `OK` and the target issue key is absent from the pull request's open
issues. That was measured on an issue the pull request itself had introduced. The crew's night work is different: its targets are old
issues that already exist on the main branch.

Measured on 2026-12-22 on the crew's own project, with the client from brief 002:

- Six old issues were open on `main`. Pull request 3 was analysed at `218f12a`, a commit that had **not** fixed any of them, although it
  changed one of the files (`src/config.ts`). All six keys were absent from the pull request scope: a pull request analysis lists only issues
  on new code. The check "the key is absent" is therefore always true for an old issue and proves nothing.
- `api/webservices/list` offers no parameter on `api/issues/search` that lists issues a pull request fixes.
- The same pull request then fixed all six (head `0c59ed5`, gate `OK`) and was merged as `c206b7f`. After the main branch analysis,
  `api/issues/search?issues=<key>&branch=main` returned all six as `CLOSED` with resolution `FIXED`. In the pull request scope they were
  still absent, exactly as before the fix.

## Decision

1. Before the merge the Verifier needs all of: the gate is `OK` on the pull request's head commit; the pull request has no open issue of the
   target's rule in the target's file; the diff changes at least one line of the issue's own line range; the pin test covers those lines and passes
   on the old and the new code. The absent key is not presented as evidence.
2. After the merge the main branch is analysed and the crew reads the issue by key on the main branch. Only a closed issue (`open` is false)
   is counted as fixed. If it is still open, the journal says so, the task goes to "Needs you", and the morning report does not count it.
3. `npm run verify` re-checks the same two facts per merge: the pull request receipt, and the state of the key on the main branch.

## Consequences

- A fix that satisfies the gate but misses the issue can be merged once; it is then reported as not fixed, never as a success. The merged change is
  still pinned by its test and inside the diff limits.
- Each merge needs a main branch analysis before its result is final. The night plan already had that analysis in step 6.
- Rollback: none needed; this only narrows what counts as proof.
