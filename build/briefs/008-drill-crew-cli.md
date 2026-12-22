# Brief 008 — the drill, the crew's wiring and the first commands

Module six of **Lamplighter**, part one. Read `src/night.ts`, `src/night-state.ts` (`nightDeadline`, `replayNight`, `nextStep`), `src/journal.ts`, `src/facts.ts` (`drillFacts`), `src/report-files.ts`, `src/agents/reporter.ts`, the constructors in
`src/workspace.ts`, `src/github.ts`, `src/sonar.ts`, `src/tirion.ts`, `src/scanner.ts`, `src/llm.ts`, `src/agents/*.ts`, and `test/crew-fakes.ts`, `test/helpers.ts`. This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`.
Write files only with your file tools; in the shell run only the two check commands at the end.

Hard rules: Node 22 ESM, TypeScript strict, `.js` import suffix, files ≤ 400 lines, English, changing values live in `lamplighter.config.json`. SonarQube analyses this with a strict profile: cognitive complexity ≤ 15 per function, a `Set` for
membership lists, `for…of`, `.at(-1)`, `replaceAll`, `??=`, no nested ternaries, no nested template literals, `node:` imports, no more than 7 parameters.

One rule decides the design: **the crew process is the only writer of `run.jsonl` and `run.log`.** Every other command only reads them, and never through `Journal.open` (which repairs a torn line).

## 1. Config

`drills.waitForStepSeconds` (integer 0 to 1800, value 600): how long a due drill waits for a step to be in progress. `drills.minStepSeconds` (integer 0 to 60, value 5): how long that step must have been running. Type, schema with descriptions, shipped file, `test/config.test.ts`.
In `src/config.ts`: `inState(cfg, path)`: a config path equal to or below `cfg.paths.state` is resolved against `stateRoot(cfg)`, any other against the cwd. It is used for `stopFile` and `paths.secretsFile`, so both follow `LAMPLIGHTER_STATE`.

## 2. `src/journal-file.ts`

`readJournal(dir): { entries: JournalEntry[]; check: VerifyResult; torn: boolean }`, read-only. Text after the last newline is a line being written: it is left out and sets `torn`, and is not a broken chain. A missing file gives no entries and `check.ok` false. Entries stop at the first bad line. `report-files.ts` keeps its strict check but shares the parsing.

## 3. `src/crew-lock.ts`

`crew.json` in the night's folder: `{ pid, startTicks, startedAt }` (startTicks = field 22 of `/proc/<pid>/stat`, parsed after the last `)`), written through a temporary file and a rename.
- `claimCrew(dir)`: throws `CrewLockError` when the recorded process is alive with the same start ticks (two writers would break the chain), else writes this process.
- `readCrew(dir)`; `crewAlive(record)`: same pid, same start ticks, state not zombie or dead. `procRoot` can be injected.

## 4. `src/drill.ts`

- `drillSchedule(drills, start: Date, end: Date): Date[]`: `[]` when disabled. The window [start, end] is cut into `count` equal parts; each moment lies in the middle 60 % of its part, chosen by a small seeded generator written here (not `Math.random`). Same input, same output; whole seconds, strictly ascending.
- The drill process, `runDrills(deps)`: deps are the night folder, config, `now`, `sleep`, `kill`, `alive`, and a `log` function (stdout). It polls about once a second and reads the planned moments from the header of `night.started` (`drills`, ISO strings). For each planned moment without a record in `drills.jsonl`:
  1. wait until it is due;
  2. then wait until a step is in progress (the last `step.started` has no `step.finished` or `step.failed` after it) and began at least `minStepSeconds` ago, for at most `waitForStepSeconds`; after that pull anyway;
  3. never pull when the journal holds `night.finished`, or when no crew is alive (keep waiting for the crew; the waiting limit of 2 starts again);
  4. append `{ n, phase: 'pulling', pid, plannedAt, at }` to `drills.jsonl` (append + fsync), send SIGKILL to the pid in `crew.json` only, wait until that process is gone (at most 10 s, else append phase `failed`), append `{ n, phase: 'pulled', pid, signal: 'SIGKILL', plannedAt, at }`.
  The next drill waits until the journal holds the `drill.pulled` line of the one before. It returns when every planned drill has a `pulled` or `failed` record or when the night is finished. After its own restart it goes on from the files; a `pulling` record without an end whose pid is dead becomes `pulled`.
- `importDrills(dir, journal, { sleep, now })`, called by the crew before `runNight`: while the last record is `pulling`, wait for its end, at most 15 s. Then for every `pulled` record whose `n` is not in the journal yet, append `drill.pulled`, actor `drill`: `{ n, signal, planned: true, plannedAt, pulledAt }`, and the log line `drill: plug pulled (SIGKILL pid <pid>), planned for <plannedAt>`. A `pulling` record that never ended is not imported.
- `facts.ts`: the time of a drill is `data.pulledAt` when it is an ISO date, else the entry's time.

## 5. `src/crew.ts`

`runCrew(config, name, deps?)` is one whole night, or the rest of it after a crash; `buildCrew` makes the real objects, so tests can pass fakes for them.
1. `assertReadyForNight`; the night's folder is `<stateRoot>/<name>`. `nightDir(config, name)` accepts `^[a-z0-9][a-z0-9-]{0,63}$` except the workspace's folder name and `tirion`.
2. `claimCrew`; open the journal with `config.timeZone`. When the night is finished and `report.narrative` is in the journal: write the report if its files are missing and return.
3. Secrets by `readSecret`: `models.tirion.keyEnv`, `sonar.tokenEnv`; file `inState(config, paths.secretsFile)`. Then delete both variables from `process.env`.
4. Objects: `Workspace` in `<stateRoot>/<paths.workspace>`, cloned from `https://github.com/<target.repo>.git`, git limit = `github.timeoutSeconds`; `GitHub` with the workspace as cwd; `SonarClient`; `runAnalysis` bound to the workspace; `TirionFixer` with home `<stateRoot>/tirion`; Scout, Planner, Fixer, Verifier, Gatekeeper; `CheckpointStore` in the night's folder. `await workspace.ensure()`.
5. `importDrills`. Only for a new night: count `openIssues({ branch: baseBranch })` and make the schedule from now to the earlier of `nightDeadline` and now + `minHours`, because a night may end early after `minHours`. `header` = `{ night: name, openIssues, drills: [ISO…], drillSeed, target: { repo, branch, baseSha } }`; also log one line per planned drill
   (`drill 1 of 3 planned for <ISO>`) before the first task.
