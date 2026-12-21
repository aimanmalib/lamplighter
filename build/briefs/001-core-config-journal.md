# Brief 001 — project skeleton, `config`, `journal`, locales

You are building the first module of **Lamplighter**, a crew of agents that works overnight on one open-source repository,
fixes small SonarQube issues and only merges fixes that carry a pin test, a passing SonarQube quality gate and a hash-chained
log. This brief covers only the skeleton, configuration and the run journal. Do not build agents, workflows, SonarQube or
GitHub clients yet — later briefs do that.

Work in the current directory (a git checkout that already has `README.md`, `LICENSE`, `docs/`). Do **not** commit; do not
push; do not touch `README.md`, `LICENSE`, `docs/` or `build/`. Do not create files outside this directory.

## Hard rules

- Node 22, ESM, TypeScript `strict`. `"type": "module"`, `"engines": { "node": ">=22 <23" }`, `.nvmrc` containing `22`.
- Every source file ≤ 400 lines. English only in code, comments and `locales/en.json`; `locales/ms.json` is Malay.
- Runtime dependencies: `ajv` (JSON Schema 2020-12 via `ajv/dist/2020.js`) only. Dev dependencies: `typescript`, `vitest`,
  `@vitest/coverage-v8`, `@types/node`. Nothing else, and **never anything from the `@omega` scope**.
- No absolute host paths, user names or machine names anywhere in tracked files.
- Values that may change live in `lamplighter.config.json`; code reads them and does not hard-code them.

## Files to create

1. `package.json` — name `lamplighter`, version `0.1.0`, `private: true`, licence `Apache-2.0`. Scripts:
   - `build`: `tsc -p tsconfig.build.json`
   - `typecheck`: `tsc --noEmit`
   - `test`: `vitest run`
   - `coverage`: `vitest run --coverage`
   - `push`: `bash scripts/push.sh`
   Run `npm install` so that `package-lock.json` exists.
2. `tsconfig.json` (strict, `module`/`moduleResolution` `NodeNext`, `target` `ES2023`, includes `src` and `test`,
   `noEmit` not set here), `tsconfig.build.json` (extends it, `rootDir` `src`, `outDir` `dist`, excludes `test`).
   Imports between source files use the `.js` suffix.
3. `vitest.config.ts` — tests in `test/**/*.test.ts`; coverage provider `v8`, reporters `text-summary` and `lcov`, output
   folder `coverage`, include `src/**`.
4. `.nvmrc`, `.editorconfig` (2 spaces, LF, final newline), `.gitattributes` (`* text=auto eol=lf`).
5. `lamplighter.config.json` and `lamplighter.config.schema.json` (JSON Schema draft 2020-12, `additionalProperties: false`
   at every object level, every field `required`, each field has a `description`). The config, with these initial values:

```json
{
  "$schema": "./lamplighter.config.schema.json",
  "target": { "repo": "aimanmalib/lamplighter-target", "sonarProject": "", "baseBranch": "main",
              "install": "npm ci", "test": "npm test", "coverage": "npm run coverage" },
  "sonar": { "host": "https://sonarcloud.io", "organization": "", "tokenEnv": "SONAR_TOKEN", "gate": "default (do not change)" },
  "night": { "minHours": 6, "maxHours": 12, "until": "08:00+08:00", "maxTasks": 60, "maxUsd": 100, "maxUsdPerTask": 4 },
  "rules": { "allow": [], "deny": [] },
  "limits": { "maxChangedLines": 40, "maxChangedFiles": 2, "testRuns": 2, "pinAttempts": 2, "fixAttempts": 2 },
  "models": { "tirion": { "provider": "anthropic", "model": "claude-opus-5-5" },
              "planner": "anthropic:claude-opus-5-5", "reporter": "anthropic:claude-opus-5-5" },
  "drills": { "enabled": true, "count": 3, "seed": 22 },
  "paths": { "state": "state", "secretsFile": "state/secrets.env", "runs": "runs" },
  "stopFile": "state/STOP",
  "locale": "en",
  "timeZone": "Asia/Kuala_Lumpur"
}
```

   Schema constraints: numbers are positive (`minHours` ≤ `maxHours` is checked in code, not the schema); `night.until` matches
   `^\d{2}:\d{2}[+-]\d{2}:\d{2}$`; `models.planner`/`reporter` match `^[a-z0-9-]+:[A-Za-z0-9._-]+$`; `locale` is `en` or `ms`;
   `target.repo` matches `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`; `sonar.host` is an `https://` URL; `rules.allow`/`deny` are arrays
   of unique SonarQube rule keys matching `^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$`; `paths.*` and `stopFile` are **relative** paths
   (pattern rejects a leading `/`, a leading `~` and any `..` segment). `sonarProject` and `organization` may be empty strings
   until the SonarQube project exists.

