# Brief 013 — SonarQube's findings on pull request 10, and a closed pipe

This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`, the config files. Write files only with your file tools; in the shell run only the check command at the end. Same hard rules as brief 008 (`build/briefs/008-drill-crew-cli.md`). Change nothing beyond this list, and suppress no rule.

- `src/cli.ts` lines 121 and 132 (`typescript:S7503`): async functions without an await. Drop `async`, return a promise; a synchronous throw must still end in the same exit code and message.
- `src/config.ts` line 257 (`typescript:S8786`): the regular expression that strips trailing slashes backtracks. Use a loop or `path` functions.
- `src/crew-lock.ts` line 65 (`typescript:S6582`): optional chain.
- `src/drill.ts` line 68 (`typescript:S1940`): `!(span > 0)` also catches `NaN` (an invalid date). Keep that, written plainly.
- `src/plug.ts` lines 222 and 231 (`typescript:S6551`): `of`, `step` and `entry.data.reason` are JSON values; print them only when they are numbers or strings.
- `node dist/cli.js help | head -1` ends with an unhandled `EPIPE` and a stack trace, because the reader closed the pipe. When the program runs as a program, an `EPIPE` on stdout or stderr is ignored: the command goes on without output and keeps its own exit code (`night` must not die because nobody reads its output). Every other stream error stays an error.
  Test it with a fake stream, no child process.

## Done when

Run ONLY `npx tsc --noEmit && npx vitest run test/cli.test.ts test/crew-lock.test.ts test/drill.test.ts test/config.test.ts` (it may take several minutes on this busy machine; wait for it), get it clean, then stop. Report the last lines and anything in this brief you could not follow.
