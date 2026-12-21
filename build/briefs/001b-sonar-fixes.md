# Brief 001b — fix what SonarQube found on pull request 1, and make the push script analyse correctly

Follow-up to brief 001 (already in this checkout: `src/config.ts`, `src/journal.ts`, `src/i18n.ts`, `scripts/push.sh`, tests).
This headless run has NO network: do not run `npm install`, `npx` downloads, `git push`, `gh` or the SonarQube scanner. All
packages are installed. Do not commit. Touch only the files named below.

## 1. SonarQube issues on pull request 1 (quality gate failed: reliability rating on new code)

- `typescript:S2871` at `src/i18n.ts` line 58 and `src/journal.ts` line 69: "Provide a compare function … to reliably sort
  elements alphabetically."
- Fix both with an explicit comparator. In `src/journal.ts` the order feeds `canonicalJson`, and so every journal hash: it must
  be the same on every machine. **Do not use `localeCompare`** (its result depends on the runtime locale and ICU data, which
  would make hashes machine-dependent). Use a code-unit comparator, e.g. export
  `compareCodeUnits(a: string, b: string): number` from `src/journal.ts` (`a < b ? -1 : a > b ? 1 : 0`) and use it in both
  files. Add a short comment saying why. Existing hashes do not change (this is the same order as the default sort); add a test
  that pins `canonicalJson({ b: 1, a: 2, B: 3, "é": 4 })` to `{"B":3,"a":2,"b":1,"é":4}`.

## 2. A test that breaks whenever the shipped config is filled in

`test/config.test.ts` → `assertReadyForNight` → "names every missing field" runs against the shipped
`lamplighter.config.json`, so it fails as soon as `sonar.organization` or the target project are set (which the next steps do).
Make it use its own fixture: a copy of the shipped config with `target.sonarProject`, `sonar.organization` and `rules.allow`
emptied explicitly. Keep the other ready/not-ready tests. No test may assert a value that an operator is expected to change in
`lamplighter.config.json` (repo name, organization, project key, rule lists, limits, model names); assert shape and behaviour.

Then set `"organization": "aimanmalib"` in `lamplighter.config.json` (the SonarQube Cloud organization now exists).

## 3. `scripts/push.sh`

- The `@sonar/scan` package (now a dev dependency) installs the binary `sonar-scanner-npm`, not `sonar`. Use
  `npx --no-install sonar-scanner-npm`; update the "unavailable" check to look for `node_modules/.bin/sonar-scanner-npm`.
- Run `npm run coverage` before the scanner so `coverage/lcov.info` is fresh for the pushed commit (skip with exit 3 and a
  reason if it fails: a red suite must not be analysed as if it were the pushed state).
- On the free SonarQube Cloud plan only the main branch and pull requests targeting it are analysed. So:
  - current branch equals the configured base branch (`target.baseBranch` is for the target repo; for the crew use the value of
    `git symbolic-ref --short refs/remotes/origin/HEAD` without the `origin/` prefix, falling back to `main`) → plain analysis,
    no branch parameter;
  - otherwise look up the open pull request for the branch with
    `gh pr view --json number,baseRefName,headRefName -q '.number,.baseRefName'`; found → pull request analysis with
    `-Dsonar.pullrequest.key=<number> -Dsonar.pullrequest.branch=<branch> -Dsonar.pullrequest.base=<baseRefName>`;
  - no open pull request → skip with exit 3 (`no open pull request for <branch>; open one, then push again`).
- Keep: the token is loaded only from the environment or the secrets file, never printed, never on a command line.
- Keep the script short and readable; put the branch/pull-request decision in a function. Add `scripts/push.sh` behaviour
  tests only if they need no network (you may stub `git`, `gh`, `npm` and `npx` with small scripts on a temporary `PATH` in a
  vitest test, `test/push.test.ts`, and assert the scanner arguments for: main branch, branch with open PR, branch without PR,
  missing token → exit 3). Clean up temporary folders. Tests must not depend on the real repository's remotes or branches.

## Done when

`npx tsc --noEmit` clean; `npx vitest run --coverage` green (all files), line coverage of `src/` still ≥ 90 %. Report the
commands and their final lines. Do not run `npm run build` (not needed for this brief). Do not commit.
