# 0012. Who pulls the plug, and who checks the night

- Status: accepted
- Date: 2026-12-22

## Context

The night has to survive being killed, and a reader has to be able to tell a planned drill from a real crash. The journal is a hash chain, so two processes writing to it at the same time would break it. And a check that only reads what the crew wrote about itself proves little.

## Decision

1. **The drill is its own process and sends a real `SIGKILL`.** The crew cannot prepare for it. The moments come from `drills.seed` and are written into the first line of the journal and into `run.log` before the first task starts. A due drill waits a limited time for a step to be in progress, so that it hits work and not a pause.
2. **The crew is the only writer of the journal.** The drill process writes to its own file, `drills.jsonl`: `pulling` before the signal, `pulled` when the process is gone. The restarted crew copies `pulled` into the journal before it resumes. A restart without such a record is reported as a restart that was no drill.
3. **One crew per night.** `crew.json` holds the process id and its start time in clock ticks. A second crew refuses to start, and the drill never signals a process that only inherited the number.
4. **`verify` asks the outside.** For every merge it asks SonarQube for the gate and the analysed commit, GitHub for the merge commit, and SonarQube again whether the issue is closed. It also asks GitHub for merges the journal does not know. A question without an answer fails. `--offline` says what was not asked.
5. **The length of the night is measured against the shipped configuration,** not against the setting the night ran with, so a shortened rehearsal cannot pass as a night.
6. **`plug` lets anyone do it.** It runs the real controller, journal and checkpoints with a rehearsal crew whose side effects are lines in a local file, kills it from outside and counts what was done twice. It needs no token and no network, and its first line says that it is a rehearsal.
7. **`ledger` counts lines with `git blame`,** not from the hand-kept list. A squashed commit counts as a whole; hand edits are listed in `docs/BUILD-LEDGER.md`.

## Consequences

- If the drill process dies between the signal and its `pulled` record, it completes the record after its own restart. If it does not come back within 15 seconds, that restart counts as unplanned.
- SonarQube deletes old pull request analyses after some time. After that, `verify` can no longer confirm the gate and says so.
- Rollback: `drills.enabled: false` switches the drills off; the commands only read.
