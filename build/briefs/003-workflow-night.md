# Brief 003 — `workflow` and `night`: six steps per issue, and a crew that survives having its plug pulled

Module three of **Lamplighter**. Read `docs/decisions/0003` and `0009` first, then `src/journal.ts` (`once`, `effectKey`), `src/cost.ts`,
`src/sonar.ts` (type `SonarIssue`) and `test/helpers.ts`. This headless run has NO network. Do not run `npm install`, `npm run …`, `npx`
downloads, `git`, `gh`, the scanner or `tirion`. Do not commit. Do not touch `docs/`, `build/`, `README.md`, `package.json`,
`package-lock.json`, `scripts/`, or any `src/` file not named here.

Hard rules: Node 22 ESM, TypeScript strict, `.js` import suffix, every file ≤ 400 lines, English, no absolute host paths, changing values
live in `lamplighter.config.json`. Only `@future-agi/omega-core`, never the `@omega` scope. SonarQube analyses this with a strict profile:
cognitive complexity ≤ 15 per function, a `Set` for membership lists, `for…of`, `.at(-1)`, `replaceAll`, `??=`, no nested ternaries or
nested template literals, no object stringified by accident, `node:` imports.

The agents themselves (Scout, Planner, Verifier, Gatekeeper …) are the next briefs. Here they are injected functions; tests use fakes.

## 1. Config

In `night` (config, schema with `description`s, `LamplighterConfig`), all required: `stepAttempts: 2` and `maxConsecutiveFailures: 3`
(integers ≥ 1), `retryDelaySeconds: 60`, `pauseSeconds: 900`, `rescanSeconds: 1800` (positive numbers). Extend `test/config.test.ts`.

## 2. `src/steps.ts` — the contract

- `STEPS = ['brief','pin','fix','verify','merge','record'] as const`, `StepName`, `STEP_ACTORS: Record<StepName, string>` = planner, fixer,
  fixer, verifier, gatekeeper, verifier. `stepNumber(step)` is 1-based.
- `Task = { issue: SonarIssue; baseSha: string }`, `taskId(task)` = `<issue.key>@<baseSha>`.
- `StepOutcome = { status: 'done'; data: JsonObject } | { status: 'stop'; outcome: 'skipped' | 'needs-you'; reason: string; data?: JsonObject }`.
- `StepContext = { task; step; results: Partial<Record<StepName, JsonObject>>; effect }` where `results` is what the earlier steps handed over and
  `effect<T>(name, { act, reconcile }): Promise<T>` is `journal.once` with the step's actor and the key
  `effectKey(issue.key, baseSha, '<step>.<name>')`. A handler has no other way to do something outside the process.
- `StepHandlers = Record<StepName, (ctx: StepContext) => Promise<StepOutcome>>`.
- `safeMessage(error)`: the message, or the "withheld" text when it holds an absolute path (`findAbsolutePath`, also mid-sentence such as
  `ENOENT … open '/srv/x'`; do not withhold web URLs).

## 3. `src/checkpoint.ts`

`class CheckpointStore(dir)`: `save(taskId, { workflowRunId, checkpoint })`, `load(taskId)`, one JSON file per task under `<dir>/checkpoints/`, named by the
first 16 hex digits of SHA-256 of the task id, and holding the task id. Save = temporary file in the same folder, fsync, rename. `load` returns
`undefined` for a missing, unparsable or foreign (other task id) file, never throws for those.

## 4. `src/workflow.ts` — one Omega workflow per issue

- `buildTaskWorkflow()`: `inputStep`, six `toolStep`s named exactly as `STEPS`, `outputStep`. Work is handed over on Omega's edges: every
  tool receives the previous node's output as its argument and returns the hand-over for the next one:
  `{ status: 'continue' | 'stopped', results, stoppedAt?, outcome?, reason? }`. Once `stopped`, later steps pass it on untouched: no
  handler, no journal line.
