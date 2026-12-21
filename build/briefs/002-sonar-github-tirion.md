# Brief 002 — `sonar`, `github` and `tirion`: the crew's three doors to the outside world

Module two of **Lamplighter** (see briefs 001*, `docs/decisions/0002`, `0003`, `0004`, `0008`; read those four ADRs first). This
headless run has NO network: do not run `npm install`, `npx` downloads, `git push`, `gh`, the scanner or `tirion`. All packages are
installed, including `@future-agi/omega-core` 1.9.0. Do not run `npm run build`. Do not commit. Do not touch `docs/`, `build/`,
`README.md`, `package.json`, `package-lock.json`, `src/journal.ts`, `src/i18n.ts`.

Hard rules from brief 001 still hold: Node 22 ESM, TypeScript strict, `.js` import suffix, every file ≤ 400 lines, English, no
absolute host paths in tracked files, values that may change live in `lamplighter.config.json`. Never import from the `@omega`
scope; only `@future-agi/omega-core`. A secret never appears in an argument list, an error message, the journal or a log.
SonarQube analyses this code with a strict profile: prefer `for…of`, `replaceAll`, `.at(-1)`, `??=`, small functions (cognitive
complexity ≤ 15), no nested ternaries, `RegExp.exec` over `match`, `Number.parseInt`, `node:` imports.

## 1. Config (`lamplighter.config.json`, schema, `LamplighterConfig`)

Add these required fields, each with a schema `description`; existing values stay as they are:

- `sonar.scanTimeoutSeconds: 600`, `sonar.poll: { "intervalSeconds": 3, "timeoutSeconds": 300 }` (positive numbers).
- `sonar.mcp: { "name": "sonarqube", "url": "https://api.sonarcloud.io/mcp", "readOnly": true }`. The organization sent to it is
  `sonar.organization`; do not add a second copy. `readOnly` has schema `const: true`: the Fixer must never get a tool that can
  change an issue's status.
- `github: { "command": "gh", "branchPrefix": "lamplighter/", "timeoutSeconds": 120 }`. `branchPrefix` matches
  `^[a-z0-9][a-z0-9-]*/$` and must not be `claude/` or `dependabot/`.
- `tirion: { "command": "tirion", "timeoutSeconds": 900, "killGraceSeconds": 30, "permissionMode": "fail-on-ask",
  "retryExitCodes": [75] }`. `permissionMode` is `const: "fail-on-ask"`.
- `models.tirion.keyEnv: "ANTHROPIC_API_KEY"` (variable name pattern as for `sonar.tokenEnv`).

## 2. `src/secrets.ts`

`readSecret(name, { env = process.env, file })`: the variable from `env` when non-empty, else the last `NAME=value` line of `file`
(optional `export `, optional matching quotes, CR stripped; the file is parsed, never executed). Missing → throw `SecretError` that
names the variable, never a value and never the absolute path. `redact(text, secrets)` replaces every non-empty secret with `***`.

## 3. `src/exec.ts`

`runCommand(command, args, { cwd, env, timeoutMs, secrets? }): Promise<ExecResult>` with `{ code, signal, stdout, stderr, timedOut }`.
`node:child_process` `spawn`, never a shell; `env` is exactly what the caller passes (no inheritance); stdin ignored; on timeout
kill the whole process group (`detached: true`, `process.kill(-pid, 'SIGKILL')`); stdout/stderr pass through `redact`. A command
that cannot start rejects with `ExecError`. Export the type `Exec = typeof runCommand` so callers accept a fake. Export
`baseEnv(env = process.env)` → only `PATH`, `HOME`, `LANG` when set.

## 4. `src/sonar.ts` (Web API) and `src/scanner.ts` (analysis)

`type Scope = { branch: string } | { pullRequest: string }`.

`class SonarClient({ host, project, token, fetch = globalThis.fetch, now = () => new Date(), sleep, poll })`. Basic auth, user = token,
empty password. Every non-2xx answer or malformed body throws `SonarError` with method path (no query, no token) and status. Retry
a request at most twice, after `sleep`, on a network error, 429 or 5xx only. Methods (all GET; response shapes measured today):

- `gate(scope): Promise<Gate>` — `api/qualitygates/project_status?projectKey=&branch=|pullRequest=` →
  `{"projectStatus":{"status":"OK","conditions":[{"status":"OK","metricKey":"new_reliability_rating","comparator":"GT","errorThreshold":"1","actualValue":"1"}]}}`.
  Return `{ status: 'OK' | 'ERROR' | 'NONE', failed: Condition[] }`; an unknown status throws.
