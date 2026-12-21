# 0011. One way to merge, and a report that is a function of the journal

- Status: accepted
- Date: 2026-12-22

## Context

Two things decide whether the crew's night can be believed: that nothing was merged without a passing SonarQube gate, and that the morning report says what happened. The gate can change
between the check and the merge, a crash can hit between the merge and the note about it, and a language model that writes a summary can invent a number.

## Decision

1. **`Gatekeeper.merge(pr, receipt)` is the only code that merges.** A test reads every source file and fails when the merge command appears anywhere else. The receipt must be green, for this pull request, for exactly its head commit, and at most
   `limits.maxReceiptAgeSeconds` old. The configuration schema does not allow more than 60 seconds. GitHub gets the same commit through `--match-head-commit`, so a push in the last moment makes the merge fail.
2. **The receipt is read again for the merge.** The one the Verifier saw is never reused. The new one is journalled as `gate.receipt` before the merge command runs.
3. **After a crash the crew asks GitHub.** If the pull request is merged and the journal holds a green receipt for its head, the merge was ours and is not repeated. If there is no such receipt, somebody else merged it, and the issue goes to "Needs you".
4. **The report is computed from the journal alone.** No clock, no network. The Reporter puts what it learns (issue count, summary, cost) into the journal first; rendering only reads. The report prints the hash of the last journal line, so a report and a journal that do not belong together can be told apart.
5. **The summary is checked, not trusted.** The Reporter is an Omega agent that sees counts and reasons only. Every number in its text must be in that input; number words, percentages and links are refused. After two refused answers the report appears without a summary and says why. The check runs again when the report is made.
6. **Failures have their own places.** Attempts thrown away, merges SonarQube has not confirmed, restarts that were not a drill and runs with an unknown cost are all listed.

## Consequences

- The check proves that a number exists in the facts, not that the sentence around it is right. That is why the tables, made by code, stand below the summary.
- A merged issue that SonarQube still lists appears twice: under "Merged" as not confirmed, and under "Needs you".
- Rollback: `git revert <commit>` for a merge; every merge commit is in the report.
