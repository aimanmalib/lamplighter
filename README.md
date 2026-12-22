<p align="center"><img src="docs/images/logo-512.png" width="112" height="112" alt="Lamplighter"></p>

<h1 align="center">Lamplighter</h1>

<p align="center"><a href="https://sonarcloud.io/summary/new_code?id=aimanmalib_lamplighter"><img src="https://sonarcloud.io/api/project_badges/measure?project=aimanmalib_lamplighter&amp;metric=alert_status" alt="SonarQube quality gate of the crew"></a> <a href="package.json"><img src="https://img.shields.io/badge/node-22-12261F" alt="Node.js 22"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-12261F" alt="Licence: Apache-2.0"></a></p>

<p align="center"><b>A night crew of AI agents that fixes small SonarQube issues and merges only what it can prove.</b><br>
<a href="#try-to-break-it"><b>offline demo: kill it yourself</b></a> · <a href="#how-to-run-a-night">run a night</a> · <a href="#limits">limits</a> · <a href="docs/configuration.md">configuration</a> · <a href="docs/decisions">decisions</a><br>
Built in Malaysia by <a href="https://aimanmalib.com">Aiman Malib</a></p>

In the last rehearsal the crew was killed once, resumed at step 4 of 6, and merged 2 fixes that SonarQube then closed.

<p align="center"><img src="docs/images/morning-report-desktop.png" width="838" alt="Morning report of rehearsal 4: a street at night with one lamp for each issue, two lit for merged fixes, one dark for a skipped issue, and a gap in the ground where the plug was pulled"></p>

Every team has a backlog of small code issues that nobody gets to. AI agents can fix many of them overnight. The hard part comes in the morning: you did not watch, so why would you trust what they merged?

Lamplighter answers with evidence. A fix is merged only with a test that passes on the old code and on the new code, a green SonarQube gate for exactly the commit being merged, and a line in a hash-chained journal. What cannot be proved is not merged. It goes under "Needs you" in the morning report.

