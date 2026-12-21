# Build ledger

Lamplighter's own code is written by Tirion. Each module starts as a brief in `build/briefs/`, Tirion runs it headless, and
the raw result is kept in `build/tirion/`. Commits whose code came from a Tirion session carry a `Tirion-Session:` trailer.
Anything a person or another tool changed by hand is listed here as `manual`, so the split stays honest.

| Brief | Tirion session | Outcome | Manual work |
|---|---|---|---|
| [001 skeleton, config, journal, locales](../build/briefs/001-core-config-journal.md) | `sess_1cbec53d6cf9d6f5` | Wrote all 17 files of the brief (26 tool calls, 0 tool errors). The run then stopped at an approval prompt for `npm run build`, which headless mode treats as destructive; the build was then run outside Tirion and passed. | `manual`: `npm install` from the `package.json` Tirion wrote (produces `package-lock.json`), because headless runs have no network unless it is opened for every command. `manual`: ran the brief's final checks (`tsc --noEmit`, `vitest run --coverage`, `npm run build`). |
| [001b fixes from SonarQube on pull request 1](../build/briefs/001b-sonar-fixes.md) | `sess_062eb048aaf11f81` | Completed (8 tool calls, 0 errors). Fixed both `typescript:S2871` issues with a code-unit comparator (not `localeCompare`, which would make journal hashes depend on the machine's locale), made the not-ready config test use its own fixture, and taught `scripts/push.sh` the scanner's real binary name and the free plan's pull request parameters. | `manual`: added `@sonar/scan` and `sonar-project.properties` before the first analysis; ignored the scanner's `.scannerwork/` work folder. |
| [001c journal `prev` check pinned by tests](../build/briefs/001c-journal-prev-test.md) | `sess_a5f6050482a3bb77` | Added three tests to `test/journal.test.ts` with self-consistent lines (hash recomputed) whose `prev` is wrong: a middle line, the first line, and a line spliced in from another run; the first also checks that `Journal.open` refuses the file. Before, deleting the `prev` check in `checkLine` left the suite green, because the only `prev` test kept a stale hash. Tirion wrote the tests, then stopped at an approval prompt for its own mutation check. | `manual`: ran `tsc --noEmit` and `vitest run test/journal.test.ts` (33 passed), then the mutation check by hand: with the `prev` line removed from `src/journal.ts`, the three new tests fail (3 failed, 30 passed); the line was restored. |
| Target selection ([ADR 0005](decisions/0005-target-selection.md)) | none | Configuration only, no code. | `manual`: filled `target` and `rules` in `lamplighter.config.json` from the measured target (repository, SonarQube project, base branch `master`, test and coverage commands, allow and deny rule lists); checked with `loadConfig` + `assertReadyForNight` and the config tests (31 passed). |
| [002 SonarQube, GitHub and Tirion clients](../build/briefs/002-sonar-github-tirion.md) | `sess_52186908408201b8` | Completed (48 tool calls, 0 errors, USD 2.54 by Tirion's own estimate). Wrote nine source files and eight test files plus a test helper, and extended the config and its schema. | `manual`: installed `@future-agi/omega-core` 1.9.0. `manual`: type check, all tests, and live read-only checks of each client against SonarQube, GitHub and Tirion. |
| [002b fixes from SonarQube and review](../build/briefs/002b-sonar-fixes.md) | `sess_9e363bb11d49c110` | Completed (22 tool calls, 0 errors, USD 0.93). Closed the seven issues SonarQube listed on pull request 3 and the six oldest on main; added a request time limit and refused a partial issue list. | `manual`: type check and all tests. |
| [002c a timeout must end `runCommand`](../build/briefs/002c-exec-timeout.md) | `sess_f1dfdfbf62ec90f0` | Wrote the fix and two tests that do not race the clock, and saw the new test fail without the fix. The run then stopped at an approval prompt, so its result says `failed` (6 tool calls, 0 errors, USD 0.22). | `manual`: confirmed the fix was back in place, ran the new test against the old `src/exec.ts` (fails) and all tests on the new one (pass). No code edited by hand. |
| [002d last SonarQube finding](../build/briefs/002d-open-issues-complexity.md) | `sess_5a60be66fe75822e` | Completed (5 tool calls, 0 errors, USD 0.12). | none |

Earlier attempts at brief 001 stopped before writing code, each on a permission prompt: `sess_d3b210ad9e143583` (network for
`npm install`, then the resume replayed the same pending prompt) and `sess_d13425d2b03ba012` (same). Their results are kept as
`build/tirion/001-*.attempt*.json`.

The raw result of brief 002 is one 95 kB line, over this repository's file size limit, so it is stored in two files:
`002-sonar-github-tirion.json`, and `002-sonar-github-tirion.session-requests.json`, which holds its
`usage.session.provider_requests` list. Nothing was dropped. This command puts the original back together, and its SHA-256 is
`c8352a916ff782746b654fb05c0d5441ab8df75e95fb5c6e4270155f8759f056`, the same as the file first committed in `c206b7f`:

```sh
node -e 'const r=f=>JSON.parse(fs.readFileSync("build/tirion/002-sonar-github-tirion"+f));const d=r(".json");d.usage.session.provider_requests=r(".session-requests.json");console.log(JSON.stringify(d))' | sha256sum
```
