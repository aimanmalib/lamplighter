# Brief 001c — pin the journal's `prev` check with tests that only it can fail

Follow-up to briefs 001 and 001b (already in this checkout). This headless run has NO network: do not run `npm install`,
`npx` downloads, `git push`, `gh` or the SonarQube scanner. All packages are installed. Do not commit. Touch only
`test/journal.test.ts`.

## Why

A review deleted the line `if (e.prev !== prev) return 'prev does not match the previous hash';` in `src/journal.ts`
(`checkLine`) and the whole suite stayed green. The existing "rejects a bad prev field" case changes `prev` but keeps the old
`hash`, so the hash check catches it, not the `prev` check. A line copied from another chain or another run, whose own hash is
consistent, would be accepted. The chain claim of the product rests on this check, so it needs tests that fail when it goes.

## What to add (tests only; do not change `src/`)

In `test/journal.test.ts`, using the exported `lineHash`:

1. **`verifyChain` rejects a self-consistent line with the wrong `prev`.** Build a valid three-line journal (the `three()`
   helper). Take line 1 (seq 1), set `prev` to a different 64-hex value (e.g. `'1'.repeat(64)`), then set `hash` to
   `lineHash(<that entry without hash>)` so the line's own hash recomputes. Keep the key order `t,seq,actor,event,data,prev,hash`.
   Write the three lines back. Expect `verifyChain(file)` to match
   `{ ok: false, firstBadSeq: 1, reason: 'prev does not match the previous hash' }` (check how `verifyChain` reports reasons;
   if it prefixes or wraps the reason, match it with `toMatch(/prev does not match the previous hash/)`).
2. **Same for the first line:** seq 0 with `prev` not equal to `ZERO_HASH` and a recomputed hash → `firstBadSeq: 0`, same reason.
3. **A line spliced in from another run:** open a second journal in a second temporary folder with the same clock, append
   entries, and splice its seq 1 line into the first journal at seq 1 (only if the hashes differ — make the data differ so they
   do). Expect `ok: false`, `firstBadSeq: 1` and the prev reason. Clean up the second folder.
4. **`Journal.open` refuses the same tampered file:** for case 1, expect `Journal.open(dir, …)` to throw `JournalError` whose
   message matches `/broken chain at seq 1: prev does not match the previous hash/`.

Put a helper in the test file that re-signs an entry (`{ ...entry, prev, hash: lineHash(rest) }`) so each case stays short.
Each new test must fail if that one line in `checkLine` is removed and pass with it present — reason about it: with the `prev`
check gone, every check that remains passes for these lines.

## Done when

`npx tsc --noEmit` clean; `npx vitest run test/journal.test.ts` green. Report the number of tests in the file before and after.
