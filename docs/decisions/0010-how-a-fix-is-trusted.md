# 0010. How the crew decides that a fix can be trusted

- Status: accepted
- Date: 2026-12-22

## Context

The Fixer is an AI coding agent working alone at night. Its own report ("tests pass, issue fixed") is not evidence. The target's existing suite
already covers 99 % of its lines, so "the changed line is covered" is true before any pin test is written and says nothing about the pin. A plug
pull can also hit while Tirion is editing: the crew dies, Tirion may live on, and the next crew would share the folder with it.

## Decision

1. **The pin is measured alone.** The pin test is one new file at a path the crew chooses. Coverage is taken from a run of only that file, on the old code. It must pass and execute every measured line of the issue's range. Otherwise the pin is refused; after
   `limits.pinAttempts` the issue goes to "Needs you" as `unpinnable`.
2. **One commit per attempt, made by the crew.** Whatever Tirion does to the index or to HEAD, the crew records the working tree as one commit on the known parent and points a ref below `refs/lamplighter/` at it. That ref is how a restarted crew knows that a Tirion run
   landed. The pin and the fix are separate commits in the pull request.
3. **The Verifier starts again from the two commit ids.** It repeats the diff guards and the pin on the old code, then runs the pin on the new code, the full suite `limits.testRuns` times and the coverage run. Nothing is pushed before all of that passes.
4. **Strays are stopped first.** Before a checkout, every process whose working directory is inside the workspace is killed. Tirion hides its working directory, so a hidden process of the same user is matched by the folder on its command line. The workspace is then reset to the step's starting commit. This reads `/proc`, so a night run needs Linux.
5. **An interrupted Tirion run is charged to the night, not to the task.** Its cost is unknown, so the night's budget is charged `night.maxUsdPerTask` for it. Charging the task as well would turn every plug pull during a Tirion run into "Needs you". The
   task limit counts known cost only.

6. **A command that needs approval is refused, and the run goes on.** Tirion runs in `fail-on-ask` mode, where one such request ends the whole run. A `PermissionRequest` hook, passed on the command line, answers `deny` with a short explanation. It never answers `allow`. Measured on the same prompt: the run failed without
   the hook, and completed with it, the command still refused.

## Consequences

- An issue on a line that no test can reach is never fixed by the crew. That is intended.
- The pin proves behaviour on the inputs it uses, not on all inputs. The planner's brief names those inputs, and the full suite still has to pass.
- Rollback: raise or lower the limits in `lamplighter.config.json`; the order of the checks is in `src/agents/fixer.ts` and `src/agents/verifier.ts`.