- `runTask({ task, handlers, journal, checkpoints }): Promise<TaskResult>`; `TaskResult = { outcome: 'merged' | 'skipped' | 'needs-you' | 'error';
  reason?: string; step?: StepName; results }`. All six `done` = `merged`.
- Around each handler: journal `step.started { label, issue, step, number, of: 6 }`, run, journal `step.finished { …same, status, result }` (`label` = issue key, actor =
  the step's actor; keep handler data inside `result`: `cost.ts` reads a top-level `costUsdMicros`). A handler that throws →
  `step.failed { …, error: safeMessage }` and the task result is `error` with that step.
- **Finished work is never repeated.** Omega saves its checkpoint after our `step.finished`, so a kill between the two makes Omega run the step
  again. If the journal already holds `step.finished` for this task and step, return the recorded outcome without calling the handler and without new
  journal lines. Match on task id (put `task: taskId` in the step events), not just the issue key.
- Every `workflow.checkpointed` event whose phase is `after_superstep` is saved before the next step starts. `runTask` resumes from the saved checkpoint
  when there is one, else runs from the start. A failed step must stay resumable: never save a checkpoint that lets a resume skip it.
- `AgentWorkflowRunner` gets `journal: false` (ADR 0003 explains why) and a runtime with only our six tools and an empty `ProviderRegistry`. Check in
  `node_modules/@future-agi/omega-core/dist/*.d.ts` and by test that a whole-object template keeps its type, and that a hand-over of 30 kB arrives
  complete (no truncation). If Omega limits it, hand over a small object and read `results` from the journal, and say so in your report.

## 5. `src/night-state.ts` — pure functions over journal entries

- `nightDeadline(start: Date, night)`: the earlier of the next `night.until` (`HH:MM±HH:MM`) strictly after `start` and `start + maxHours`.
- `replayNight(entries)` → `{ startedAt?, deadline?, finished, queue: SonarIssue[], attempted: Set<issueKey>, openTask?: Task, tasksStarted, consecutiveErrors }`.
  `queue` = last `queue.filled` minus attempted and dropped keys. `openTask` = a `task.started` without `task.finished`.
- `nextStep(entries, taskId)` → the 1-based number of the first step without `step.finished` (7 when all are finished).
- `repeatedWork(entries, taskId?)` → `{ sideEffects, steps, retried }`: `sideEffects` = `effect.started` lines that come after an `effect.done` for the same key, plus
  extra `effect.done` lines; `steps` = `step.started` lines after a `step.finished` of the same task and step; `retried` = keys started more than
  once without a completed effect in between (an interrupted attempt that left nothing behind: reported openly, but not a repeat).

## 6. `src/night.ts` — the controller

`runNight(deps): Promise<{ reason: string }>` with `deps = { config, journal, checkpoints, handlers, scout, current, baseSha, stopRequested, header?, now, sleep }`:
`scout(): Promise<SonarIssue[]>` (allowed issues, in order), `current(key): Promise<SonarIssue | undefined>` (the issue as it is now; line numbers move after each merge;
`undefined` = no longer open), `baseSha(): Promise<string>`, `stopRequested(): boolean`.

- First start: `night.started { startedAt, deadline, minHours, maxTasks, maxUsd, ...header }`. The deadline is read back from the journal afterwards, never recomputed. A
  later start of the same journal: `night.resumed`. If the journal already has `night.finished`, return its reason and write nothing.
- An open task goes first, before any stop check (a merge may be half way): `task.resumed { task, label, step: k, of: 6 }` and the log line
  `resumed from step k of 6 (<step>)`. When it ends, log `task finished: <outcome> · <n> repeated side effects`; `task.finished` carries `repeated: { sideEffects, steps, retried }`.
- Before each new task, in this order, stop when: `stopRequested()` → `stopped`; `now >= deadline` → `deadline`; `budgetLeft(entries, night).exhausted` → `budget`; `tasksStarted >=
  maxTasks` → `max-tasks`. Then take the next queued issue; `current(key)`; `undefined` → `task.dropped { label, reason }` and go on. Else `task.started { task, label, issue, baseSha, number }`.
- `queue.filled { total, issues }` is journalled when `scout` returns issues not attempted before. An issue key is attempted at most once per night.
- Empty queue: before `minHours` have passed, `night.waiting { reason: 'queue empty', seconds }`, sleep `rescanSeconds`, scan again; after that, finish with `queue-empty`. All sleeps are cut into
  pieces of at most 30 s, checking `stopRequested()` and the deadline between them.
- `runTask` gives `error`: sleep `retryDelaySeconds` and run the same task again (it resumes at the failed step), up to `stepAttempts` failures of one step (count them in the journal, so a restart does not
  reset them); then `task.finished` with outcome `needs-you` and reason `step <name> failed <n> times: <message>`. After `maxConsecutiveFailures` such tasks in a row: `night.paused { seconds }`, sleep
  `pauseSeconds`, start counting again. A throwing `scout`, `current` or `baseSha` is journalled as `night.error { where, error }`, waited out with `retryDelaySeconds`, and does not end the night or lose the queued issue.
- `task.finished { task, label, outcome, reason, step, repeated }`; at the end `night.finished { reason, tasks: { merged, skipped, needsYou } }`. Actor `night`. No event name starts with `human`.
- Log lines are for people: `picked up typescript:S1481 in src/a.ts line 12 (3 of 54)`.

## 7. Tests (vitest, no network)

`test/resume.test.ts` — the proof behind "pull the plug". Real child processes, real SIGKILL:

- In `beforeAll`, transpile `src/*.ts` with `typescript`'s `transpileModule` into a `mkdtempSync` folder (`src/` inside it, plus a symlink to the repository's `node_modules` and a `package.json` with
  `"type": "module"`), and use a plain fixture `test/fixtures/crew-child.mjs` that runs `runNight` on ONE fake issue. Do not build TypeScript with the CLI. Remove the folder afterwards.
