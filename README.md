<p align="center"><img src="docs/images/logo-512.png" width="112" height="112" alt="Lamplighter"></p>

<h1 align="center">Lamplighter</h1>

<p align="center"><a href="https://sonarcloud.io/summary/new_code?id=aimanmalib_lamplighter"><img src="https://sonarcloud.io/api/project_badges/measure?project=aimanmalib_lamplighter&amp;metric=alert_status" alt="SonarQube quality gate of the crew"></a> <a href="https://sonarcloud.io/component_measures?id=aimanmalib_lamplighter&amp;metric=coverage"><img src="https://sonarcloud.io/api/project_badges/measure?project=aimanmalib_lamplighter&amp;metric=coverage" alt="Test coverage of the crew, measured by SonarQube"></a> <a href="package.json"><img src="https://img.shields.io/badge/node-22-12261F" alt="Node.js 22"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-12261F" alt="Licence: Apache-2.0"></a></p>

<p align="center"><b>A night crew of AI agents that fixes small SonarQube issues and merges only what it can prove.</b><br>
<a href="https://youtu.be/_lZCYVLsEK8"><b>▶︎ video, 145 s</b></a> · <a href="#try-to-break-it"><b>offline demo: kill it yourself</b></a> · <a href="runs/2026-12-22-night-1/rendered/MORNING-REPORT.md">morning report</a> · <a href="runs/2026-12-22-night-1/run.log">run log</a> · <a href="#how-to-run-a-night">run a night</a> · <a href="#limits">limits</a> · <a href="docs/configuration.md">configuration</a> · <a href="docs/decisions">decisions</a><br>
Built in Malaysia by <a href="https://aimanmalib.com">Aiman Malib</a></p>

In one untouched night of 6.03 hours the crew merged 38 fixes, and SonarQube confirmed all 38 issues closed. It was killed three times and repeated no finished work.

<p align="center"><img src="docs/images/morning-report-desktop.png" width="838" alt="Morning report of night-1: a street with one lamp for each of 43 issues, 38 lit for merged fixes, 2 dark for skipped issues, 3 flags for issues that need a person, and 3 gaps where the plug was pulled"></p>

Every team has a backlog of small code issues that nobody gets to. AI agents can fix many of them overnight. The hard part comes in the morning: you did not watch, so why would you trust what they merged?

Lamplighter answers with evidence. A fix is merged only with a test that passes on the old code and on the new code, a green SonarQube gate for exactly the commit being merged, and a line in a hash-chained journal. What cannot be proved is not merged. It goes under "Needs you" in the morning report.

