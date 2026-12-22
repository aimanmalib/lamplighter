# Brief 012 — a command that ran out of time did not fail

Found in a live night on a slow machine: the target's test suite was stopped after `target.commandTimeoutSeconds`, and the journal said `the test suite fails with the fix`. That is wrong, it cost a fix attempt, and the morning report would repeat it. Another session is editing `src/cli*.ts`, `src/crew.ts`, `src/plug*.ts`, `src/ledger.ts`, `src/verify*.ts` and their tests in this folder: do not touch those.
This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`, the config files. Write files only with your file tools; in the shell run only the check command at the end. Same hard rules as brief 008 (`build/briefs/008-drill-crew-cli.md`).

1. `Workspace.run` (`src/workspace.ts`) returns `timedOut: boolean` as well, in `CommandResult`.
2. A command that ran out of time says nothing about the code. In `src/agents/fixer.ts` (`runCommand`: pin test, coverage, suite) and `src/agents/verifier.ts` (`command`, and the coverage run in `record`) throw an `Error` instead of returning a refusal, for example `the test suite did not finish within 600 s`, with the limit from the config and a plain name for each command. The step then fails, the night retries it
   (`night.stepAttempts`), and no pin or fix attempt is refused: an attempt's Tirion run that the journal already holds is reused, not repeated. Make sure the same code is checked again after such a retry, also when the handler runs in a new process.
3. The two places may share one helper; there is none to copy twice.
4. Tests in `test/fixer.test.ts`, `test/verifier.test.ts`, `test/workspace.test.ts`: the result carries `timedOut`; each of the commands above when it runs out of time (error text, no `attempt.refused`, no second Tirion run after the retry, the retry can succeed); a command that really fails is refused as before. Every test must stay cheap. Fakes elsewhere that build a `CommandResult` get the new field.

## Done when

Run ONLY `npx tsc --noEmit && npx vitest run test/fixer.test.ts test/verifier.test.ts test/workspace.test.ts test/planner.test.ts` (it may take several minutes on this busy machine; wait for it), get it clean, then stop. Report the last lines and anything in this brief you could not follow.