- The fake outside world is one append-only file that is NOT the journal: each fake effect writes one line `{ pid, key }` when it lands. `reconcile` reads that file. Every step has one effect.
- The child kills ITSELF with `process.kill(process.pid, 'SIGKILL')` at an exact point given by argument, so nothing waits on a clock. For EACH of the six steps, three points: `before` (effect journalled as started, not landed), `landed`
  (landed, `effect.done` not written: the worst case), `finished` (`step.finished` written, Omega's checkpoint not saved yet; use a journal or checkpoint wrapper in the fixture, do not add test hooks to `src/`).
- For all 18: the first child died by SIGKILL; the second child exits 0; every one of the six effects is in the world file exactly once; no step handler that had finished ran again (the fixture logs handler calls to a second
  file); `task.resumed` names the right step; `repeatedWork` reports 0 side effects and 0 steps; `verifyChain` is ok; outcome `merged`. Name the six `landed` cases `killed in step k of 6 …`. Also one run killed twice.
- Run the cases concurrently (`it.concurrent`), so the file takes seconds.

`test/workflow.test.ts`, `night.test.ts`, `night-state.test.ts`, `checkpoint.test.ts`, `steps.test.ts` in process, with fake clock and sleep: a `stop` in each kind; hand-over content reaching the later step; the 30 kB hand-over; a throwing handler then success; needs-you
after `stepAttempts`, also across a reopened journal; pause after consecutive failures; every stop reason; deadline before and after midnight and with maxHours shorter; a corrupt checkpoint file falls back to the journal without repeating a handler; empty queue
waits then finishes; dropped issue; a throwing `scout`; restart after `night.finished` writes nothing; no absolute path in checkpoint files or journal.

Remove temporary folders. No test may lock an operator's value from the shipped config file.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/steps.test.ts test/checkpoint.test.ts test/workflow.test.ts test/night-state.test.ts test/night.test.ts test/resume.test.ts test/config.test.ts`, get both clean, then stop. Do not
run mutation checks, do not restore or delete files outside your own tests. Report the last lines and anything in this brief you could not follow.