- `openIssues(scope, { rules? })` — `api/issues/search?componentKeys=&resolved=false&ps=500&p=N&rules=a,b` plus the scope. Body
  `{"paging":{"pageIndex":1,"pageSize":500,"total":8},"issues":[{"key","rule","severity","component":"<project>:src/parser_block.ts","line":80,"textRange":{"startLine":80,"endLine":85},"message","status":"OPEN"}]}`.
  Read all pages; more than 10 000 results throws (the API stops there) instead of silently returning a part. Map to
  `SonarIssue { key, rule, severity, file, startLine, endLine, message }`, `file` = component without the project prefix; `startLine`
  and `endLine` are `undefined` for file-level issues. Sort by file, startLine, key with `compareCodeUnits` for strings.
- `issue(key, scope)` — `api/issues/search?issues=<key>&componentKeys=…` without `resolved`; returns
  `{ issue: SonarIssue, open: boolean, status, resolution? } | undefined`. `open` is false when a `resolution` is present or the
  status is `CLOSED`/`RESOLVED`.
- `task(id)` — `api/ce/task?id=` → `{"task":{"id","status":"SUCCESS","analysisId","submittedAt","executedAt":"2026-12-21T19:15:58+0000"}}`.
  `waitForTask(id)` polls `PENDING`/`IN_PROGRESS` every `poll.intervalSeconds` until `SUCCESS`; `FAILED`/`CANCELED` or
  `poll.timeoutSeconds` elapsed throws.
- `pullRequest(key)` — `api/project_pull_requests/list?project=` →
  `{"pullRequests":[{"key":"2","base":"main","status":{"qualityGateStatus":"OK"},"analysisDate":"…+0000","commit":{"sha":"9dad…"}}]}`; the entry
  or `undefined`.
- `receipt(pullRequest, taskId): Promise<GateReceipt>` — waits for the task, then reads `gate({pullRequest})` and
  `pullRequest(key)`; when the two gate values disagree it throws (never guesses). Returns
  `{ pullRequest, analysisKey, revision, status, fetchedAt, executedAt }` (`analysisKey` = task `analysisId`, `revision` =
  `commit.sha`, dates as ISO-8601 UTC with milliseconds, `fetchedAt` = `now()` taken BEFORE the gate request, so its age is never
  understated). It returns non-OK receipts too; refusing them is the Gatekeeper's job.

