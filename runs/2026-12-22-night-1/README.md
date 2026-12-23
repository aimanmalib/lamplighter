# night-1: the recorded night

The crew ran for 6.03 hours without a person touching it. It merged 38 fixes into [the target repository](https://github.com/aimanmalib/lamplighter-markdown-it), and SonarQube closed all 38 issues. It was killed three times and went on each time.

**Read the [morning report](rendered/MORNING-REPORT.md) first.**

| | UTC | UTC+08:00 |
| --- | --- | --- |
| Start | 2026-12-22T11:01:35.874Z | 2026-12-22T19:01:35.874+08:00 |
| End | 2026-12-22T17:03:29.416Z | 2026-12-23T01:03:29.416+08:00 |

Hours without a human hand: all 6.03. `verify` looks for an event or an actor that starts with `human` and finds none.

The `HH:MM` times in [`run.log`](run.log) are Asia/Kuala_Lumpur (UTC+08:00). For full ISO times in UTC, read [`run.jsonl`](run.jsonl): each line has one in the field `t`.

## Why it stopped

The queue was empty. The Scout found 44 issues that the rules allow, one was dropped because SonarQube no longer listed it, and the crew finished the other 43 about two minutes after the sixth hour. It did not wait for more work at any point. The 235 issues that stay open are not a queue the crew ran out of time for: its rules did not allow them, or they are among the five it left.

## Three pulled plugs

The times were drawn and logged before the first issue was picked up. Each kill is a real `SIGKILL`, sent by a separate process.

| Planned (UTC) | Killed (UTC) | Process | `run.log` | What the crew wrote when it was back |
| --- | --- | --- | --- | --- |
| 12:10:22 | 12:10:22.726 | 2867951 | 20:10 | `resumed from step 4 of 6 (verify)` |
| 13:42:38 | 13:42:38.414 | 168324 | 21:42 | `resumed from step 6 of 6 (record)` |
| 15:41:48 | 15:41:48.954 | 2027933 | 23:42 | `resumed from step 6 of 6 (record)` |

The restarted crew writes the line in `run.log`, so the third kill, at 23:41:48 local time, is logged at 23:42. Side effects repeated: 0. Finished steps repeated: 0.

## What the check says

[`VERIFY.txt`](VERIFY.txt) is the output of `npm run verify` with SonarQube and GitHub online: 124 checks, 123 pass, 0 FAIL, 1 note. The note is the longest silence in the journal, 5.8 minutes.

| | |
| --- | --- |
| Issues picked up | 43 |
| Merged, and closed by SonarQube | 38 |
| Skipped by the Planner, with a reason | 2 |
| Needs you | 3 |
| Fix attempts thrown away | 2 |
| Test suite runs that were red, then green on the same commit | 12 |
| Open issues, before and after | 274 to 235 |
| Model cost | USD 10.41 |

The 124 checks and the 38 merges come from `VERIFY.txt`, the other counts from the journal.

Check it yourself from the root of this repository. This needs no token; it repeats the checks that need no network and then pulls the plug of a rehearsal crew:

```sh
bash demo/run.sh
```

## Files

Sealed when the night ended and copied here unchanged. [`SHA256SUMS`](SHA256SUMS) covers them; run `sha256sum -c SHA256SUMS` in this folder.

- `run.jsonl`: the hash-chained journal
- `run.log`: the same night in short lines
- `MORNING-REPORT.md` and `.html`: the report as the crew wrote it
- `checkpoints/`: the Omega checkpoint of each issue
- `drills.jsonl`, `supervisor.log`, `crew.json`, `config.json`, `FINISHED`

Added afterwards, outside the seal:

- `README.md`: this page
- `VERIFY.txt`: the online check
- `patches/`: the diff of each merged pull request, from `gh pr diff`
- `rendered/`: the report rendered again from the same journal by newer code, with pictures
