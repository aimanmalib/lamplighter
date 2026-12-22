# Brief 015b — clock out: what the review and the dry run found

Follow-up of brief 015; its rules still apply (`build/briefs/015-clock-out.md`). This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `locales/`. Write files only with your file tools; in the shell run only the check command at the end. Change nothing beyond this list.

1. Bash reads a script while it runs it. The supervisor runs for many hours from the repository, where people keep working: a changed `scripts/clock-out.sh` would be read half old, half new. The whole file must be parsed before anything runs: put the body in functions and end the file with one line `main "$@"; exit` (or an equal form). Test: while a night runs, the script file in the test repository is overwritten in place with other text (same inode); the night still survives a killed crew and ends FINISHED.
2. `test/clock-out.test.ts`: the made-up secrets must not look like real ones to a secret scanner. Use `fake-model-key-for-tests` and `fake-sonar-token-for-tests`.

3. `src/ready.ts`: in the dry run the model check failed with only `tirion exited 1`. The cause (Tirion refuses a home below a folder that others may write to) stood in its error text. A failing Tirion check (server and model) adds the first non-empty line of stderr, shortened to 200 characters and passed through `safeMessage`. A path below the home folder is shown with `~` in place of the home folder. Test both.

## Done when

Run ONLY `npx vitest run test/clock-out.test.ts test/ready.test.ts`, get it clean, then stop. Report the last lines and anything you could not follow.
