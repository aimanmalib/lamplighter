# 0005. Night target: markdown-it, chosen by the selection rule

- Status: accepted
- Date: 2026-12-22

## Context

The crew needs one real open-source repository to work on. The target is chosen by a fixed rule, not by taste: take the
**first** candidate, in this order, that passes every test:

1. licence MIT, Apache-2.0 or BSD;
2. `npm ci` and the project's tests pass on the default branch on Node 22 in at most 180 seconds;
3. an `lcov.info` can be produced;
4. analysed lines of code (`ncloc`) at most 35 000;
5. at least 40 open issues in **safe** rules after a SonarQube Cloud analysis of the default branch.

A safe rule is a local fix that does not change public behaviour (unused variables or imports, dead stores, `let`/`const`,
`for-of`, mergeable `if`, optional chaining, simpler regular expressions, and rules of the same kind). Rules that touch the
public API, cognitive complexity, security hotspots and test design are denied: that is work for a human ("Needs you").

Candidate order: `markdown-it/markdown-it`, `nodeca/js-yaml`, `expressjs/express`, `fastify/fastify`, `axios/axios`.

## Measurements (2026-12-22, Node 22.23, SonarQube Cloud, one fresh clone per candidate)

First pass, with the organisation's default quality profile at the time ("Sonar way core", see ADR 0006):

| Candidate | Licence | `npm ci` + tests | lcov | ncloc | Open issues (all rules) | Result |
|---|---|---|---|---|---|---|
| markdown-it `eafcdc0` | MIT | 8 s + 26 s, pass | yes (99.2 %) | 4 020 | 39, of which 4 in a safe-looking rule | fails 5 |
| js-yaml `18af21f` | MIT | 6 s + 15 s, 1 638 pass | yes (99.4 %) | 4 568 | 25 (24 × `S7773`) | fails 5 |
| express `43fca52` | MIT | `npm ci` fails: no `package-lock.json` | – | – | – | fails 2 |
| fastify `780cf49` | MIT | `npm ci` fails: lockfiles disabled (`package-lock=false`) | – | – | – | fails 2 |
| axios `c044b62` | MIT | 11 s + 114 s (unit project; browser projects need a display) | only after adding a coverage provider | 7 203 | 35 | fails 5 |

Two further libraries were measured before the cause was found, to rule out "these five happen to be clean":
`tj/commander.js` (4 open issues) and `caolan/async` (40 open issues, 29 of them "tests should include assertions").

The cause was the profile, not the code: "Sonar way core" has 53 code-smell rules for JavaScript, and they are about
accessibility, tests and architecture. None of the safe rules above is in it. After the organisation default became the
built-in "Sonar way comprehensive" profile (ADR 0006), the rule was applied again **from the top of the list**:

| Candidate | Analysis | Open issues | In the allow list | Result |
|---|---|---|---|---|
| markdown-it `eafcdc0` | 2026-12-21T19:06:56Z | 283 | 54 | **passes all five** |

The 54 allowed issues: `S7765` 12, `S4138` 8, `S7780` 8, `S7741` 7, `S1854` 4, `S7781` 3, `S6594` 3, `S6353` 2, `S7755` 2,
`S7718` 2, `S6557` 1, `S7778` 1, `S1871` 1 (all `typescript:`). The largest groups are denied on purpose:
`S7758` (133, `codePointAt` instead of `charCodeAt` changes results for characters outside the Basic Multilingual Plane, and the
parser works on char codes), `S3776` (30, cognitive complexity), `S7757` and `S1444` (class shape and public static fields), and
`S7773` (`Number.isNaN` is not `isNaN` for non-numbers).

## Decision

1. The target is `markdown-it/markdown-it` at `eafcdc02e8ec3a3078164285a2e47d66465206c3`, version 15.2.0, MIT.
2. It is worked on in a private mirror, `aimanmalib/lamplighter-markdown-it` (not a GitHub fork, so it can stay private until
   submission), with full history and the upstream licence. A setup commit adds a mirror note above the upstream README, the scanner
   properties and the `.scannerwork/` ignore line. The upstream remote is named `hulu` and its push URL is disabled.
3. GitHub Actions and Dependabot security updates are switched off on the mirror: the only way a change reaches its default
   branch is the crew's Gatekeeper.
4. Config: `target.baseBranch` is `master` (the upstream default), `target.test` is `npm test` (lint, build, type check and all
   three test suites), `target.coverage` is `npm run coverage`. `rules.allow` and `rules.deny` hold the lists above.
5. The SonarQube project `aimanmalib_lamplighter-markdown-it` was created with `branch=master`; its main gate is `OK` after the
   third analysis.

## Consequences

- 54 allowed issues give a six-hour night enough work at the configured pace (`night.maxTasks` 60), and the Planner may still
  skip any of them with a reason.
- `S7741` (`typeof x === "undefined"`) is allowed but is unsafe for undeclared globals; the pin test catches that case, and the
  Planner's brief must tell it to skip globals.
- Undo: point `target` at another candidate and re-run the rule; delete the SonarQube project with `api/projects/delete`.
