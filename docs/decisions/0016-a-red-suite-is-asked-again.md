# 0016. A red suite is asked again on the same commit

- Status: accepted
- Date: 2026-12-22

## Context

In the second rehearsal the crew threw away a fix that changed no behaviour: one of the target's 347 tests failed, twice. The target has speed tests with a limit of 5 seconds on the clock. Three runs of those tests on the unchanged base commit, while the machine was busy, gave two red runs, with "nested brackets" and "pattern `![[]() repeated`" stopped at 5.04 and 5.05 seconds. A single red run therefore says little about a fix. The Fixer could not know this either: it was shown the last lines of the output, and the failed test was not among them.

## Decision

1. **A red suite is run again on the same commit,** at most `limits.suiteReruns` times (3). Nothing changes between the runs. If one is green, the suite gives two answers for the same code, and the red one is journalled as `suite.flaky` with the names of the tests.
2. **A red run never counts as a green one.** The Verifier still needs `limits.testRuns` green runs before it pushes, and the pull request says how many runs failed and passed when repeated.
3. **The failed tests are named** in the reason for a refusal and in the feedback for the next attempt.
4. The target's tests, their limits and the quality gate stay as they are.

## Consequences

- A fix that makes a test fail only sometimes could pass. The pin test, two green suite runs and the coverage run stand against that, and the flaky run is on record in the journal, the pull request and the morning report.
- A fix that really breaks a test costs up to three more suite runs before it is refused.
- Rollback: set `limits.suiteReruns` to 0.