`runAnalysis(opts, exec)` in `src/scanner.ts`: `opts = { cwd, host, organization, project, token, scannerBin, timeoutMs, scope }` where
scope is `{ branch }` or `{ pullRequest, branch, base }`. Deletes `<cwd>/.scannerwork/report-task.txt` first (a stale file must never
be read as today's analysis), runs `process.execPath` with `[scannerBin, -Dsonar.host.url=…, -Dsonar.organization=…,
-Dsonar.projectKey=…]`, plus exactly `sonar.pullrequest.key|branch|base` for a pull request and nothing extra for a branch, with
`SONAR_TOKEN` in the environment only. Non-zero exit or timeout throws `SonarError` with the last 20 redacted lines. Then parse
`report-task.txt` (`name=value` lines, values may contain `=`) and return `{ taskId, project, dashboardUrl }`; a `projectKey` other
than the one asked for throws. `defaultScannerBin()` resolves the crew's own `@sonar/scan` binary through
`createRequire(import.meta.url).resolve('@sonar/scan/package.json')` and its `bin` field.

## 5. `src/github.ts`

`class GitHub({ repo, baseBranch, branchPrefix, command, cwd, timeoutMs, exec, env })`. Everything passes `--repo <repo>` or checks the
remote; nothing here can merge (the Gatekeeper module will own the only merge call — do not write a merge function, and do not
mention the command in a comment).

- `assertOrigin()` — `git remote get-url --push --all origin`: at least one URL is `github.com/<repo>` (https or ssh form, optional `.git`)
  and NO url points at a different github.com repository; otherwise throw `GitHubError`. This is what keeps the crew from ever pushing to the upstream project.
- `branchName(issueKey)` → `branchPrefix` + the key lower-cased with characters outside `[a-z0-9-]` replaced by `-`, followed by `-` and
  the first 8 hex digits of SHA-256 of the original key (two keys that differ only in case must not collide).
- `headSha()` — `git rev-parse HEAD`.
- `remoteSha(branch)` — `git ls-remote origin refs/heads/<branch>`; sha or `undefined`.
- `ensurePushed(branch)` — throws unless `branch` starts with `branchPrefix` and is not `baseBranch`; runs `assertOrigin`; when the remote
  branch already equals `headSha()` returns `{ sha, pushed: false }`; else `git push origin HEAD:refs/heads/<branch>` (never forced),
  re-reads the remote and throws if it differs; returns `{ sha, pushed: true }`.
- `findPullRequest(branch)` — `gh pr list --repo … --head <branch> --base <base> --state all --json number,url,state,headRefOid,mergedAt,mergeCommit
  --limit 20`; an OPEN one wins, else a MERGED one, else `undefined` (closed ones are ignored).
- `viewPullRequest(number)` — `gh pr view <n> --repo … --json number,url,state,headRefOid,mergedAt,mergeCommit`.
- `ensurePullRequest({ branch, title, body })` — returns the found one with `created: false`, else `gh pr create --repo … --base … --head …
  --title … --body …`, then finds it again (throws if absent), `created: true`.

`PullRequest = { number, url, state: 'OPEN'|'CLOSED'|'MERGED', headSha, mergedAt?, mergeSha? }`. Validate the JSON; sha = 40 hex.
The gh child gets `baseEnv` plus `GH_TOKEN` when set, and `GH_PROMPT_DISABLED=1`; git children get `GIT_TERMINAL_PROMPT=0`. Do not pass
any other `GIT_*` variable.

## 6. `src/tirion.ts` and `src/tirion-stream.ts` (the Fixer's hands) and `src/cost.ts`

`tirion-stream.ts`: `parseTirionStream(text)` reads `--format jsonl`. Lines measured today (other types are ignored; a line that is not
JSON is counted in `badLines`, never thrown):

```
{"type":"stream_header","data":{"schema_version":1,"session_id":"sess_3e88b830995ddb18","provider":"anthropic","model":"claude-opus-5-5"}}
{"type":"mcp_status","data":{"servers":[{"name":"sonarqube","state":"failed","error":"the server turned down its sign-in (HTTP 401)"}]}}
{"type":"tool_call_completed","data":{"call_id":"toolu_1","tool_name":"shell","status":"Success"}}
{"type":"text_delta","data":"The installed "}
{"type":"session_usage","data":{"cost":{"input_tokens":29254,"output_tokens":75,"cached_input_tokens":14587,"cache_write_input_tokens":14661,"estimated_usd_micros":77746}}}
{"type":"run_outcome","data":{"outcome":{"status":"completed"}}}
```

Return `{ sessionId?, model?, outcome?, usage?, tools: { calls, errors }, mcp: Record<name, state>, finalText, badLines }`. The last
`session_usage` wins (it is cumulative). A tool status other than `Success` counts as an error.

`tirion.ts`:

- `class TirionFixer({ config, tirionHome, env, secrets: { modelKey, sonarToken }, journal, runner?, now? })`,
  `run({ label, brief, worktree, relativeWorktree }): Promise<TirionResult>`.
- Runs `CommandSubagentRunner` with `createShellSubagentProfile` (id `tirion-fixer`, runtime `code-agent`) and
  `new LocalSandbox({ mode: 'local', root: worktree, inheritEnv: false })`, exactly as ADR 0003 says: `stdin: ''`, `traceValueFree: true`,
  parent agent id `fixer`. Look the types up in `node_modules/@future-agi/omega-core/dist/*.d.ts`. `runner` is injectable: a structural
  type with the one `run` method, so tests never start a process.
- Arguments: `--prompt <brief> --cd <worktree> --format jsonl --timeout <s> --prompt-permission-mode fail-on-ask
  --build-provider-profile <provider> --build-base-model <model>`. Env: `baseEnv` + `TIRION_HOME` + the model key under
  `models.tirion.keyEnv` + the SonarQube token under `sonar.tokenEnv`; nothing else. Process timeout = `timeoutSeconds + killGraceSeconds`.
- Before each attempt journal `tirion.started` `{ label, attempt, worktree: relativeWorktree }`; after it `tirion.finished`
  `{ label, attempt, sessionId, model, exitCode, outcome, usage, costUsdMicros, toolCalls, toolErrors, sonarqube, durationMs, briefSha256 }`
  (missing values are `null`). `actor` = `fixer`. Never journal the brief, the final text, stdout or stderr. `sonarqube` is the MCP state
  string for `sonar.mcp.name`, or `not reported`.
- Success (`ok: true`) needs ALL of: exit code 0, not timed out or cancelled, outcome `completed`, a session id. ADR 0002: a zero exit code
  alone is no proof. Tool errors do not fail a run by themselves; they are reported in the result.
- An exit code in `tirion.retryExitCodes` is run again exactly once, in total two attempts. Everything else that is not a success (1, 143, 124, …)
  returns `{ ok: false, needsYou: true, reason }` with a short reason such as `tirion exited 143` or `tirion did not finish (outcome failed)`.
  The reason never contains stdout/stderr. If the runner itself throws, `tirion.finished` is still journalled (exitCode `null`) and the
  result is `ok: false`.
- `TirionResult = { ok, needsYou, reason?, sessionId?, attempts, costUsdMicros, toolErrors, sonarqube, finalText }` where
  `costUsdMicros` adds up all attempts.
- `mcpAddArgs(config)` → the argument list of ADR 0008 (`mcp add <name> --user --transport http --url … --bearer-token-env-var <tokenEnv>
  --http-header SONARQUBE_ORG=<org> --http-header SONARQUBE_READ_ONLY=true --permission-default allow`), and
  `checkMcp({ config, tirionHome, env, sonarToken, exec })` → runs `tirion mcp test <name>`; `{ ok, exitCode }`.

`cost.ts`, computed from journal entries only, so there is a single source of truth:

- `costSummary(entries)` → `{ totalUsdMicros, runs, unaccountedRuns, byLabel: Record<label, usdMicros> }`. It sums every entry whose event ends in
  `.finished` and that has an integer `data.costUsdMicros`. `unaccountedRuns` = `tirion.started` entries without a matching
  `tirion.finished` (same label + attempt, matched in order; a SIGKILL leaves these) plus finished entries whose cost is `null`. They must be visible, never counted as free.
- `budgetLeft(entries, night, label?)` → `{ nightUsd, taskUsd?, exhausted }` against `maxUsd` / `maxUsdPerTask`. Each unaccounted run is charged as
  `maxUsdPerTask` (the honest upper bound).

## 7. Tests (vitest; no network, no real `gh`, `tirion`, scanner or push)

`test/secrets.test.ts`, `exec.test.ts` (real short `process.execPath -e` children: exit code, redaction, a timeout that also kills a grandchild,
env not inherited), `sonar.test.ts` (fake fetch), `scanner.test.ts` (fake exec writing `report-task.txt`), `github.test.ts` (fake exec for `gh`;
real `git` in a temporary folder with a local bare remote is welcome for push tests — then clear every `GIT_*` variable from the child
environment, and let the test inject the origin check's URL answer through the fake exec), `tirion.test.ts`, `tirion-stream.test.ts`,
`cost.test.ts`; extend `config.test.ts` with bad values of each new field. Must be covered:

- the token appears in no thrown message, argument list or journal line (assert over all recorded calls);
- paging over two pages; >10 000 throws; 5xx retried then succeeds; 401 not retried; task FAILED; poll timeout with a fake clock;
- `receipt`: disagreement throws, ERROR is returned as ERROR, `fetchedAt` precedes the gate request;
- a stale `report-task.txt` is not reused when the scanner writes none; wrong `projectKey` throws;
- `assertOrigin` refuses an upstream URL, including as a second push URL; `ensurePushed` refuses the base branch and a branch without the prefix, and
  does not push when the remote already matches; `ensurePullRequest` called twice creates once;
- Tirion: 0+completed → ok; 0 without `run_outcome` → not ok; 75 then 0 → two attempts, costs added; 75 twice → stops at two; 143 → one attempt,
  needs you; runner throws → journalled; the journal chain still verifies;
- cost: a started run without a finish is unaccounted and charged; budget exhausted.

Use temporary folders from `mkdtempSync(os.tmpdir())` and remove them. No test may lock an operator's value from the shipped config file;
build fixtures from a copy.

## Done when

`npx tsc --noEmit` clean and `npx vitest run` green, ≥ 90 % line coverage on the new files. Report the final lines and anything in this brief you
could not follow.
