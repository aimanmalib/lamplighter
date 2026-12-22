# 0014. How a night starts, stays alive and is sealed

- Status: accepted
- Date: 2026-12-22

## Context

The crew must work for at least six hours with nobody touching it. It is killed on purpose by drills and may crash by itself, so something outside the crew has to start it again. That something must not need care itself: people go on working in the repository while the night runs.

## Decision

1. **One command, `scripts/clock-out.sh <tag>`.** It checks the tag out into its own worktree, installs and builds it there, and runs only that copy. The night belongs to one commit.
2. **The configuration is copied into the night's folder** before the first start. Crew, drill and a restarted supervisor read only the copy, so a later edit cannot change a running night, and a reader can see what it ran with.
3. **`ready` asks before the night starts.** It checks SonarQube, push access on GitHub, Tirion's SonarQube server (registered if it is missing, see ADR 0008) and one answer of the model. A missing key is found in the evening, not in the morning.
4. **The supervisor knows exit codes, not the work.** Exit 0 ends the night, exit 2 is never repeated, anything else is started again within ten seconds. After several quick failures in a row it waits longer. A hard limit after `night.maxHours` ends a crew that hangs. What was done and what comes next is known only to the journal and the checkpoints.
5. **Secrets reach only `ready` and the crew,** through their environment. The drill, `npm ci` and `git` never have them.
6. **The end is one file.** `SHA256SUMS` covers the whole folder; then `FINISHED` or `FAILED` is put in place by a rename. A failed night is kept and never continued under the same name.
7. **`supervisor.log` is part of the evidence.** Every start and end of the crew is one line with its time, so the restarts can be compared with the journal.

## Consequences

- The supervisor itself is not supervised. After a reboot the same command continues the night, but someone or something has to give it.
- It needs Linux tools (`flock`, `/proc`, `sha256sum`).
- Rollback: remove the cron line. The crew can still be started by hand with `npm run night`.
