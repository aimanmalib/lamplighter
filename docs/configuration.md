# Configuration

Every value that may change lives in [`lamplighter.config.json`](../lamplighter.config.json) and is checked against [`lamplighter.config.schema.json`](../lamplighter.config.schema.json) before anything runs. The code holds no limits, rules, models or paths of its own.

- Another file: set `LAMPLIGHTER_CONFIG`. Another state folder: set `LAMPLIGHTER_STATE`.
- Secrets are never in this file. `sonar.tokenEnv` and `models.tirion.keyEnv` hold the *names* of two environment variables.
- `scripts/clock-out.sh` copies the file into the night's folder before the first start, so an edit does not change a running night.
- The texts of the morning report are in [`locales/`](../locales), one file per language with the same keys.

`test/docs.test.ts` fails when a field is missing here or a value differs from the shipped file.

## `target`

The open-source repository the crew works on.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `target.repo` | `"aimanmalib/lamplighter-markdown-it"` | GitHub repository as owner/name. |
| `target.sonarProject` | `"aimanmalib_lamplighter-markdown-it"` | SonarQube project key of the target. May stay empty until the SonarQube project exists. |
| `target.baseBranch` | `"master"` | Branch fixes are based on and merged into. |
| `target.install` | `"npm ci"` | Shell command that installs the target's dependencies. |
| `target.test` | `"npm test"` | Shell command that runs the target's test suite. |
| `target.coverage` | `"npm run coverage"` | Shell command that runs the tests with coverage. |
| `target.commandTimeoutSeconds` | `600` | Seconds one install, test or coverage command in the workspace may take before it is killed. |
| `target.sources` | `["src/"]` | Repository-relative path prefixes a fix may touch. |
| `target.lcov` | `"coverage/lcov.info"` | Repository-relative lcov file the coverage commands write. |
| `target.pinFile` | `"test/markdown-it/lamplighter-{slug}.test.mjs"` | Repository-relative path of the pin test of one issue; {slug} is replaced by the issue's slug. |
| `target.pinTest` | `"node --test {pinFile}"` | Shell command that runs only the pin test; {pinFile} is replaced by the pin file. |
| `target.pinCoverage` | `"npx --no-install c8 --include 'src/**' -r lcov node --test --test-reporter=dot {pinFile}"` | Shell command that runs only the pin test with coverage into target.lcov; {pinFile} is replaced by the pin file. |

## `sonar`

SonarQube server settings.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `sonar.host` | `"https://sonarcloud.io"` | Base https:// URL of the SonarQube server. |
| `sonar.organization` | `"aimanmalib"` | SonarQube organization key. May stay empty until the SonarQube project exists. |
| `sonar.tokenEnv` | `"SONAR_TOKEN"` | Name of the environment variable that holds the SonarQube token (never the token itself). |
| `sonar.gate` | `"default (do not change)"` | Quality gate the fixes must pass; informational, the gate itself is managed on the server. |
| `sonar.scanTimeoutSeconds` | `600` | Seconds one scanner run may take before it is killed. |
| `sonar.requestTimeoutSeconds` | `30` | Seconds one SonarQube Web API request may take, body included, before it is aborted and counted as a network error. |
| `sonar.poll.intervalSeconds` | `3` | Seconds between two task status reads. |
| `sonar.poll.timeoutSeconds` | `300` | Seconds after which a task that has not finished counts as failed. |
| `sonar.mcp.name` | `"sonarqube"` | Name the server is registered under in Tirion. |
| `sonar.mcp.url` | `"https://api.sonarcloud.io/mcp"` | https:// URL of the MCP server. |
| `sonar.mcp.readOnly` | `true` | Always true: the Fixer never gets a tool that can change an issue's status. |

## `github`

How the crew talks to GitHub (pushes and pull requests on target.repo only).

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `github.command` | `"gh"` | GitHub CLI program, looked up on PATH. |
| `github.branchPrefix` | `"lamplighter/"` | Prefix of every branch the crew pushes, ending in '/'. Never claude/ or dependabot/. |
| `github.timeoutSeconds` | `120` | Seconds one git or gh command may take. |
| `github.committer.name` | `"Lamplighter"` | Commit author and committer name. |
| `github.committer.email` | `"crew@lamplighter.invalid"` | Commit author and committer e-mail address. |

## `tirion`

How the Fixer runs Tirion headless (ADR 0002, 0003).

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `tirion.command` | `"tirion"` | Tirion program, looked up on PATH. |
| `tirion.timeoutSeconds` | `900` | Seconds passed to tirion --timeout. |
| `tirion.killGraceSeconds` | `30` | Extra seconds before the process is killed when Tirion does not stop by itself. |
| `tirion.permissionMode` | `"fail-on-ask"` | Always fail-on-ask: a headless run never waits for an approval. |
| `tirion.retryExitCodes` | `[75]` | Exit codes after which a Tirion run is tried once more. |

## `night`