6. `src/config.ts`
   - `export interface LamplighterConfig` matching the schema exactly.
   - `loadConfig(file?: string): LamplighterConfig` — path from argument, else env `LAMPLIGHTER_CONFIG`, else
     `lamplighter.config.json` in the current working directory. Parse, validate with Ajv 2020 (`allErrors: true`), check
     `minHours <= maxHours`, return a deep-frozen object. Any failure throws `ConfigError` whose message lists every problem as
     `<json pointer>: <message>` lines (no stack noise). The `$schema` key is allowed.
   - `assertReadyForNight(cfg)` — throws `ConfigError` listing every empty field the night run needs
     (`target.sonarProject`, `sonar.organization`, at least one `rules.allow`).
   - `stateRoot(cfg)` — env `LAMPLIGHTER_STATE` if set, else `cfg.paths.state`; resolved against the current working directory.
7. `src/journal.ts` — the run journal (`run.jsonl` + `run.log`). Requirements:
   - Each `run.jsonl` line is one JSON object with exactly these keys, in this order: `t` (ISO-8601 UTC with milliseconds),
     `seq` (0-based integer, +1 per line), `actor` (string), `event` (string), `data` (JSON object), `prev` (hash of the previous
     line; 64 zeros for the first line), `hash`.
   - `hash` = lowercase hex SHA-256 of the UTF-8 canonical JSON of `{t, seq, actor, event, data, prev}`. Canonical JSON = keys
     sorted recursively, no whitespace. Export `canonicalJson(value)` and `lineHash(entry)`.
   - `class Journal`: `static open(dir: string, opts?: { now?: () => Date; timeZone?: string }): Journal` creates the folder if
     needed and replays the existing `run.jsonl` (verifying the chain; a broken chain throws `JournalError` naming the bad
     `seq`). If the file ends with a partial line (no trailing newline, does not parse) — what a SIGKILL during a write leaves —
     move that fragment to `run.jsonl.torn` (append), truncate `run.jsonl` to the last complete line, and then append an event
     `journal.recovered` with `{ tornBytes }`. `append(actor, event, data)` writes one line with `fs.appendFileSync` and
     `fsyncSync` before returning the entry. `entries()` returns a copy of all entries; `head()` returns the last hash.
   - **Relative paths only:** before writing, `append` rejects (throws `JournalError`) any string anywhere inside `data` that
     looks like an absolute host path: matches `^(/|~/|[A-Za-z]:\\)` or contains `/home/` or `/Users/`. Export the check as
     `findAbsolutePath(value): string | undefined`. URLs (`https://…`) are allowed. Callers convert paths with the exported
     helper `toRelative(root, p)` which returns a POSIX relative path and throws if `p` is outside `root`.
   - `run.log`: `logLine(actor, message)` appends a human line `HH:MM actor: message` (24 h clock in `opts.timeZone`, default
     `UTC`) and fsyncs. The message gets the same absolute-path check.
   - **Idempotent side effects** (every Tirion run, push, PR, analysis and merge will go through this):
     - `effectKey(issueKey, baseSha, step)` → `${issueKey}@${baseSha}#${step}`.
     - `effectState(key)` → `{ state: 'none' } | { state: 'started', startedSeq } | { state: 'done', result }` from the
       `effect.started` / `effect.done` events in the journal.
     - `async once<T>(actor, key, { act, reconcile }): Promise<{ result: T; repeated: false; reused: boolean }>` —
       `done` → return the recorded result without calling anything (`reused: true`). `started` (crashed mid-effect) → call
       `reconcile()` first: if it returns a value the effect really happened, record `effect.done` with `{ key, result,
       reconciled: true }` and return it (`reused: true`); if it returns `undefined`, call `act()`. `none` → append
       `effect.started` `{ key }`, call `act()`, append `effect.done` `{ key, result }`. If `act` throws, append `effect.failed`
       `{ key, error: message }` and rethrow; a later `once` with the same key then calls `reconcile()` before acting again.
       Results must be JSON-serialisable.
   - `export function verifyChain(file): { ok: boolean; lines: number; rootHash: string; firstBadSeq?: number; reason?: string }`
     — read-only check used by `npm run verify` later: every line parses, keys exact and ordered, `seq` contiguous, `prev`
     links, `hash` recomputes. `rootHash` = hash of the last line.
