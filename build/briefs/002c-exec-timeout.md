# Brief 002c — a timeout must end `runCommand`, whatever holds its pipes

Follow-up to 002b (in this checkout). NO network; do not commit; do not run `npm run build`. Touch only `src/exec.ts` and `test/exec.test.ts`.

## Defect

`runCommand` settles on the child's `close` event, which waits until every holder of stdout/stderr has gone. A grandchild in its own process
group survives `kill(-pid)` and keeps the pipes open, so a command with a time limit can block the night for as long as that grandchild lives.
The test added in 002b ("a detached grandchild still holds its output") only documents this, and it is flaky: on a busy host the program does
not exit within its 300 ms, so `code` is `null`, not 0. It failed once in four runs.

## Fix

- On timeout: set `timedOut`, kill the group, then destroy the child's `stdout` and `stderr` so `close` follows at once. If the program had
  already exited, its real `code`/`signal` are still returned; output read before the timeout is kept. The promise settles exactly once.
- Replace the 002b test with one that does not race the clock. The grandchild (detached, `stdio: "inherit"`) writes its pid to a file in the temporary
  folder and then stays alive for up to 20 s. Assert `timedOut` is true and that the grandchild is STILL alive (`process.kill(pid, 0)` does not throw) when the
  promise settles: this fails on the present code. Then the test kills that grandchild in a `finally`. Do not assert `code`. Use a time limit long enough for the
  program to have started the grandchild (3000 ms); wait on the pid file, not on a fixed sleep, wherever something must have happened first.
- "kills the whole process group on timeout": same treatment. The grandchild writes its pid; after `runCommand` settles poll until
  `process.kill(pid, 0)` throws ESRCH (up to 5 s) instead of measuring elapsed time and sleeping 2 s. Do not raise vitest's own timeout, add retries or skip.

## Done when

`npx tsc --noEmit` clean and `npx vitest run test/exec.test.ts` green several times in a row. Report the final lines.
