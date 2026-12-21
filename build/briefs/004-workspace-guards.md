# Brief 004 — the workspace: git, coverage and diff guards the agents stand on

Module four of **Lamplighter**, part one. Read `docs/decisions/0003` and `0009`, then `src/exec.ts`, `src/github.ts`, `src/steps.ts`, `src/cost.ts`, `src/config.ts`
and `test/helpers.ts`. This headless run has NO network. Do not run `npm install`, `npm run …`, `npx` downloads, `gh`, the scanner or `tirion`; do not
commit. Do not touch `docs/`, `build/`, `README.md`, `package.json`, `scripts/`, or any `src/` file not named here.

Hard rules: Node 22 ESM, TypeScript strict, `.js` import suffix, every file ≤ 400 lines, English, no absolute host paths in errors or results, changing
values live in `lamplighter.config.json`. SonarQube analyses this with a strict profile: cognitive complexity ≤ 15 per function, a `Set` for membership
lists, `for…of`, `.at(-1)`, `replaceAll`, `??=`, no nested ternaries or nested template literals, `node:` imports.

## 1. Config (`lamplighter.config.json`, schema with `description`s, `LamplighterConfig`, `test/config.test.ts`), all required

- `target.commandTimeoutSeconds: 600` · `target.sources: ["src/"]` (path prefixes a fix may touch, ≥ 1) · `target.lcov: "coverage/lcov.info"`
- `target.pinFile: "test/markdown-it/lamplighter-{slug}.test.mjs"` (pattern must contain `{slug}`)
- `target.pinTest: "node --test {pinFile}"` and `target.pinCoverage: "npx --no-install c8 --include 'src/**' -r lcov node --test --test-reporter=dot {pinFile}"` (both must contain `{pinFile}`)
- `github.committer: { "name": "Lamplighter", "email": "crew@lamplighter.invalid" }`
- `limits.maxPinLines: 120`, `limits.maxBriefWords: 150`, `limits.excerptLines: 40`, `limits.feedbackLines: 40` (integers ≥ 1)
- `paths.workspace: "workspace"` (relative to the state folder)

Update `testConfig()` in `test/helpers.ts` with test values for the new fields.

## 2. `src/strays.ts`

A crew killed with SIGKILL can leave a child (`tirion`, a test run, the scanner) that keeps editing the workspace. `stopStrays(dir, { procRoot = '/proc', kill, sleep }?): Promise<number>`
sends SIGKILL to every process whose `/proc/<pid>/cwd` link is `dir` or below it (compare real paths; `/a/work` is not below `/a/wo`), except this process and its
ancestors. Repeat until a scan finds none (at most 20 scans, 100 ms apart; a zombie or a process that vanished does not count), then throw if some remain. Returns how many
were killed. A missing `procRoot` throws `cannot look for stray processes: no /proc`. Test with real children (`node -e` with a timer, `cwd` in a temporary folder),
one that must survive in a sibling folder, and `describe.skipIf` when `/proc` is absent.

## 3. `src/workspace.ts` — `class Workspace`

One clone of the target, reused for every task. Options: `dir` (absolute), `url`, `baseBranch`, `install`, `commandTimeoutMs`, `gitTimeoutMs`, `committer`, `exec: Exec`, `env?`,
`stopStrays?` (default the real one). Every git call: `exec('git', ['-c', 'core.hooksPath=/dev/null', …], …)` with `baseEnv` + `GIT_TERMINAL_PROMPT=0`; errors are `WorkspaceError`
with the git subcommand and exit code, no paths. SHA arguments must match `SHA40`; file arguments go after `--`.

- `ensure()`: no `.git` in `dir` → clone into a sibling temporary folder, then rename (a half clone never counts). Then run `install` once with `run()`; on success write a marker file inside `.git/`;
  with the marker present, do not install again.