Built for the [Night Shift AI Hackathon](https://www.wemakedevs.org/hackathons/nightshift) by WeMakeDevs, Sonar and Future AGI. [Tirion](https://github.com/tirioncode/tirion) wrote the code and is the crew's Fixer. The agents run on [Omega](https://github.com/future-agi/omega).

## Judges in 2 minutes

| Criterion | Where to look |
| --- | --- |
| How well you used Tirion and SonarQube | [Build ledger](docs/BUILD-LEDGER.md): each brief with its Tirion session. [Merged pull requests](https://github.com/aimanmalib/lamplighter-markdown-it/pulls?q=is%3Apr+is%3Amerged), each behind the default SonarQube gate |
| How well you used Omega | [How Lamplighter uses Omega](#how-lamplighter-uses-omega), with the file for each part |
| How well the two tools work together | [`src/agents/gatekeeper.ts`](src/agents/gatekeeper.ts), the only code that merges. It refused [pull request 24](https://github.com/aimanmalib/lamplighter-markdown-it/pull/24) that night |
| Would a real team leave this running? | [Morning report](runs/2026-12-22-night-1/rendered/MORNING-REPORT.md), [what a night costs](#what-a-night-costs), [before you leave it running](#before-you-leave-it-running), [the report in the team's chat](docs/examples/on-end-webhook.sh) (step 7 there) |
| Demo video | [Lamplighter in 145 seconds](https://youtu.be/_lZCYVLsEK8): the recorded night, one issue from start to finish, the plug test and the morning report |

## Try to break it

You need Node.js 22 and nothing else: no token, no account. Only `npm ci` uses the network.

```sh
git clone https://github.com/aimanmalib/lamplighter
cd lamplighter
bash demo/run.sh
```

It takes about a minute. The script installs and builds, then checks [the recorded night](runs/2026-12-22-night-1/README.md) offline. Last, it runs the plug test, which you can repeat with `npm run plug`. The test starts a rehearsal crew, kills it with a real `SIGKILL` in the middle of a step, starts it again, and counts what was done twice:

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

## How Lamplighter uses Omega

| Part of Omega | Used for | File |
| --- | --- | --- |
| `defineWorkflow`, `toolStep` | The six steps of one issue | [`src/workflow.ts`](src/workflow.ts) |
| `OmegaRuntime`, `AgentWorkflowRunner` | Running those steps and resuming them | [`src/workflow.ts`](src/workflow.ts) |
| `runAgent` | The Planner and the Reporter | [`src/llm.ts`](src/llm.ts) |
| `CommandSubagentRunner` | Tirion as a subagent of the crew | [`src/tirion.ts`](src/tirion.ts) |
| Workflow checkpoints | Going on after a crash, in a new process | [`src/checkpoint.ts`](src/checkpoint.ts), [decision 3](docs/decisions/0003-omega-workflow-and-resume.md) |

On `night-1` that was 43 workflows with [43 checkpoint files](runs/2026-12-22-night-1/checkpoints), and 3 of them were resumed after a kill.

## The first full night

`night-1` ran from 19:01 on 22 December 2026 to 01:03 on 23 December (UTC+8). [What counts as a night](docs/decisions/0017-what-counts-as-the-first-night.md) was written down before it began: at least six hours, untouched, and `verify` has to pass.

| `night-1` | Count |
| --- | --- |
| Issues picked up | 43 |
| Merged, and closed by SonarQube | 38 |
| Skipped, with a reason | 2 |
| Needs you | 3 |
| Fix attempts thrown away | 2 |
| Test suite runs that were red, then green on the same commit | 12 |
| Planned kills survived | 3 of 3 |
| Open issues, before and after | 274 to 235 (38 fixed by the crew, and one more that SonarQube stopped listing after pull request 22) |

[The online check](runs/2026-12-22-night-1/VERIFY.txt) made 124 checks: 123 passed, none failed, and one is a note about the longest quiet time.

- **Three issues were left for a person.** Two fixes passed the tests, but the gate was `ERROR` for maintainability, so pull requests [24](https://github.com/aimanmalib/lamplighter-markdown-it/pull/24) and [32](https://github.com/aimanmalib/lamplighter-markdown-it/pull/32) stay open. For the third issue every fix broke the test suite.
- **It stopped because the queue was empty,** about two minutes after the sixth hour. The rules did not allow most of the 235 issues that remain. That is one fewer than 274 minus the 38 fixes, because SonarQube stopped listing one issue after pull request 22.
- **The rehearsals before it went worse.** The first one merged nothing, because Tirion's shell sandbox could not start. The evening check now has to [run a command](docs/decisions/0015-ready-must-run-a-command.md). The second blamed good fixes for the target's unsteady speed tests. A red suite is now [run again on the same commit](docs/decisions/0016-a-red-suite-is-asked-again.md).

<p align="center"><img src="docs/images/morning-report-mobile.png" width="300" alt="The same morning report on a phone"></p>

## What a night costs

`night-1` cost USD 10.41 in model calls, about USD 0.27 for each merged fix. That includes the fixes that were not merged.

| Role | Calls | USD |
| --- | --- | --- |
| Fixer (Tirion) | 83 | 9.76 |
| Planner | 43 | 0.64 |
| Reporter | 1 | 0.01 |

These are the `costUsdMicros` fields of [the journal](runs/2026-12-22-night-1/run.jsonl), added up. To use another model, change `models` in [`lamplighter.config.json`](lamplighter.config.json): `planner` and `reporter` take `provider:model`, and `tirion` takes a provider, a model and the name of the variable that holds its key. Every night so far used Claude Opus 5.5.

## Tests and evidence

| Claim | Check it |
| --- | --- |
| A crash repeats no finished work | `npm run plug`, or [`test/resume.test.ts`](test/resume.test.ts), which kills the crew in each of the six steps |
| No merge without a green gate | [`src/agents/gatekeeper.ts`](src/agents/gatekeeper.ts) and [its tests](test/gatekeeper.test.ts). One test fails if any other file can merge |
| The night happened as reported | `npm run verify -- runs/2026-12-22-night-1` checks the hash chain, the length, the drills, and asks SonarQube and GitHub about each merge |
| Tirion wrote the crew | `npm run ledger` counts the lines of `src/` with git: 9,323 of 9,323 come from Tirion sessions. Briefs are in [`build/briefs`](build/briefs), raw results in [`build/tirion`](build/tirion) |
| The crew meets its own standard | [SonarQube project of the crew](https://sonarcloud.io/project/overview?id=aimanmalib_lamplighter): default gate, unchanged and passed. On 23 December 2026 SonarQube measured 95.6 % test coverage and no open issues |
| The target improves | [SonarQube project of the target](https://sonarcloud.io/project/overview?id=aimanmalib_lamplighter-markdown-it) |

On 23 December 2026 the suite, `npm test`, ran 921 tests in 56 files from a fresh clone. All passed.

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

### Before you leave it running

1. **Choose the rules.** `rules.allow` is all the crew may touch. Start with a few rules whose fixes you would approve without a discussion.
2. **Keep the diffs small.** `limits.maxChangedLines` and `limits.maxChangedFiles` refuse a larger fix.
3. **Set the ceiling.** The crew starts no new issue once the night has cost `night.maxUsd`. `night.maxUsdPerTask` is the limit for one issue.
4. **Know what "Needs you" means.** The crew could not prove that fix, so it did not merge it. The report gives the reason and the pull request, if there is one.
5. **Know how to stop it.** `touch ~/.local/state/lamplighter/STOP` ends the night before the next issue, and the report is still written. Remove the file before the next night.
6. **Give it to cron.** Tag the commit first, then add a line like this one, with your own path, date and tag:

```cron
0 22 5 1 * $HOME/lamplighter/scripts/clock-out.sh night-2 >> $HOME/night-2.out 2>&1
```

7. **Send the report to the team.** When a night ends, `clock-out.sh` runs `~/.local/state/lamplighter/on-end` if that file exists. [docs/examples/on-end-webhook.sh](docs/examples/on-end-webhook.sh) posts the numbers and "What went wrong" to a Slack or Discord webhook. It needs `curl` and `jq`:

```sh
cp docs/examples/on-end-webhook.sh ~/.local/state/lamplighter/on-end
(umask 077 && cat > ~/.local/state/lamplighter/webhook-url)   # paste the webhook URL, Enter, Ctrl-D
```

`night-1` posted nothing to a chat. This example was added after that night.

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

ElevenLabs (eleven_v3) read the narration of the demo film.

## Credits

The target is [markdown-it](https://github.com/markdown-it/markdown-it) by Vitaly Puzrin and Alex Kocharin, under the MIT licence. Its history and licence are kept in the mirror. Lamplighter depends on [`@future-agi/omega-core`](https://github.com/future-agi/omega) (Apache-2.0) and [Ajv](https://github.com/ajv-validator/ajv) (MIT).

Contributions: [CONTRIBUTING.md](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
