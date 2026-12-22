# Brief 009 — pull the plug, count the lines

Module six of **Lamplighter**, part two. Read what brief 008 added (`src/cli.ts`, `src/crew.ts`, `src/drill.ts`, `src/journal-file.ts`, `src/crew-lock.ts`), then `src/facts.ts`, `src/night-state.ts`, `test/resume.test.ts` with its fixture,
and one small file in `build/tirion/`. This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `scripts/`, `locales/`. Write files only with your file tools; in the shell run only the two check commands at the end.

Hard rules: Node 22 ESM, TypeScript strict, `.js` import suffix, files ≤ 400 lines, English, changing values live in `lamplighter.config.json`. SonarQube analyses this with a strict profile: cognitive complexity ≤ 15 per function, a `Set` for
membership lists, `for…of`, `.at(-1)`, `replaceAll`, `??=`, no nested ternaries, no nested template literals, `node:` imports, no more than 7 parameters.

## 1. `npm run plug`: anyone can pull the plug

`plug [--step 1..6] [--times n] [--keep]` runs offline, without a token, in well under a minute. It is the real night controller, journal, Omega workflow and checkpoints with a rehearsal crew: every step waits a moment (`plug.stepMs`) and lands one side effect as a line in a local file (`world.jsonl`); `reconcile` reads that file. The output says so in its first line: rehearsal crew, no network,
nothing leaves this folder.
- Config `plug`: `{ stepMs: 400, step: 4 }` with schema (both integers, step 1 to 6), type, shipped file, test.
- `src/plug-crew.ts` is the child, started as a separate process with `process.execPath` and the CLI file (hidden command `plug-crew <folder>`, not in the usage). One issue, a fixed fake key and sha. Its environment holds only `PATH`, `HOME`, `LANG`.
- `src/plug.ts` is the parent, and it kills from OUTSIDE: it follows `run.jsonl` with `readJournal`; when `step.started` of the chosen step appears it waits half of `stepMs`, then sends SIGKILL to the child's pid. It waits for the exit, starts a new child, and repeats for `--times` (default 1, at most 6; the kill moves on one step each time, and when no step is left it stops pulling).
- Then it reads the journal and prints, among a few plain lines with the time of each event: `plug pulled in step 4 of 6 (verify): SIGKILL pid 1234`, then `resumed from step 4 of 6 · 0 repeated` (numbers from the journal: `task.resumed` and `repeatedWork`; add the lines of `world.jsonl` that occur twice), then the chain's state with line count and root hash.
- Exit 0 only when the child was really killed by SIGKILL, the night finished, the chain holds, nothing was repeated, and all six side effects landed exactly once. The night's folder is a temporary folder, removed at the end; `--keep` keeps it as `<state root>/plug-<time>` and prints the relative path. A child that runs longer than 60 s is killed and the command fails.

## 2. `npm run ledger`

`src/ledger.ts`: how much of `src/` was written by Tirion, from git, not from a hand-kept list. `git blame --line-porcelain HEAD` for every tracked file below `src/` (argument list, no shell; at most four at a time); a line counts for Tirion when its commit's message has a line `Tirion-Session: sess_…` (search the whole message: a squash merge puts trailers in the middle). A commit with an empty
session value does not count.
Print: lines and share per file group (`src/`, `src/agents/`), the total share with one decimal rounded down, the commits without a session with their subject, the sessions (id, brief, outcome, tool calls, cost) from `build/tirion/*.json`, their total cost, and each session named in a commit that has no result file. Say in one line that a squashed commit counts as a whole and that hand edits are listed in
`docs/BUILD-LEDGER.md`. The files there: `session_id`, `outcome.status`, `tools.calls`, `usage.session.estimated_usd_micros`; skip `*.session-requests.json`; a file that does not parse or has no session is named, not fatal.
Config `ledger.minTirionShare` (0 to 1, value 0.8), schema, type, test. Exit 0 when the share is at least that AND no session file is missing, else 1. In a shallow clone (`git rev-parse --is-shallow-repository`) it says that the history is incomplete and exits 2.

## 3. Commands

Add `plug` and `ledger` to the table in `src/cli.ts` and as npm scripts in the same form as the others. Another brief adds `verify` at the same time: change nothing else there. If `cli.ts` would pass 300 lines, give the commands their own files.

## 4. Tests (vitest)

- `test/plug.test.ts`: the end-to-end run once with real processes (bundle the CLI with esbuild as `test/resume.test.ts` does; one kill, `stepMs` small), and the parent's logic with fakes: wrong step, `--times`, a child that ends before the kill (exit is not 0), a repeated side effect in the world file (exit is not 0).
- `test/ledger.test.ts`: a temporary git repository (every `GIT_*` variable removed from the environment of the git calls, in the source too), one commit with a session in the middle of its message, one without, one empty; share, threshold, missing result file, broken result file.
Expected values are set in the tests, never read from the shipped config.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/plug.test.ts test/ledger.test.ts test/cli.test.ts test/config.test.ts`, get both clean, then stop. No mutation checks, no `npm run build`. Report the last lines and anything in this brief you could not follow.
