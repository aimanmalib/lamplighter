# Brief 016b — the ready check runs a test, like the Fixer

Follow-up of brief 016; its rules still apply (`build/briefs/016-tirion-real-home.md`). No network, no commit, only `src/ready.ts` and `test/ready.test.ts`.

A real run showed that `node --version` is a poor probe: Tirion counted no successful call for it once in four runs. The command the Fixer runs all night, `node --test <file>`, was counted each time.

1. Before the model run, `modelCheck` writes the file `ready.test.mjs` into its empty folder: one `node:test` test with an empty body. The folder is still removed afterwards.
2. `READY_PROMPT` becomes: `Run exactly this command once with your shell tool: node --test ready.test.mjs. Then reply with the single word ready.`
3. The test about the folder expects exactly this one file in it during the run.

## Done when

Run ONLY `npx vitest run test/ready.test.ts`, get it clean, then stop. Report the last lines and anything you could not follow.
