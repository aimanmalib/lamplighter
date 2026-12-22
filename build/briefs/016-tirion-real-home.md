# Brief 016 — Tirion's home as a real path, and a ready check that runs a command

This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `locales/`, `scripts/`. Write files only with your file tools; in the shell run only the check command at the end. Change nothing beyond this list.

What the first rehearsal showed: the folder `tirion` below the state folder was a symbolic link. Tirion answered, but its shell sandbox could not start through the link (`bwrap: Can't mkdir parents for …`), so every command failed and no pin test ever ran. `lamplighter ready` passed all the same, because its model check uses no tool.

1. `src/night-paths.ts`: export `tirionHome(config)`. It makes `<stateRoot>/tirion` when missing (recursive; an existing link to a folder is fine) and returns its real path (`realpathSync`). `src/crew.ts` and `src/ready.ts` both use it in place of `join(…, TIRION_FOLDER)`. In `ready.ts` a throw of it must fail the two Tirion checks with a `safeMessage` reason, not end the command; the other checks still run.
2. `src/ready.ts`: the model check must prove that Tirion can run a command. `READY_PROMPT` becomes: `Run exactly this command once with your shell tool: node --version. Then reply with the single word ready.` The check passes only when the run exits 0, did not time out, and its stdout (one `result-json` document) has `tools.successes` of at least 1 and `tools.errors` of 0. Read it with the helpers in `src/json.ts`, no cast. Otherwise it fails with a short reason of its own, for example `its shell tool did not run a command (0 successes, 1 errors)`, or `it gave no readable result`. The pass text becomes `Tirion's model <provider>:<model> answers and runs a command`; the fail text uses the same words before the colon.
3. Tests: in `test/ready.test.ts` the default fake answer of the model run is now a `result-json` document with `{"tools":{"calls":1,"successes":1,"errors":0,"denials":0}}`. Add tests for: a failed tool call with exit code 0, stdout that is no JSON, a linked `tirion` folder (the child gets the real path as `TIRION_HOME`, in both Tirion checks). Test `tirionHome` for a missing folder and for a link, where the tests of `src/night-paths.ts` are, or in a new `test/night-paths.test.ts`. Correct the expected lines of existing tests.

Keep the cognitive complexity of each function at 15 or below.

## Done when

Run ONLY `npx tsc --noEmit && npx vitest run test/ready.test.ts test/night-paths.test.ts`, get it clean, then stop. Report the last lines and anything you could not follow.