Built for the [Night Shift AI Hackathon](https://www.wemakedevs.org/hackathons/nightshift) by WeMakeDevs, Sonar and Future AGI. [Tirion](https://github.com/tirioncode/tirion) wrote the code and is the crew's Fixer. The agents run on [Omega](https://github.com/future-agi/omega).

## Try to break it

You need Node.js 22 and nothing else: no token, no account. Only `npm ci` uses the network.

```sh
git clone https://github.com/aimanmalib/lamplighter
cd lamplighter
bash demo/run.sh
```

It takes about a minute. The script installs and builds, then checks the recorded night in `runs/` offline (if your copy has none, it says so and goes on). Last, it runs the plug test, which you can repeat with `npm run plug`. The test starts a rehearsal crew, kills it with a real `SIGKILL` in the middle of a step, starts it again, and counts what was done twice:

```text
step 4 of 6 (verify) started
plug pulled in step 4 of 6 (verify): SIGKILL pid 3502405
crew process 2 started: pid 3503491
resumed from step 4 of 6 · 0 repeated
night finished: queue-empty
chain holds: 32 lines, root hash fcede24a52a7…
side effects: 6 lines in world.jsonl for 6 steps, 0 repeated
plug test passed
```

(Times left out, hash shortened.) Choose your own moment: `npm run plug -- --step 5 --times 2` kills the crew during the merge, and again in the step after it. The night controller, journal, Omega workflow and checkpoints are the real ones. The rehearsal crew's side effects are lines in a local file, so nothing leaves the folder.

## What the crew does

```mermaid
flowchart LR
  S[Scout] --> P[1 brief<br/>Planner]
  P --> T[2 pin<br/>Fixer]
  T --> F[3 fix<br/>Fixer]
  F --> V[4 verify<br/>Verifier]
  V --> G[5 merge<br/>Gatekeeper]
  G --> R[6 record<br/>Verifier]
  R --> M[Morning report<br/>Reporter]
  P -. skip, with a reason .-> M
  T -. no proof .-> N[Needs you]
  F -. no proof .-> N
  V -. no proof .-> N
  G -. gate not green .-> N
  N --> M
```

| Role | Kind | Job |
| --- | --- | --- |
| Scout | code | Lists open issues whose rule is on the allow list |
| Planner | Omega agent | Reads the issue and the code, then writes a short brief or skips it with a reason |
| Fixer | Tirion, headless | Writes the pin test first. In a second run it writes the fix and may not change the test |
| Verifier | code | Runs the pin on old and new code, the full suite twice, coverage, the diff limits and the SonarQube analysis |
| Gatekeeper | code | The only code that can merge. Reads the gate again, at most 60 seconds before the merge |
| Reporter | Omega agent | Writes the opening summary. Any number that is not in the facts is refused |

Each issue is one Omega workflow with a checkpoint after every step. Before a restarted crew repeats a push, a pull request or a merge, it looks at its journal and asks GitHub or SonarQube whether that already happened. A drill process kills the crew at times that are drawn and logged before the first issue is picked up.

The target is [a mirror of markdown-it](https://github.com/aimanmalib/lamplighter-markdown-it), chosen [by a fixed rule](docs/decisions/0005-target-selection.md). Nothing is sent to the upstream project.

## Results so far

These are rehearsals on the real target, with real merges. All were shorter than an hour, so none of them counts as a night.

| Rehearsal | Merged | Closed by SonarQube | Skipped | Needs you | Drills survived | Open issues |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 0 | 0 | 0 | 9 | 1 of 1 | 282 to 282 |
| 2 | 3 | 3 | 0 | 4 | 1 of 1 | 282 to 279 |
| 3 | 3 | 3 | 0 | 1 | 1 of 1 | 279 to 276 |
| 4 | 2 | 2 | 1 | 0 | 1 of 1 | 276 to 274 |

- **Rehearsal 1 merged nothing.** Tirion answered, but its shell sandbox could not start. The crew pushed nothing and asked for help nine times. The evening check now has to [run a command](docs/decisions/0015-ready-must-run-a-command.md), not only get an answer.
- **Rehearsal 2 blamed good fixes.** The target's speed tests fail now and then on a busy machine, also on unchanged code. A red suite is now [run again on the same commit](docs/decisions/0016-a-red-suite-is-asked-again.md), and the report counts it.
- **Rehearsal 3 was refused once.** The tests passed but the gate was `ERROR`, so the Gatekeeper left [pull request 9](https://github.com/aimanmalib/lamplighter-markdown-it/pull/9) open.

The first full night is tag `night-1`, started on 22 December 2026 at 19:00 (UTC+8). [What counts as a night](docs/decisions/0017-what-counts-as-the-first-night.md) was written down before it began: at least six hours, untouched, and `verify` has to pass. It is published as it ends, good or bad.

<p align="center"><img src="docs/images/morning-report-mobile.png" width="300" alt="The same morning report on a phone"></p>

## Tests and evidence

| Claim | Check it |
| --- | --- |
| A crash repeats no finished work | `npm run plug`, or [`test/resume.test.ts`](test/resume.test.ts), which kills the crew in each of the six steps |
| No merge without a green gate | [`src/agents/gatekeeper.ts`](src/agents/gatekeeper.ts) and [its tests](test/gatekeeper.test.ts). One test fails if any other file can merge |
| A night happened as reported | `npm run verify -- <night>` checks the hash chain, the length, the drills, and asks SonarQube and GitHub about each merge |
| Tirion wrote the crew | `npm run ledger` counts the lines of `src/` with git: 9,230 of 9,230 come from Tirion sessions. Briefs are in [`build/briefs`](build/briefs), raw results in [`build/tirion`](build/tirion) |
| The crew meets its own standard | [SonarQube project of the crew](https://sonarcloud.io/project/overview?id=aimanmalib_lamplighter): default gate, unchanged |
| The target improves | [SonarQube project of the target](https://sonarcloud.io/project/overview?id=aimanmalib_lamplighter-markdown-it) |

`npm test` ran 755 tests in 50 files, all green, from a clean copy of tag `night-1` on 22 December 2026.

## How to run a night

A real night needs Linux, Node.js 22, a GitHub login for `gh` that may push to the target, [Tirion](https://github.com/tirioncode/tirion), a SonarQube Cloud project for the target, and an Anthropic API key. It spends money: `night.maxUsd` is the ceiling. Read [SECURITY.md](SECURITY.md) first.

1. Point `target` and `sonar` in [`lamplighter.config.json`](lamplighter.config.json) at your repository and SonarQube project, and commit.
2. Put `SONAR_TOKEN=…` and `ANTHROPIC_API_KEY=…` into `~/.local/state/lamplighter/secrets.env`, readable only by you.
3. Tag the commit and clock out. The tag is the name of the night.

```sh
git tag night-1
scripts/clock-out.sh night-1
```

The script builds that tag in its own folder and checks that SonarQube, GitHub, Tirion and the model answer. It then keeps the crew alive until the night is over. The report is written to `~/.local/state/lamplighter/night-1/`.

For the commands below, set `LAMPLIGHTER_STATE=~/.local/state/lamplighter` so that they find the same nights.

| Command | What it does |
| --- | --- |
| `npm run ready` | Check that everything a night needs answers |
| `npm run status` | Show how a night is going |
| `npm run report -- <night> --locale ms` | Render the report again, in English (`en`) or Malay (`ms`) |
| `npm run verify -- <night>` | Check a night. Add `--offline` to ask nobody outside |
| `npm run plug` | Kill a rehearsal crew |
| `npm run ledger` | Count who wrote the code |
| `npm run night -- <night>` | The crew alone, without the supervisor |
| `npm run drill -- <night>` | The process that kills it at the planned times |

### Settings you are likely to change

| Field | Shipped | Meaning |
| --- | --- | --- |
| `night.until`, `night.maxHours` | `08:00+08:00`, `12` | When the night ends |
| `night.maxUsd`, `night.maxUsdPerTask` | `100`, `4` | Spending limits in US dollars |
| `rules.allow`, `rules.deny` | 18 and 12 rules | What the crew may fix, and what it must leave to you |
| `limits.maxChangedLines`, `limits.maxChangedFiles` | `40`, `2` | How large a fix may be |
| `drills.count`, `drills.seed` | `3`, `22` | How often and when the plug is pulled |
| `models` | Claude Opus 5.5 | The model of each role |
| `locale`, `timeZone` | `en`, `Asia/Kuala_Lumpur` | Language and clock of the report |

[docs/configuration.md](docs/configuration.md) lists every field.

## Limits

- **Small issues only.** The allow list holds local, mechanical rules. Cognitive complexity, public API changes and test design stay with people.
- **A pin test is not a proof of equal behaviour.** It shows that the changed lines ran and gave the same checked results before and after. That is why diffs are small and the full suite runs too.
- **SonarQube confirms after the merge.** A pull request analysis does not say that an old issue is gone ([measured](docs/decisions/0009-proof-that-an-old-issue-is-gone.md)). If the issue is still open on the main branch afterwards, the report does not count it as fixed.
- **The journal is tamper-evident, not tamper-proof.** Someone who controls the machine could write a new chain. `verify` therefore also asks SonarQube and GitHub.
- **The Fixer has SonarQube's MCP server, not Vortex.** Vortex is [not enabled for our free organization](docs/decisions/0008-sonarqube-mcp-for-the-fixer.md).
- **One target, one language so far.** Only markdown-it, in TypeScript, has been tried.
- **Nothing restarts the supervisor.** After a reboot the same command continues the night, but someone has to give it.

## Other tools used

Claude Code wrote the task briefs that Tirion executed and reviewed the diffs; direct edits are listed in docs/BUILD-LEDGER.md.

## Credits

The target is [markdown-it](https://github.com/markdown-it/markdown-it) by Vitaly Puzrin and Alex Kocharin, under the MIT licence. Its history and licence are kept in the mirror. Lamplighter depends on [`@future-agi/omega-core`](https://github.com/future-agi/omega) (Apache-2.0) and [Ajv](https://github.com/ajv-validator/ajv) (MIT).

Contributions: [CONTRIBUTING.md](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
