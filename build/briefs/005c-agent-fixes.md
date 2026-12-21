# Brief 005c — fixes from SonarQube, a live run and a loaded machine

Read `src/llm.ts`, `src/agents/*.ts`, `src/guards.ts`, `test/target-repo.ts`, `test/fixer.test.ts` and `test/verifier.test.ts`. Same hard rules as brief 005 (strict SonarQube profile, files ≤ 400 lines, no new dependency). Do not touch `docs/`, `build/`, `package.json`,
`scripts/`, `vitest.config.ts` or other `src/` files. Write files ONLY with your file tools. In the shell run ONLY the two check commands at the end, one per call, no pipes or redirects, plus plain read-only `grep`, `sed -n`, `ls`, `cat`.

1. `src/llm.ts`: SonarQube `typescript:S8786` on the regular expression in `unfence` (super-linear backtracking). Do it without a regular expression over the whole text: first line starts with three backticks and the last line is three backticks → drop both. Same behaviour, keep its tests.
2. `src/agents/fixer.ts`, `reconcile` of `tirion-<n>`: refs below `refs/lamplighter/` stay in the workspace between nights, so a ref left by an EARLIER night (same issue, same base commit) could be taken for this night's run. A Tirion run is journalled as `tirion.finished { label, sessionId }` before its
   snapshot is made. So the ref counts only when this journal holds a `tirion.finished` for this label whose `sessionId` is the one in the commit's `Tirion-Session:` trailer; otherwise return `undefined`. Test: a ref from another journal is ignored and Tirion runs again; the existing crash test must journal the run as `TirionFixer` does.
3. `src/agents/planner.ts`: a live brief told the fixer to run the TypeScript compiler, which the fixer may not do. Add to the instructions: the brief names no command to run; the crew runs the compiler and the tests itself.
4. `isUnderPrefix` in `scout.ts` repeats `isUnder` in `guards.ts`: export one from `guards.ts` and use it in both.
5. Tests: `test/fixer.test.ts` and `test/verifier.test.ts` take 1 to 3 seconds per test and pass the 5 second limit on a busy machine. Do NOT raise a timeout, add retries or skip anything: remove the cost. (a) Build the seeded origin and first clone ONCE per file in `beforeAll` and give every test its own copy (`cpSync`;
   fix the `origin` URL of the copy by writing `.git/config`, not by another git process). (b) `node --test` starts a second Node process: make the target's `test`, `coverage` and `pinTest` plain `node <file>` scripts using `node:assert`, and let `tools/cover.mjs` `import()` the pin instead of spawning Node. (c) Keep every assertion and every case.
   Where a case does not need the target's commands (a red gate, a foreign receipt, a wrong head), give the workspace a fake `run` that reports success and writes the lcov file, and keep real commands in the main success case and in the cases about failing commands.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/llm.test.ts test/scout.test.ts test/planner.test.ts test/fixer.test.ts test/verifier.test.ts test/guards.test.ts`, get both clean, then stop. Report the slowest test of `fixer.test.ts` and `verifier.test.ts` before and after, and anything you could not follow.
