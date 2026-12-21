# Brief 003b — the kill test loads Omega forty times; one surviving crew process is enough

Follow-up to brief 003 (its hard rules hold; no network, no `npm`, no `git`, no commits). Your source and tests type-check and every test file passes
except `test/resume.test.ts`: all 19 cases hit the 5 s limit. Measured cause: importing `@future-agi/omega-core` costs about 3 s of CPU per process, and the file
starts about 40 processes. Fix the cause, not the limit. Edit only `test/resume.test.ts`, `test/fixtures/crew-child.mjs`, `test/night.test.ts`, `src/night.ts`.

1. `crew-child.mjs` accepts several state folders after the kill argument: `<src> <kill|none> <state folder>...`. With `none` it runs `runNight` for each folder in turn (own journal, own checkpoints, own fake
   clock) and prints one JSON line per folder: `{ state: <folder base name>, reason }`. A kill run gets exactly one folder.
2. `resume.test.ts`: move all process work into `beforeAll`: first every kill (19 nights, the twice-killed one has two kills in order) in a pool of at most 4 processes at once, noting the finished steps after each kill; then ONE
   new process, the survivor, resumes all 19 nights. The `it`s then only read files and assert, one per case, same names and same assertions as now, nothing dropped, and they need no `concurrent`. Also assert
   that the survivor's pid (in `calls.jsonl` / `world.jsonl`) differs from the killed one's wherever both wrote.
   Give the hook an explicit limit of 120 s with a comment giving the reason above, and kill a child that runs longer than 60 s and fail with its stderr. Leave the per-test limit alone.
3. A crew killed after its last step says `resumed from step 7 of 6`. Make `task.resumed` carry `step` = at most 6 and `stepsFinished` = 0…6, and make the log line `resumed after step 6 of 6 (all steps finished)` in
   that case; otherwise it stays `resumed from step k of 6 (<step>)`. Update the resume assertions and add a case to `night.test.ts` if none covers it.
4. Give every `.sort()` on strings in the tests you edit an explicit comparator (`compareCodeUnits` from `src/journal.ts`); name sub-expressions instead of nesting template literals or ternaries.

Then run ONLY `npx tsc --noEmit` and `npx vitest run test/resume.test.ts test/night.test.ts`, and stop. No mutation checks.
