# 0004. Analyse from the host with the npm scanner; read the gate, the issues and the receipt from the Web API

- Status: accepted
- Date: 2026-12-22

## Context

The Verifier and the Gatekeeper need four facts from SonarQube Cloud for every fix: that a pull request analysis of the fix's
head commit finished, that the quality gate on that pull request is `OK`, that the target issue key is no longer open in that
pull request, and when the analysis ran (the merge receipt must be at most 60 seconds old). Later, the morning hand-off needs
to switch each project from private to public once its GitHub repository is public. The crew runs on the free plan, the
repositories are private until submission, and the projects are not bound to GitHub (no SonarQube GitHub App), so automatic
analysis and decoration of pull requests are not available.

Measured on 2026-12-22 against `https://sonarcloud.io` with `@sonar/scan` 5.1.0 on Node 22, on a throw-away project
`<organization>_lamplighter-scratch` (private, tagged `scratch`, not bound to any repository, deleted afterwards):

- **Endpoint list from the server itself.** `api/webservices/list` was read with the token. Every endpoint below exists in that
  list. `api/qualitygates/project_status` is marked deprecated since 16 September 2025 but no replacement is named and it is
  served; `api/issues/search` parameter `statuses` is deprecated (use `issueStatuses` or `resolved`).
- **Project creation.** `POST api/projects/create` with `organization`, `project`, `name`, `visibility=private` returns 200. The
  new project's main branch is named `master` unless `branch` is given; it was renamed with `POST api/project_branches/rename`
  (`name=main`, 204). Tags: `POST api/project_tags/set` (204).
- **Main analyses.** Coverage came from an `lcov.info` produced by `node --test --experimental-test-coverage
  --test-reporter=lcov`, read through `sonar.javascript.lcov.reportPaths`. The scanner writes `.scannerwork/report-task.txt`
  with `ceTaskId`; `api/ce/task?id=` reached `SUCCESS` in under 10 seconds both times. After the first analysis,
  `project_status?projectKey=&branch=main` is `NONE` (no new-code baseline yet) while `api/measures/component` already shows
  `coverage` 100.0. After the second analysis the gate is `OK` with the six default "Sonar way" conditions, and
  `api/project_analyses/search` lists both revisions (the git `HEAD` of each analysis).
- **Pull request analysis on an unbound project works.** Scanner parameters `sonar.pullrequest.key`, `sonar.pullrequest.branch`
  and `sonar.pullrequest.base` (base = `main`) were enough; no GitHub binding and no branch fallback were needed. A commit adding
  `[...xs].sort()` produced gate `ERROR` (`new_reliability_rating`) and one open issue (`javascript:S2871`, with its issue key,
  file and line) in `api/issues/search?componentKeys=&pullRequest=&resolved=false`. A second commit with a comparator, analysed
  with the same three parameters, turned the gate `OK`; the open-issue total became 0, and a search for the old issue key in that
  pull request returned no issue at all. The crew's own pull requests #1 and #2 had already shown the same `ERROR` → fix → `OK`
  sequence on the crew project.
- **Receipt fields.** `api/project_pull_requests/list?project=` returns, per pull request, `status.qualityGateStatus`,
  `commit.sha` (equal to the analysed `HEAD`) and `analysisDate` (when the scanner started). `api/ce/task` returns
  `analysisId`, `submittedAt` and `executedAt`. `project_status?analysisId=` returns the same gate as
  `project_status?projectKey=&pullRequest=`.
- **Visibility.** A private project answers an anonymous `project_status` request with 404. `POST api/projects/update_visibility`
  (`visibility=public`) returns 204; the same anonymous request then returns 200 with the gate, and the dashboard page returns
  200. Sending `public` again also returns 204, so the call is idempotent. `api/components/show` reports the current
  `visibility`.
- **Clean-up.** `POST api/projects/delete` returns 204; `api/components/show` for the key then returns 404.
- The documentation page "Pull request analysis" states: "In the SonarQube Cloud Free plan, pull request analysis is available
  only when the pull request is merged into the main branch." Every crew pull request targets the main branch.

## Decision

1. Analyses run from the host with the npm scanner (`npx --no-install sonar-scanner-npm`), never automatic analysis. The token
   is passed only through the `SONAR_TOKEN` environment variable. Coverage is always an `lcov.info` from the project's own test
   command, generated for the commit being analysed.
2. A pull request analysis passes exactly `sonar.pullrequest.key` (the GitHub pull request number), `sonar.pullrequest.branch`
   and `sonar.pullrequest.base` (the configured base branch). The `sonar.branch.name` fallback is not used: it was not needed.
3. Completion is read from `api/ce/task?id=<ceTaskId from .scannerwork/report-task.txt>` until `SUCCESS`; `FAILED` or
   `CANCELED` is a failed verification, not a retry loop.
4. The Verifier passes a fix only when `api/qualitygates/project_status?projectKey=&pullRequest=` is `OK` **and** the target
   issue key is absent from `api/issues/search?componentKeys=&pullRequest=&resolved=false`.
5. The merge receipt records `analysisId`, `executedAt` (from `api/ce/task`) and `commit.sha` (from
   `api/project_pull_requests/list`). The Gatekeeper refuses a receipt whose `commit.sha` is not the pull request's head or
   whose `executedAt` is more than 60 seconds old at merge time.
6. New projects are created with an explicit `branch` equal to the repository's default branch, so the main branch name matches
   git from the first analysis. The gate is the organisation default ("Sonar way") and is never changed.
7. Making a project public uses `api/projects/update_visibility` only after its GitHub repository is public; the script checks
   `api/components/show` first and stays silent when the project is already public.

## Consequences

- The gate is unknown (`NONE`) after a project's first main analysis. A project counts as ready only after a second main
  analysis returns `OK`.
- `project_status` is deprecated. If it stops answering, the same gate is available per pull request from
  `api/project_pull_requests/list` (`status.qualityGateStatus`); the Verifier should read both and refuse when they disagree.
- No GitHub App is needed, so nothing waits on the owner for SonarQube.
- Undo: delete the crew's SonarQube projects with `api/projects/delete`; nothing on GitHub depends on them.