8. `src/i18n.ts` — `loadLocale(locale: 'en'|'ms', dir?)` reads `locales/<locale>.json` (default dir = `locales` next to the
   package root, found relative to this module with `import.meta.url`, so it works from `src/` and `dist/`); `t(key, vars?)`
   looks up dotted keys and replaces `{name}` placeholders; a missing key throws. `localeKeys(obj)` returns the sorted set of
   dotted leaf keys.
9. `locales/en.json` and `locales/ms.json` — **identical key sets**. Start with the morning-report strings the later reporter
   will need: `report.title` ("Morning report — {night}"), `report.sections.merged`, `report.sections.reverted`,
   `report.sections.skipped`, `report.sections.needsYou`, `report.sections.drills`, `report.sections.issues`,
   `report.sections.cost`, `report.sections.hours`, `report.rootHash` ("Journal root hash: {hash}"),
   `report.drill.line` ("Drill {n}: plug pulled at {time}, resumed from step {step} of 6, {repeated} repeated"),
   `config.error.title`, `config.error.notReady`. Malay text must be natural Malay, not word-for-word.
10. `scripts/push.sh` (bash, `set -euo pipefail`): `git push "$@"`, then run a SonarQube analysis of the current branch with
    `npx --no-install sonar` only if the token variable named by `sonar.tokenEnv` is set (load it from `paths.secretsFile` if that
    file exists, without printing it) **and** `sonar.organization` is set **and** a `sonar-project.properties` file exists in the repository root (it names the
    project key; it is added once the SonarQube project exists). Read config
    values with a short `node -e` snippet. If the token, the organization or the properties file is missing, print
    `push: pushed; SonarQube analysis skipped (<reason>)` to stderr and exit 3 so nobody mistakes it for an analysed push. Do not
    add `@sonar/scan` to dependencies yet (a later brief does, once the SonarQube project exists); the script must say so if
    `npx --no-install sonar` is unavailable.
11. `.gitignore` already exists — append only `/coverage/` and `/dist/` if they are missing; keep everything else.

## Tests (vitest, `test/`) — all must pass with `npx vitest run`; coverage of `src/` ≥ 90 % lines

- `test/config.test.ts`: the shipped `lamplighter.config.json` loads; result is frozen; each schema rule above rejects a bad
  value (table-driven, at least: absolute `paths.state`, `..` in `stopFile`, bad `night.until`, bad model string, unknown key,
  locale `fr`, `minHours > maxHours`); the error message lists every problem; `LAMPLIGHTER_CONFIG` is honoured;
  `assertReadyForNight` names all missing fields; `stateRoot` honours `LAMPLIGHTER_STATE`. Write configs to a temporary folder
  made with `fs.mkdtempSync(os.tmpdir())` and remove it in `afterEach`.
- `test/journal.test.ts`: chain of 3 entries verifies and `rootHash` = last hash; tampering with `data` in line 2 →
  `firstBadSeq` 1; deleting a line → not ok; reopen continues `seq` and `prev`; a torn last line is recovered (fragment in
  `run.jsonl.torn`, `journal.recovered` appended, chain still verifies); absolute path in `data` (nested, in an array) throws and
  writes nothing; `https://` URL allowed; `toRelative` works and rejects outside paths; `logLine` format with a fixed `now`
  and `timeZone` `Asia/Kuala_Lumpur` (e.g. 2026-12-22T19:12:00Z → `03:12 drill: plug pulled`); `once`: none → act once;
  second call reuses without calling act; started-without-done (simulate a crash by appending `effect.started` only, then
  reopening) with reconcile returning a value → act not called, `reconciled: true` recorded; reconcile returning `undefined`
  → act called exactly once; act throwing → `effect.failed` then a retry calls reconcile. Count calls with spies and assert the
  total number of `act` invocations across a simulated crash/restart is exactly 1.
- `test/i18n.test.ts`: `en` and `ms` have identical key sets; `t` substitutes placeholders; missing key throws.

## Done when

`npm install` done, `npx tsc --noEmit` clean, `npx vitest run --coverage` green with ≥ 90 % line coverage on `src/`,
`npm run build` produces `dist/`. Report the commands you ran and their final lines. Do not commit.
