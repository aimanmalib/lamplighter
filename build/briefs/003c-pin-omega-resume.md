# Brief 003c — pin the use of Omega's checkpoint, two SonarQube findings, a cheaper kill test

Follow-up to briefs 003 and 003b (same hard rules; no network, no `npm`, no `git`, no commits). Edit only `src/night-state.ts`, `test/workflow.test.ts`,
`test/night-state.test.ts`, `test/resume.test.ts`, `test/fixtures/crew-child.mjs`.

1. SonarQube, pull request 4: `typescript:S6551` twice at `src/night-state.ts` line 191 (`countStep`): `entry.data.task` and `entry.data.step` may be stringified as an object. Count only entries where both are strings; skip the others.
2. A mutation check showed a gap: with the resume from the saved Omega checkpoint switched off in `runTask`, every test still passes, because the crew journal alone also prevents repeats. The two are independent safety nets, so each
   needs its own test. In `test/workflow.test.ts` add: run a task whose `fix` handler throws; then call `runTask` again with the SAME checkpoint store but a NEW, empty journal and a working `fix`. `brief` and `pin` are not called the second
   time, no `step.started` for them is in the new journal, `fix` receives their data in `results`, and the outcome is `merged`. (The opposite case, a lost checkpoint with the journal kept, is already covered; leave it.)
3. The kill test spends most of its time compiling Omega in each process. Set `NODE_COMPILE_CACHE` to a folder inside the test's temporary root for every child, and call `module.flushCompileCache()` (`node:module`, Node ≥ 22.10) in the fixture right after
   its imports, because a process killed by SIGKILL never writes its cache. Kill points and assertions stay as they are.

Then run ONLY `npx tsc --noEmit` and `npx vitest run test/resume.test.ts test/workflow.test.ts test/night-state.test.ts`, and stop. No mutation checks.