- `fetchBase(): Promise<string>`: fetch the base branch from `origin` into `refs/remotes/origin/<base>` and return its sha.
- `checkout(sha)`: `stopStrays(dir)`, remove a leftover `.git/index.lock`, forced detached checkout, `reset --hard`, `clean -ffd` (NOT `-x`: ignored `node_modules` stays).
- `snapshot({ parent, message, ref })`: everything in the working tree as ONE commit on `parent`, whatever the agent did to HEAD or the index: `add -A`, `write-tree`, compare with the parent's
  tree, `commit-tree` (committer from config for author and committer), `update-ref <ref> <sha>`, then `checkout(sha)`. Returns the sha, or `undefined` when nothing changed. `ref` must start with `refs/lamplighter/`.
- `resolve(ref): Promise<string | undefined>`; `message(sha): Promise<string>` (full commit message); `show(sha, file): Promise<string>`.
- `changes(from, to): Promise<FileChange[]>`, `FileChange = { file; status: 'A' | 'M' | 'D' | 'T'; added: number; deleted: number; binary: boolean }` (`--no-renames`, `-z`).
- `oldRanges(from, to, file): Promise<LineRange[]>` from `git diff -U0`: the old side of each hunk as `{ start, end }`; a pure insertion after old line n is `{ start: n, end: n + 1 }`.
- `run(command, secrets?): Promise<{ ok: boolean; output: string }>`: an operator's command from the config through `/bin/sh -c`, `cwd` = `dir`, environment = `baseEnv` + `CI=1` only (never a token),
  time limit `commandTimeoutMs`; `ok` = exit 0 and not timed out; `output` = stdout + stderr with every occurrence of `dir` replaced by `.`.
- `remove(relativePath)` deletes one file below `dir`; `read(relativePath)` returns its text or `undefined`. Both refuse a path that leaves `dir`.

Tests use real git in temporary folders with a local bare repository as `origin` (no network; drop every inherited `GIT_*` variable), including: an agent that made its own commits, an agent that changed nothing,
a new untracked file, a deleted file, a stale `index.lock`, a checkout that discards a dirty tree but keeps an ignored folder, a repository hook that must not run, and `ensure()` twice.

## 4. `src/lcov.ts`

`parseLcov(text): Map<file, Map<line, hits>>` (`SF`, `DA`, `end_of_record`; the same file twice adds hits; backslashes become `/`; a leading `./` is dropped). `coversRange(lcov, file, range):
{ covered: boolean; measured: number; missed: number[] }`: covered = at least one measured line in the range and none with 0 hits.

## 5. `src/guards.ts` — pure functions, each returns a short reason or `undefined`

- `pinProblem(changes, { pinFile, limits })`: exactly one change, the pin file, status `A`, not binary, ≤ `maxPinLines` added. Reasons name the offending repository-relative file.
- `fixProblem(changes, oldRanges, { issue, pinFile, sources, limits })`: at least one change; every file is under `sources`, is not the pin file, not binary, status `M`; ≤ `maxChangedFiles` files; added + deleted ≤
  `maxChangedLines` in total; `issue.file` is among them; one of `oldRanges` overlaps the issue's `startLine..endLine`.
- `pinFileFor(config, issue)`: `{slug}` = `<rule part after the colon, lower case>-<first 8 hex of SHA-256 of the issue key>`, only `[a-z0-9-]`; and `fillPin(command, pinFile)`.

## 6. `src/cost.ts`

Add `taskSpentUsd(entries, label)`: the known cost of one task in USD, WITHOUT the charge for interrupted runs. (An unplugged run is charged in full to the night's budget by `budgetLeft`; charging it to the task too would
turn every plug-pull during a Tirion run into "Needs you".) Test both sides.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/config.test.ts test/strays.test.ts test/workspace.test.ts test/lcov.test.ts test/guards.test.ts test/cost.test.ts`, get both clean, then stop. No mutation checks, no
deleting or restoring files outside your own tests. Report the last lines and anything in this brief you could not follow.
