# Brief 011 — commands that start fast

Briefs 008 to 010 are merged in this folder. `src/cli.ts` now loads everything, also Omega, for every command: about 3.6 s of CPU before the first line, for `help` as well, and `drill` keeps all of it in memory the whole night. Only `night` and `plug-crew` need Omega.
This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`, `package.json`, the config files. Write files only with your file tools; in the shell run only the check command at the end. Same hard rules as brief 008 (`build/briefs/008-drill-crew-cli.md`).

1. `src/cli.ts` must not load `@future-agi/omega-core`, `ajv` excepted, nor any module that imports it (`crew`, `night`, `workflow`, `llm`, `tirion`, `plug-crew`, the agents) through static imports, direct or indirect. `night` and `plug-crew` load their module with `await import(…)` when they run. Type-only imports are fine. Move what light commands need out of heavy modules into a small module without Omega:
   `nightDir`, `NightNameError`, `reportLinks` (from `src/crew.ts`) and `PLUG_SETTINGS_FILE`, `readWorld`, `worldKey`, `readStepMs`, the fixed issue and sha (from `src/plug-crew.ts`). Change the importers, leave no re-exports behind.
2. `src/verify-command.ts` imports from `src/cli.ts`, which imports it: a circle. Put `resolveNight`, `UsageError`, `CliIo`, the exit codes and what else they share into `src/cli-shared.ts`; `cli.ts` keeps `main`, the table and the usage.
3. `inBatches` in `src/verify-remote.ts` and `inPool` in `src/ledger.ts` do the same: one function in `src/pool.ts`, with its own small test.
4. `test/cli.test.ts` holds the tests of brief 008b, `test/plug-command.test.ts` and `test/verify-command.test.ts` those of 009 and 010: adjust imports, drop nothing.
5. New test `test/light-start.test.ts`: bundle `src/cli.ts` with esbuild (`metafile`, `splitting`, `write: false`, `packages: 'external'`) and check that no statically reachable input imports `@future-agi/omega-core`, while the dynamic ones do. No child process.

## Done when

Run ONLY `npx tsc --noEmit && npx vitest run test/light-start.test.ts test/pool.test.ts test/cli.test.ts test/plug-command.test.ts test/verify-command.test.ts test/crew.test.ts test/ledger.test.ts test/verify.test.ts` (it may take several minutes on this busy machine; wait for it), get it clean, then stop. Report the last lines and anything in this brief you could not follow.
