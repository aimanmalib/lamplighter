# Build ledger

Lamplighter's own code is written by Tirion. Each module starts as a brief in `build/briefs/`, Tirion runs it headless, and
the raw result is kept in `build/tirion/`. Commits whose code came from a Tirion session carry a `Tirion-Session:` trailer.
Anything a person or another tool changed by hand is listed here as `manual`, so the split stays honest.

| Brief | Tirion session | Outcome | Manual work |
|---|---|---|---|
| [001 skeleton, config, journal, locales](../build/briefs/001-core-config-journal.md) | `sess_1cbec53d6cf9d6f5` | Wrote all 17 files of the brief (26 tool calls, 0 tool errors). The run then stopped at an approval prompt for `npm run build`, which headless mode treats as destructive; the build was then run outside Tirion and passed. | `manual`: `npm install` from the `package.json` Tirion wrote (produces `package-lock.json`), because headless runs have no network unless it is opened for every command. `manual`: ran the brief's final checks (`tsc --noEmit`, `vitest run --coverage`, `npm run build`). |
| [001b fixes from SonarQube on pull request 1](../build/briefs/001b-sonar-fixes.md) | `sess_062eb048aaf11f81` | Completed (8 tool calls, 0 errors). Fixed both `typescript:S2871` issues with a code-unit comparator (not `localeCompare`, which would make journal hashes depend on the machine's locale), made the not-ready config test use its own fixture, and taught `scripts/push.sh` the scanner's real binary name and the free plan's pull request parameters. | `manual`: added `@sonar/scan` and `sonar-project.properties` before the first analysis; ignored the scanner's `.scannerwork/` work folder. |

Earlier attempts at brief 001 stopped before writing code, each on a permission prompt: `sess_d3b210ad9e143583` (network for
`npm install`, then the resume replayed the same pending prompt) and `sess_d13425d2b03ba012` (same). Their results are kept as
`build/tirion/001-*.attempt*.json`.
