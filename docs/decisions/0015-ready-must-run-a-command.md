# 0015. The evening check must run a command, not only get an answer

- Status: accepted
- Date: 2026-12-22

## Context

The first rehearsal night passed `ready`, and then no pin test ever ran. The `tirion` folder in the state folder was a symbolic link. Tirion's model answered, but its shell sandbox could not start through the link, so every command failed. The crew did what it should: it pushed nothing and reported each issue as "needs you". But a whole night would have been lost to a fault that was there in the evening.

## Decision

1. **The crew gives Tirion the real path of its home.** A linked folder is allowed; it is resolved before Tirion sees it.
2. **`ready` makes Tirion run one empty test** (`node --test`, the kind of command the Fixer runs all night) in its sandbox. The check passes only when Tirion reports a successful tool call and no failed one. An answer alone is no proof.

## Consequences

- `ready` depends on the model following a one-line instruction. If it does not, the check fails and `clock-out.sh` asks again, up to `supervisor.readyAttempts` times.
- The first rehearsal stays on record as a night that merged nothing.
- Rollback: revert the commit; the `tirion` folder must then be a real folder.