6. `runNight`, with `stopRequested` = the stop file exists. Then the Reporter, then `writeReport` (links from the config). Nothing is appended to the journal after the report is written.

## 6. `src/status.ts`

`nightStatus(dir, config, now)` returns data and `statusLines(status)` text: night name, state (`running`, `crew down`, `finished: <reason>`), started, deadline, hours so far (rounded down to 0.1), tasks merged / skipped / needs you / dropped, the open task with rule, file and `step k of 6 (name)`, drills with planned time and `pulled … resumed from step k` or `waiting`,
restarts that were no drill, side effects repeated, cost, chain state, last line of `run.log`. Use `nightFacts`; do not count again what it counts.

## 7. `src/cli.ts`

A table of commands; `main(argv, io): Promise<number>` returns the exit code, prints through `io`, and never prints a stack trace, a secret or an absolute path. The bottom of the file runs `main` only when the file is the program.
- `night <name>` → `runCrew`; exit 0 = night complete (also when it already was), 2 = usage or configuration error or another crew is alive (a supervisor must not restart), 1 = anything else (it may restart).
- `drill <name>` → `runDrills`. `status [night]`. `report [night] [--locale en|ms]` renders again from the journal.
- `[night]` is a name below the state folder or a path to a folder with `run.jsonl`; left out = the folder in the state root whose `run.jsonl` changed last. `resolveNight(config, arg)` is exported; the next brief uses it.
- `help`, no command and an unknown command print the usage; the last one exits 2.
`package.json` scripts: `night`, `drill`, `status`, `report`, each `npm run -s build && node dist/cli.js <command>`. `night` must not lose its exit code.

## 8. Tests (vitest, no network, no real waiting)

Fake clocks and injected `sleep`, `kill`, `alive`. Cover: the schedule (deterministic, other seed differs, inside the window, ascending, disabled, count 1); the drill process (waits until due, waits for a step, gives up waiting, never after `night.finished`, never kills when the start ticks differ, the order pulling → kill → pulled, restart in each phase, one `pulled` per n); `importDrills` (once only, waits for a
`pulling`, does not import an unfinished one, the journal order `drill.pulled` before `night.resumed`); the lock (alive, dead, pid reused); `readJournal` with a torn last line and a bad line, and that reading changes no byte; `runCrew` with fakes from start to report, killed (throw from a fake) and run again, and complete already; the header fields; the root hash in the report equals the journal's last
hash; `status` for a running, a down and a finished night; `inState` with and without `LAMPLIGHTER_STATE`; the exit codes; no absolute path in any output. One test with a real child process: a small script that claims the lock and sleeps, `runDrills` kills it with the real SIGKILL. Expected values are set in the tests, never read from the shipped config.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/drill.test.ts test/crew-lock.test.ts test/journal-file.test.ts test/crew.test.ts test/status.test.ts test/cli.test.ts test/config.test.ts test/facts.test.ts test/report.test.ts`, get both clean, then stop. No mutation checks, no `npm run build`. Report the last lines and anything in this brief you could not follow.
