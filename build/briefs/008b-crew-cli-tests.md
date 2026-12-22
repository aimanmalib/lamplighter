# Brief 008b — the three test files that are still missing

Brief `build/briefs/008-drill-crew-cli.md` is done except for `test/crew.test.ts`, `test/status.test.ts` and `test/cli.test.ts`. `src/crew.ts`, `src/status.ts` and `src/cli.ts` compile, but have never run. Read those three, section 8 of that brief, `src/drill.ts`, `src/crew-lock.ts`, `test/crew-fakes.ts`, `test/helpers.ts` and `test/drill.test.ts` for the style.
This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`, `package.json`, the config files or the other tests. Write files only with your file tools; in the shell run only the check command at the end. Same hard rules as brief 008.

Write the tests first, then fix what they find in `src/crew.ts`, `src/status.ts`, `src/cli.ts`, `src/drill.ts`. The machine is busy: every test must finish in well under a second of CPU, with fake clocks and injected `sleep`; loading Omega once per file is enough.

- `test/crew.test.ts`: `runCrew` with a fake `build` (use `fakeCrew`) from start to report; the header fields and the planned drill lines in `run.log` before the first `task.started`; drills lie before now + `minHours`; a crash (a step handler that throws an error which `runNight` does not catch, or a fake `ensure` that throws) and a second `runCrew` that goes on; a `pulled` record in `drills.jsonl` between
  two runs gives `drill.pulled` before `night.resumed`, and the report calls it a drill; a complete night is not run again, `build` is not called, no journal byte changes, a missing report is written; the root hash in the report equals the last hash of `run.jsonl`; both secrets are gone from the given `env`; another crew alive → `CrewLockError`, journal untouched; reserved and bad night names; the stop file below
  `LAMPLIGHTER_STATE` ends the night with `stopped`; `buildCrew` returns all parts without a network call.
- `test/status.test.ts`: a running night with an open task and a waiting drill, a night whose crew is down, a finished one, a drill resumed from a step, a drill that failed, no journal yet, a torn last line; nothing in the folder changes; no absolute path in `statusLines`.
- `test/cli.test.ts`: usage, unknown command, each command's arguments, `resolveNight` (name, path, latest, none), the exit codes 0, 1 and 2 for each error class, an error message with an absolute path or with a secret's variable name only, `report --locale ms`, `--locale=ms`, a wrong locale, no stack trace.
Expected values are set in the tests, never read from the shipped config.

## Done when

Run ONLY `npx tsc --noEmit && npx vitest run test/crew.test.ts test/status.test.ts test/cli.test.ts`, get it clean, then stop. Do not run other test files. Report the last lines and every fault you found in `src/`.
