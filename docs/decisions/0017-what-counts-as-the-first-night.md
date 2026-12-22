# 0017. What counts as the first night, written before it starts

- Status: accepted
- Date: 2026-12-22

## Context

Four rehearsals have run, all shorter than an hour. The next run is the one the project will be judged by. Rules for reading a result are only worth something if they were written down before the result was known.

## Decision

1. **The night is tag `night-1`.** It runs the code and `lamplighter.config.json` of that tag. The code is the code of rehearsal 4; only this record was added. One cron line starts it on 22 December 2026 at 19:00 (UTC+8).
2. **It ends by its own rules:** at 08:00 (UTC+8) or after `night.maxHours` (12), whichever comes first. With a start at 19:00 that is about 07:00. It ends earlier when the budget or the task limit is reached, or when no allowed issue is left after `night.minHours` (6).
3. **Nobody touches it.** Between the start and `FINISHED` nobody stops it, restarts it, answers an agent, or changes its configuration or its files. Reading is allowed: `npm run status`, `tail`. The supervisor restarts a dead crew; that is part of the program.
4. **Three drills are planned** from `drills.seed`. Their times stand in the first line of the journal, before the first issue is picked up.
5. **It counts as a night only if `npm run verify` passes,** including `hours`: at least six hours from the first journal line to the last. If it ends early, stands still for more than 30 minutes before the sixth hour, or is touched, it failed. It then stays in `runs/` as a failed night and a new night gets a new tag.
6. **Waiting is not hidden.** The allowed rules leave about 40 open issues. If the crew works through them before the morning, it waits and scans again, and the journal says so (`night.waiting`). Such a pause is not a standstill in the sense of point 5.

## Consequences

- The morning report may show few merges, or many issues that need a person. It is published as it is.
- A mistake found in the crew during the night is fixed on `main` and does not reach the running night.
- Rollback: none for a night that has started. A stop file or SIGTERM would end it, and it would count as touched.
