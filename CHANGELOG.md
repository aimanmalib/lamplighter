# Changelog

## 1.0.1 (23 December 2026)

No change to the crew: `src/` and `scripts/` are the same as in 1.0.0.

### Added

- `docs/examples/on-end-webhook.sh`: an example `on-end` hook that sends the morning report to a Slack or Discord webhook, with its tests.
- `.nojekyll`, so that GitHub Pages serves the HTML report as it is.

### Changed

- The README explains how to send the report to the team, and shows the test coverage that SonarQube measures for the crew.
- SonarQube now analyses `docs/examples` too.

## 1.0.0 (23 December 2026)

Built from 22 December 2026 for the Night Shift hackathon.

### Added

- The crew: Scout, Planner, Fixer, Verifier, Gatekeeper and Reporter, with one Omega workflow of six steps for each issue.
- A hash-chained journal, a checkpoint after every step, and side effects that are not repeated after a crash.
- `scripts/clock-out.sh`: runs a tagged commit for a whole night and starts a dead crew again.
- Planned crash drills during the night, and `npm run plug` to try one offline.
- The morning report in Markdown and HTML, in English and Malay.
- `npm run verify`, which checks a night against its journal, SonarQube and GitHub.
- `npm run ledger`, which counts from git who wrote the code.
- `scripts/sonar-visibility.sh`: makes each SonarQube project public once its GitHub repository is public, then checks its gate as an anonymous visitor.
- `demo/run.sh`: one command that checks the recorded night offline and runs the plug test, from a fresh clone without a token.
- `runs/2026-12-22-night-1`: the first full night as recorded, with its online check, the merged diffs and the report rendered again.
