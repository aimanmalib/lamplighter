# Brief 015 — clock out: start the night, keep it alive, seal it

The last module of **Lamplighter**. `scripts/clock-out.sh <tag>` is what cron starts in the evening. It checks out the tag, builds it, checks that everything the crew needs answers, then supervises the crew until the night is over. Nobody watches it.
Read `src/cli.ts`, `src/cli-shared.ts`, `src/crew.ts` (`takeSecrets`, `runCrew`), `src/drill.ts`, `src/tirion.ts` (`mcpAddArgs`, `checkMcp`, `args`), `src/github.ts`, `src/sonar.ts`, `src/config.ts`, `src/verify.ts` (`SUMS_FILE`, the checksum check), `scripts/push.sh` and `test/push.test.ts` (how a script is tested), `test/crew-fakes.ts`.

This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `locales/`. Write files only with your file tools; in the shell run only the check command at the end. Same hard rules as brief 008 (`build/briefs/008-drill-crew-cli.md`).

## 1. Config

New required section `supervisor` (type, schema with descriptions and sensible bounds, shipped file, `test/config.test.ts`): `restartDelaySeconds` 5 (0 to 10), `readyAttempts` 5, `readyDelaySeconds` 60 (0 or more), `quickFailureSeconds` 30, `quickFailures` 5, `quickFailureDelaySeconds` 60, `graceMinutes` 60 (0 or more). Fractions are allowed for the seconds and minutes.

## 2. `lamplighter ready` (`src/ready.ts`, a command in `src/cli.ts`, `npm run ready`)

Checks, one after another, each printed as one line `ok    <what>` or `FAIL  <what>: <reason>`; all are run even when one fails; exit 0 only when all pass, 1 otherwise, 2 for a configuration error. No secret and no absolute path is ever printed.
1. The config is ready for a night (`assertReadyForNight`) and both secrets exist (`readSecret`, same sources as the crew). Without them the later checks that need them say so.
2. SonarQube answers for the target project (open issues on the base branch; print the count).
3. GitHub: the `gh` command sees the target repository with push permission (`gh api repos/<repo> --jq .permissions.push` gives `true`).
4. Tirion's SonarQube server: `checkMcp`. When it fails, run `tirion` once with `mcpAddArgs`, then `checkMcp` again. `mkdir -p` its home (`<stateRoot>/tirion`) first.
5. Tirion's model answers: one headless run with the prompt `Reply with the single word ready. Use no tool.`, in an empty temporary folder that is removed afterwards, `--format result-json`, the same profile, model, permission mode and environment as the Fixer, exit code 0.
Everything outside goes through injected functions (`exec`, a SonarQube client), so tests use fakes. The command must not load Omega for the other light commands (`test/light-start.test.ts`): load `ready` with `await import(…)`.

## 3. `scripts/clock-out.sh <tag>`

Bash, `set -euo pipefail`, passes `shellcheck` in spirit (quote everything). It must work from cron: `env -i HOME=… PATH=/usr/bin:/bin`.

Setup, in this order:
- `<tag>` must match a night name (`^[a-z0-9][a-z0-9-]{0,63}$`); else usage, exit 2.
- State root: `LAMPLIGHTER_STATE`, else `$HOME/.local/state/lamplighter`; exported, `mkdir -p`. Night folder `<state>/<tag>`; worktree `<state>/run-<tag>`.
- Node 22: `LAMPLIGHTER_NODE_BIN` (a folder), else the highest `$HOME/.nvm/versions/node/v22.*/bin`. PATH becomes that folder, `$HOME/.local/bin`, `/usr/local/bin:/usr/bin:/bin`. `node` must report major version 22, else exit 2.
- One supervisor for each night: `flock -n` on `<state>/<tag>.lock`, held on a file descriptor for as long as this script OR a child of it lives. Taken → message, exit 2.
- The night folder already holds `FINISHED` → message, exit 0, nothing touched. It holds `FAILED` → message, exit 2: a failed night is kept as it is, never continued. A stop file already there before a new night → message, exit 2, nothing started (the crew would stop at once).
- The rest runs at low priority: `renice -n 10` and `ionice -c3` on the script itself, both allowed to fail.
- All raw output goes to `<state>/logs/<tag>/` (`setup.log`, `crew.out`, `drill.out`), appended. The night folder gets `supervisor.log` with one line for each thing the supervisor did, `<ISO UTC time> supervisor: <text>`, also echoed to stdout. This file is published: no absolute path, no secret, ever.
- Worktree: `git worktree add --detach <state>/run-<tag> <tag>` from the repository the script lies in. If it is there already, its HEAD must be the tag's commit, else exit 2. Then `npm ci --no-audit --no-fund` and `npm run -s build` inside it, unless a marker file in `<state>/logs/<tag>/` says that this commit is built. A failed `npm ci` is tried `readyAttempts` times, waiting `readyDelaySeconds`.
- Config: `LAMPLIGHTER_CONFIG` if set (made absolute), else the worktree's `lamplighter.config.json`. A new night copies it to `<night>/config.json`; the crew, the drill and a restarted supervisor use only that copy, so nobody can change a running night. Values the script needs are read with one small `node` call, as in `push.sh`.
- Secrets: the two variables the config names (`models.tirion.keyEnv`, `sonar.tokenEnv`) are read, never executed, from `<state>/secrets.env` and then `<state>/model.env` (either may be a link, so a key stays in one place); a value already in the environment wins. They are not exported in the script: only `ready` and the crew get them, never `npm ci`, `git` or the drill. Never on a command line.
- `ready` is run up to `readyAttempts` times, waiting `readyDelaySeconds`.
A setup that fails for good after the night folder exists ends as FAILED (below). All commands run inside the worktree.