Budget and time window of one night run.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `night.minHours` | `6` | Minimum hours a night run lasts (must be <= maxHours). |
| `night.maxHours` | `12` | Maximum hours a night run lasts. |
| `night.until` | `"08:00+08:00"` | Local wall-clock time with UTC offset (HH:MM+HH:MM) by which the run stops. |
| `night.maxTasks` | `60` | Maximum number of issues attempted per night. |
| `night.maxUsd` | `100` | Maximum model spend per night in US dollars. |
| `night.maxUsdPerTask` | `4` | Maximum model spend per issue in US dollars. |
| `night.stepAttempts` | `2` | Failures of one step after which the issue goes to Needs you. |
| `night.maxConsecutiveFailures` | `3` | Failed issues in a row after which the night run pauses. |
| `night.retryDelaySeconds` | `60` | Seconds to wait before a failed step or a failed scan is tried again. |
| `night.pauseSeconds` | `900` | Seconds the night run pauses after maxConsecutiveFailures failed issues in a row. |
| `night.rescanSeconds` | `1800` | Seconds between scans while the queue is empty and minHours have not passed. |

## `rules`

SonarQube rules the crew may or may not fix.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `rules.allow` | 18 entries, see the file | Rule keys (repo:key) the crew may fix. The night run needs at least one. |
| `rules.deny` | 12 entries, see the file | Rule keys (repo:key) the crew must never touch. |

## `limits`

Size and retry limits per fix.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `limits.maxChangedLines` | `40` | Maximum changed lines in one fix. |
| `limits.maxChangedFiles` | `2` | Maximum changed files in one fix. |
| `limits.testRuns` | `2` | How many times the test suite runs to rule out flakiness. |
| `limits.pinAttempts` | `2` | Attempts at writing the pin test. |
| `limits.fixAttempts` | `2` | Attempts at writing the fix. |
| `limits.maxPinLines` | `120` | Maximum lines of one pin test file. |
| `limits.maxBriefWords` | `150` | Maximum words of the Planner's brief for one issue. |
| `limits.excerptLines` | `40` | Lines of source around the issue shown to the Fixer. |
| `limits.feedbackLines` | `40` | Last lines of a failed command's output passed back to the Fixer. |
| `limits.suiteReruns` | `3` | How often a red test suite is run again on the same commit before the fix is refused; a green repeat is journalled as flaky. |
| `limits.maxReceiptAgeSeconds` | `60` | Maximum age in seconds of the gate receipt the Gatekeeper merges on; it is read again when older. |
| `limits.maxNarrativeWords` | `120` | Maximum words of the Reporter's opening summary in the morning report. |

## `models`

Models used by each role.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `models.tirion.provider` | `"anthropic"` | Model provider name. |
| `models.tirion.model` | `"claude-opus-5-5"` | Model identifier at the provider. |
| `models.tirion.keyEnv` | `"ANTHROPIC_API_KEY"` | Name of the environment variable that holds the provider key (never the key itself). |
| `models.planner` | `"anthropic:claude-opus-5-5"` | Planner model as provider:model. |
| `models.reporter` | `"anthropic:claude-opus-5-5"` | Morning reporter model as provider:model. |

## `drills`

Crash drills: the run pulls its own plug to prove it resumes.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `drills.enabled` | `true` | Whether drills run during the night. |
| `drills.count` | `3` | Number of drills per night. |
| `drills.seed` | `22` | Seed for choosing drill moments reproducibly. |
| `drills.waitForStepSeconds` | `600` | How long a due drill waits for a step to be in progress before it pulls the plug anyway, in seconds. |
| `drills.minStepSeconds` | `5` | How long that step must have been running before the drill pulls the plug, in seconds. |

## `plug`

npm run plug: a rehearsal night, offline and without a token, whose plug is pulled from outside.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `plug.stepMs` | `400` | Milliseconds each step of the rehearsal crew waits before it lands its side effect. |
| `plug.step` | `4` | The step (1 to 6) in which the plug is pulled first; --step overrides it. |

## `ledger`

npm run ledger: how much of src/ Tirion wrote, from git blame.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `ledger.minTirionShare` | `0.8` | Lowest share (0 to 1) of the lines below src/ written in Tirion sessions for the ledger to pass. |

## `supervisor`

scripts/clock-out.sh: how the supervisor starts a night, keeps the crew alive and gives up.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `supervisor.restartDelaySeconds` | `5` | Seconds before an ended crew or drill process is started again. |
| `supervisor.readyAttempts` | `5` | How often npm ci and lamplighter ready are tried before the night fails. |
| `supervisor.readyDelaySeconds` | `60` | Seconds between two attempts of npm ci or lamplighter ready. |
| `supervisor.quickFailureSeconds` | `30` | A crew run that ends by an exit code sooner than this many seconds after its start is a quick failure. |
| `supervisor.quickFailures` | `5` | Quick failures in a row after which the supervisor waits quickFailureDelaySeconds instead of restartDelaySeconds. |
| `supervisor.quickFailureDelaySeconds` | `60` | Seconds before the next crew start after quickFailures quick failures in a row. |
| `supervisor.graceMinutes` | `60` | Minutes after night.maxHours, counted from the first crew start, after which the supervisor ends the crew and gives up. |

## `paths`

Relative paths, resolved against the working directory.

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `paths.state` | `"state"` | Folder for runtime state (overridden by LAMPLIGHTER_STATE). |
| `paths.secretsFile` | `"state/secrets.env"` | Env file with secrets such as the SonarQube token. |
| `paths.runs` | `"runs"` | Folder where run journals are written. |
| `paths.workspace` | `"workspace"` | Folder of the target's clone, relative to the state folder. |

## Other fields

| Field | Shipped value | Meaning |
| --- | --- | --- |
| `stopFile` | `"state/STOP"` | Relative path of a file whose presence stops the night run. |
| `locale` | `"en"` | Language of the morning report. |
| `timeZone` | `"Asia/Kuala_Lumpur"` | IANA time zone for human-readable times. |