Supervising:
- The drill process (`node dist/cli.js drill <tag>`) runs beside the crew, once. It is restarted after `restartDelaySeconds` when it ends with an exit code other than 0 or 2.
- The crew: `node dist/cli.js night <tag>`, in the foreground of a loop. Each start and each end is a line: `crew started (start 3)`, `crew ended: killed by SIGKILL after 512 s`, `crew ended: exit code 1 after 3 s`, `starting it again in 5 s`. Exit 0 = the night is complete. Exit 2 = never start again. Anything else = start again after `restartDelaySeconds`.
- `quickFailures` ends in a row by exit code (not by a signal), each less than `quickFailureSeconds` after its start → wait `quickFailureDelaySeconds` instead of `restartDelaySeconds`. A longer run or a signal resets the count.
- It gives up when `night.maxHours` plus `graceMinutes` have passed since the first crew start of this night (kept in a file in `<state>/logs/<tag>/`, so a restarted supervisor keeps counting), also when the crew still runs then: SIGTERM, 10 s later SIGKILL. A stop file alone changes nothing here: the crew sees it itself, finishes its open task and ends with exit 0.
- SIGTERM or SIGINT to the supervisor: it ends the crew and the drill and exits 143/130 without writing FINISHED or FAILED, so the same command can continue the night. It leaves no child behind in any case.

The end, once nothing writes to the night folder any more (the drill has ended; it stops by itself after the night, wait at most 30 s, then end it):
- complete: `FINISHED`; otherwise `FAILED`. Both are small `key: value` text files: `night`, `commit`, `ended` (ISO UTC), `crew starts`, and for FAILED `reason`. No absolute path.
- then `SHA256SUMS` over every regular file in the night folder, also in subfolders, except itself, sorted, paths relative, format of `sha256sum`, written through a temporary file outside the folder and a rename. Write the last line of `supervisor.log` before it. `verify` must accept it. `FINISHED` must appear only when it is complete: other jobs wait for that file, so write the sums first (computed with the final content of `FINISHED`) and put `FINISHED` in place last, by rename.
- if `<state>/on-end` is an executable file, it is called with `finished` or `failed` and the tag; its failure is ignored.
- exit 0 for FINISHED, 1 for FAILED.

## 4. `test/clock-out.test.ts`

The real script against a temporary git repository with a tag, a `HOME` of its own, `env -i`-like environment (only `HOME`, `PATH=/usr/bin:/bin`, `LAMPLIGHTER_NODE_BIN` = the folder of `process.execPath`), an empty `package-lock.json` without dependencies, a `build` script that does nothing and a fake `dist/cli.js` tracked in it that records its calls and which secrets it can see, and behaves as a small scenario file in the state folder says. No network. Delays of 0 or fractions of a second in the test config. Cover: a complete night (FINISHED, sums that `sha256sum -c` accepts, both log lines); a crew killed with `kill -9` from the test is started again and the night ends FINISHED; exit 1 is started again; exit 2 gives FAILED and no restart; the drill never sees the secrets, the crew does; no secret and no absolute path in any file of the night folder; second start of a finished night changes nothing; second supervisor at the same time refuses; `ready` failing first and passing later; `ready` never passing gives FAILED and no crew; a stop file before the night; the hard time limit ends a crew that hangs; SIGTERM leaves no process and no end file, and the same command then continues; a changed config file does not reach a running night; `on-end` is called. Cases that need no order may share one night. Give each test a time limit that fits a slow machine (30 s), and wait for conditions, never for fixed times. Run independent cases with `describe.concurrent`, at most 4 at once, so the file is quick.
`test/ready.test.ts`: each check passing and failing, registration of the server, no secret and no path in the output.

## Done when

Run ONLY `npx tsc --noEmit & npx vitest run test/clock-out.test.ts test/ready.test.ts test/config.test.ts test/cli.test.ts test/light-start.test.ts & wait` (it may take several minutes on this busy machine; wait for it), get it clean, then stop. Report the last lines and anything in this brief you could not follow.
