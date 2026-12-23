# Morning report: night-1

<p align="center"><img src="morning-report-desktop.png" width="640" alt="Morning report of night-1 on a desktop: a street with 43 lamps, 38 lit for merged fixes, 2 dark for skipped issues, 3 with a flag for issues that need a person, and three gaps where the plug was pulled"> <img src="morning-report-mobile.png" width="235" alt="The same report on a phone"></p>

This copy was rendered again after the night, by newer report code, from the same sealed [`run.jsonl`](../run.jsonl). The report the crew wrote that night is [`../MORNING-REPORT.md`](../MORNING-REPORT.md), unchanged. The pictures show [`MORNING-REPORT.html`](MORNING-REPORT.html).

The crew worked from 2026-12-22 19:01 to 2026-12-23 01:03 (Asia/Kuala\_Lumpur), 6.0 hours, and then stopped: no allowed issue was left.

One lamp for each issue, in the order the crew finished them. Each stretch of street is one hour.

```text
19:00  * * * * * * * .
20:00  * / * * * * ! *
21:00  * * * * * / * !
22:00  * * ! * * * *
23:00  * * * * * / *
00:00  * * * * . * *
01:00  *
```

`*` lit: merged, `.` dark: skipped, `!` flag: needs you, `/` gap: plug pulled

## What went wrong

3 issues need you. src/markdownit.ts line 188 (#24), src/rules\_block/reference.ts line 231 (#32): The quality gate is ERROR on the pull request (new\_maintainability\_rating). src/common/html\_re.ts line 12: no acceptable fix: the test suite fails with the fix. 2 attempts were thrown away before anything was pushed. Why: the test suite fails with the fix. 12 runs of the target's test suite were red and then green on the same commit. 1 queued issue was dropped because SonarQube no longer listed it as open.

## The reporter's summary

Over 6 hours the crew merged 38 fixes, and SonarQube confirmed all 38 closed; open issues went from 274 to 235. The run finished because the queue was empty. 2 findings were skipped as likely false positives, including a markdown-it push that only looks like Array#push. 3 items need you: 2 pull requests failed the quality gate on new\_maintainability\_rating, and 1 had no acceptable fix because the test suite failed. 2 attempts were thrown away and retried. The 3 planned crash drills caused 0 finished work to be redone, so at least the drills went to plan.

Written by an Omega agent from the numbers below. Every number in it was checked against them. The tables are made by code from the journal.

## The night in numbers

- Merged: 38
- Confirmed closed by SonarQube: 38 of 38
- Skipped: 2
- Needs you: 3
- Attempts undone: 2
- Flaky suite runs, repeated: 12
- Drills survived: 3 of 3
- Finished work done again: 0
- Open issues, before and after: 274 to 235
- Cost: USD 10.41
- Hours: 6.0

## Merged

Each of these passed the SonarQube quality gate on exactly the commit that was merged. To undo one, run git revert with its commit.

| Issue | Where | Pull request | Gate | Commit | Issue closed | Time |
| --- | --- | --- | --- | --- | --- | --- |
| [S1854](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJBSf2dBKbidciFI&open=AaKaAJBSf2dBKbidciFI) | src/rules\_inline/image.ts line 41 | [#12](https://github.com/aimanmalib/lamplighter-markdown-it/pull/12) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=12) | [db79246d8c0b](https://github.com/aimanmalib/lamplighter-markdown-it/commit/db79246d8c0bed0a11b9ad2d70868db4dff33b09) | yes | 19:07 |
| [S1854](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJB4f2dBKbidciFX&open=AaKaAJB4f2dBKbidciFX) | src/rules\_inline/link.ts line 10 | [#13](https://github.com/aimanmalib/lamplighter-markdown-it/pull/13) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=13) | [6ec88e75208a](https://github.com/aimanmalib/lamplighter-markdown-it/commit/6ec88e75208ae7f9be43f93e3f81846703a91365) | yes | 19:18 |
| [S1854](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJB4f2dBKbidciFb&open=AaKaAJB4f2dBKbidciFb) | src/rules\_inline/link.ts line 39 | [#14](https://github.com/aimanmalib/lamplighter-markdown-it/pull/14) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=14) | [800db8a9315d](https://github.com/aimanmalib/lamplighter-markdown-it/commit/800db8a9315d20a1508dc287b2aa41d73e865d5e) | yes | 19:26 |
| [S4138](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJESf2dBKbidciH7&open=AaKaAJESf2dBKbidciH7) | src/parser\_inline.ts line 78 | [#15](https://github.com/aimanmalib/lamplighter-markdown-it/pull/15) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=15) | [e2063c942e52](https://github.com/aimanmalib/lamplighter-markdown-it/commit/e2063c942e52037d8497cb05a001f2e4edf6f240) | yes | 19:33 |
| [S4138](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJESf2dBKbidciH8&open=AaKaAJESf2dBKbidciH8) | src/parser\_inline.ts line 82 | [#16](https://github.com/aimanmalib/lamplighter-markdown-it/pull/16) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=16) | [92698255720c](https://github.com/aimanmalib/lamplighter-markdown-it/commit/92698255720c6b3dd30f8d5cffacc5cf3fb6a064) | yes | 19:41 |
| [S4138](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJDCf2dBKbidciG2&open=AaKaAJDCf2dBKbidciG2) | src/rules\_core/linkify.ts line 75 | [#17](https://github.com/aimanmalib/lamplighter-markdown-it/pull/17) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=17) | [5977ca524b1c](https://github.com/aimanmalib/lamplighter-markdown-it/commit/5977ca524b1cfcb940ddfd40b7422e4000392f6f) | yes | 19:49 |
| [S4138](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJDIf2dBKbidciG3&open=AaKaAJDIf2dBKbidciG3) | src/rules\_core/smartquotes.ts line 66 | [#18](https://github.com/aimanmalib/lamplighter-markdown-it/pull/18) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=18) | [ec3e00f0a216](https://github.com/aimanmalib/lamplighter-markdown-it/commit/ec3e00f0a2166f0b069ef358ce25aa21ebfe1513) | yes | 19:56 |
| [S6353](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJDif2dBKbidciHT&open=AaKaAJDif2dBKbidciHT) | src/common/utils.ts line 81 | [#19](https://github.com/aimanmalib/lamplighter-markdown-it/pull/19) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=19) | [ec7f398640a7](https://github.com/aimanmalib/lamplighter-markdown-it/commit/ec7f398640a7c2ebf8214f49193c783b8bcc1cdb) | yes | 20:03 |
| [S6353](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJBzf2dBKbidciFQ&open=AaKaAJBzf2dBKbidciFQ) | src/rules\_inline/entity.ts line 7 | [#20](https://github.com/aimanmalib/lamplighter-markdown-it/pull/20) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=20) | [56195f24a6bb](https://github.com/aimanmalib/lamplighter-markdown-it/commit/56195f24a6bb982dafb8df4ec2f1f9f814987beb) | yes | 20:14 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJDif2dBKbidciHV&open=AaKaAJDif2dBKbidciHV) | src/common/utils.ts line 106 | [#21](https://github.com/aimanmalib/lamplighter-markdown-it/pull/21) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=21) | [f029a1e91952](https://github.com/aimanmalib/lamplighter-markdown-it/commit/f029a1e919528c9bac047d0832bc65e1427ba6d0) | yes | 20:22 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJDif2dBKbidciHW&open=AaKaAJDif2dBKbidciHW) | src/common/utils.ts line 115 | [#22](https://github.com/aimanmalib/lamplighter-markdown-it/pull/22) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=22) | [89d4e2f2106d](https://github.com/aimanmalib/lamplighter-markdown-it/commit/89d4e2f2106d7a2f8c7230d6eb990e2ca70d8dca) | yes | 20:29 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEAf2dBKbidciHg&open=AaKaAJEAf2dBKbidciHg) | src/markdownit.ts line 159 | [#23](https://github.com/aimanmalib/lamplighter-markdown-it/pull/23) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=23) | [8a29ad49b96c](https://github.com/aimanmalib/lamplighter-markdown-it/commit/8a29ad49b96ce6e731bdde53e434d9ac543e6d20) | yes | 20:36 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEAf2dBKbidciHl&open=AaKaAJEAf2dBKbidciHl) | src/markdownit.ts line 322 | [#25](https://github.com/aimanmalib/lamplighter-markdown-it/pull/25) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=25) | [0e85e05f9424](https://github.com/aimanmalib/lamplighter-markdown-it/commit/0e85e05f9424ff35d8b17b282daeb962d710c3b7) | yes | 20:54 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEAf2dBKbidciHm&open=AaKaAJEAf2dBKbidciHm) | src/markdownit.ts line 346 | [#26](https://github.com/aimanmalib/lamplighter-markdown-it/pull/26) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=26) | [12988cff642f](https://github.com/aimanmalib/lamplighter-markdown-it/commit/12988cff642fcf749fe170b4e964ffd21935205e) | yes | 21:03 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEdf2dBKbidciIB&open=AaKaAJEdf2dBKbidciIB) | src/ruler.ts line 71 | [#27](https://github.com/aimanmalib/lamplighter-markdown-it/pull/27) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=27) | [8d32f00a4765](https://github.com/aimanmalib/lamplighter-markdown-it/commit/8d32f00a47650b8f6ef15fd00f572eb1a3628544) | yes | 21:11 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCkf2dBKbidciGb&open=AaKaAJCkf2dBKbidciGb) | src/rules\_block/fence.ts line 34 | [#28](https://github.com/aimanmalib/lamplighter-markdown-it/pull/28) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=28) | [bc9b7f52f84a](https://github.com/aimanmalib/lamplighter-markdown-it/commit/bc9b7f52f84ab269f47a54ebec609bf2c77db1bc) | yes | 21:23 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCpf2dBKbidciGn&open=AaKaAJCpf2dBKbidciGn) | src/rules\_block/table.ts line 116 | [#29](https://github.com/aimanmalib/lamplighter-markdown-it/pull/29) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=29) | [478d4404b75e](https://github.com/aimanmalib/lamplighter-markdown-it/commit/478d4404b75e99a1363def5b963e6ef48167acb2) | yes | 21:29 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCzf2dBKbidciGv&open=AaKaAJCzf2dBKbidciGv) | src/rules\_core/normalize.ts line 13 | [#30](https://github.com/aimanmalib/lamplighter-markdown-it/pull/30) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=30) | [dc98eec76fc7](https://github.com/aimanmalib/lamplighter-markdown-it/commit/dc98eec76fc78fb1c770743b1260aa99e8558ef6) | yes | 21:41 |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCzf2dBKbidciGw&open=AaKaAJCzf2dBKbidciGw) | src/rules\_core/normalize.ts line 16 | [#31](https://github.com/aimanmalib/lamplighter-markdown-it/pull/31) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=31) | [36e6683054bb](https://github.com/aimanmalib/lamplighter-markdown-it/commit/36e6683054bbd46c8dcd404e7cc16e988c391382) | yes | 21:53 |
| [S7741](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJBSf2dBKbidciFM&open=AaKaAJBSf2dBKbidciFM) | src/rules\_inline/image.ts line 87 | [#33](https://github.com/aimanmalib/lamplighter-markdown-it/pull/33) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=33) | [5768c904993a](https://github.com/aimanmalib/lamplighter-markdown-it/commit/5768c904993ab064d369f54eb25a75670eeccadc) | yes | 22:06 |
| [S7741](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJB4f2dBKbidciFf&open=AaKaAJB4f2dBKbidciFf) | src/rules\_inline/link.ts line 85 | [#34](https://github.com/aimanmalib/lamplighter-markdown-it/pull/34) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=34) | [6f89a09db9e2](https://github.com/aimanmalib/lamplighter-markdown-it/commit/6f89a09db9e22aab36aafb1195984dda844743e1) | yes | 22:17 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJD5f2dBKbidciHc&open=AaKaAJD5f2dBKbidciHc) | src/common/html\_re.ts line 16 | [#35](https://github.com/aimanmalib/lamplighter-markdown-it/pull/35) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=35) | [e83ffabe0ce6](https://github.com/aimanmalib/lamplighter-markdown-it/commit/e83ffabe0ce61a40640b558fe877922374b5e0f4) | yes | 22:28 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJD5f2dBKbidciHd&open=AaKaAJD5f2dBKbidciHd) | src/common/html\_re.ts line 18 | [#36](https://github.com/aimanmalib/lamplighter-markdown-it/pull/36) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=36) | [38b3adcba4b3](https://github.com/aimanmalib/lamplighter-markdown-it/commit/38b3adcba4b35fa3a22b5291d23f55ceaafc5740) | yes | 22:37 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJD5f2dBKbidciHe&open=AaKaAJD5f2dBKbidciHe) | src/common/html\_re.ts line 20 | [#37](https://github.com/aimanmalib/lamplighter-markdown-it/pull/37) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=37) | [24d6bfd3a8af](https://github.com/aimanmalib/lamplighter-markdown-it/commit/24d6bfd3a8af96ad23b08f62d461b4752aab2b98) | yes | 22:47 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJD5f2dBKbidciHf&open=AaKaAJD5f2dBKbidciHf) | src/common/html\_re.ts line 22 | [#38](https://github.com/aimanmalib/lamplighter-markdown-it/pull/38) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=38) | [79adc96618d7](https://github.com/aimanmalib/lamplighter-markdown-it/commit/79adc96618d7adc64bd63b752bb9487ac5e70110) | yes | 22:54 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJDif2dBKbidciHY&open=AaKaAJDif2dBKbidciHY) | src/common/utils.ts line 148 | [#39](https://github.com/aimanmalib/lamplighter-markdown-it/pull/39) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=39) | [9db7ea8e9864](https://github.com/aimanmalib/lamplighter-markdown-it/commit/9db7ea8e986496f9f81b6f61e21aeac496c76a89) | yes | 23:04 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCff2dBKbidciGV&open=AaKaAJCff2dBKbidciGV) | src/rules\_block/html\_block.ts line 20 | [#40](https://github.com/aimanmalib/lamplighter-markdown-it/pull/40) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=40) | [0402b78eb4f4](https://github.com/aimanmalib/lamplighter-markdown-it/commit/0402b78eb4f4efe587c0b820e2a8fe4365e8b22b) | yes | 23:16 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCff2dBKbidciGW&open=AaKaAJCff2dBKbidciGW) | src/rules\_block/html\_block.ts line 21 | [#41](https://github.com/aimanmalib/lamplighter-markdown-it/pull/41) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=41) | [fc7f3b055469](https://github.com/aimanmalib/lamplighter-markdown-it/commit/fc7f3b05546980bfcca464d68eac553b0e21078b) | yes | 23:24 |
| [S7781](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCzf2dBKbidciGx&open=AaKaAJCzf2dBKbidciGx) | src/rules\_core/normalize.ts line 16 | [#42](https://github.com/aimanmalib/lamplighter-markdown-it/pull/42) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=42) | [a44d2ae492ca](https://github.com/aimanmalib/lamplighter-markdown-it/commit/a44d2ae492caf7e191c814fe792f6f5ecfb9f443) | yes | 23:31 |
| [S7781](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJC8f2dBKbidciG0&open=AaKaAJC8f2dBKbidciG0) | src/rules\_core/replacements.ts line 65 | [#43](https://github.com/aimanmalib/lamplighter-markdown-it/pull/43) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=43) | [ffb9c03adc55](https://github.com/aimanmalib/lamplighter-markdown-it/commit/ffb9c03adc55c15548befbbddec441409d62af62) | yes | 23:41 |
| [S7781](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJASf2dBKbidciEf&open=AaKaAJASf2dBKbidciEf) | src/rules\_inline/backticks.ts line 57 | [#44](https://github.com/aimanmalib/lamplighter-markdown-it/pull/44) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=44) | [b979440cd638](https://github.com/aimanmalib/lamplighter-markdown-it/commit/b979440cd638d95afc61db0d778de1b046ea5dcf) | yes | 23:53 |
| [S6594](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJBzf2dBKbidciFU&open=AaKaAJBzf2dBKbidciFU) | src/rules\_inline/entity.ts line 21 | [#45](https://github.com/aimanmalib/lamplighter-markdown-it/pull/45) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=45) | [7b81a6f91e2d](https://github.com/aimanmalib/lamplighter-markdown-it/commit/7b81a6f91e2d09eba095fd5be3f670e753519652) | yes | 00:01 |
| [S6594](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJBzf2dBKbidciFV&open=AaKaAJBzf2dBKbidciFV) | src/rules\_inline/entity.ts line 35 | [#46](https://github.com/aimanmalib/lamplighter-markdown-it/pull/46) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=46) | [a4882813e3e7](https://github.com/aimanmalib/lamplighter-markdown-it/commit/a4882813e3e7ea68e10d84df43aacce9937147ca) | yes | 00:10 |
| [S6594](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJAef2dBKbidciEr&open=AaKaAJAef2dBKbidciEr) | src/rules\_inline/html\_inline.ts line 77 | [#47](https://github.com/aimanmalib/lamplighter-markdown-it/pull/47) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=47) | [ac0bd6b46fd2](https://github.com/aimanmalib/lamplighter-markdown-it/commit/ac0bd6b46fd2eff94ef171fd58deef7b1f527c32) | yes | 00:21 |
| [S7755](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCpf2dBKbidciGq&open=AaKaAJCpf2dBKbidciGq) | src/rules\_block/table.ts line 185 | [#48](https://github.com/aimanmalib/lamplighter-markdown-it/pull/48) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=48) | [268175103d72](https://github.com/aimanmalib/lamplighter-markdown-it/commit/268175103d729c612d875241956847f6df0ff8b6) | yes | 00:31 |
| [S7718](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEAf2dBKbidciHh&open=AaKaAJEAf2dBKbidciHh) | src/markdownit.ts line 162 | [#49](https://github.com/aimanmalib/lamplighter-markdown-it/pull/49) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=49) | [a2f38d5292fc](https://github.com/aimanmalib/lamplighter-markdown-it/commit/a2f38d5292fca7e4af372f5d6efa035f1610696d) | yes | 00:44 |
| [S7718](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEAf2dBKbidciHj&open=AaKaAJEAf2dBKbidciHj) | src/markdownit.ts line 191 | [#50](https://github.com/aimanmalib/lamplighter-markdown-it/pull/50) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=50) | [2866f5ee20e8](https://github.com/aimanmalib/lamplighter-markdown-it/commit/2866f5ee20e8535a358f6d74bb2bbda3d6077f90) | yes | 00:54 |
| [S1871](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEMf2dBKbidciH4&open=AaKaAJEMf2dBKbidciH4) | src/renderer.ts line 252 | [#51](https://github.com/aimanmalib/lamplighter-markdown-it/pull/51) | [OK, see analysis](https://sonarcloud.io/dashboard?id=aimanmalib_lamplighter-markdown-it&pullRequest=51) | [a23371cb6f55](https://github.com/aimanmalib/lamplighter-markdown-it/commit/a23371cb6f554b32857496c4b88cf3d1ee1b47e4) | yes | 01:01 |

## Tried and undone

Attempts the crew threw away before anything was pushed. The next attempt started again from a clean copy.

| Issue | Where | Step | Attempt | Reason | Time |
| --- | --- | --- | --- | --- | --- |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJD5f2dBKbidciHb&open=AaKaAJD5f2dBKbidciHb) | src/common/html\_re.ts line 12 | fix | 1 | the test suite fails with the fix | 22:21 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJD5f2dBKbidciHb&open=AaKaAJD5f2dBKbidciHb) | src/common/html\_re.ts line 12 | fix | 2 | the test suite fails with the fix | 22:22 |

## Skipped

The planner looked at these and chose not to touch them.

| Issue | Where | Reason | Time |
| --- | --- | --- | --- |
| [S4138](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAI9zf2dBKbidciEP&open=AaKaAI9zf2dBKbidciEP) | src/rules\_inline/emphasis.ts line 19 | The loop only counts to scanned.length, and scanned is a plain result object from scanDelims rather than an iterable array, so a for...of loop would break; this finding looks like a false positive. | 19:57 |
| [S7778](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCpf2dBKbidciGp&open=AaKaAJCpf2dBKbidciGp) | src/rules\_block/table.ts line 164 | These are calls to the markdown-it StateBlock.push(type, tag, nesting) method, which creates one token per call, not Array#push, so merging them would break the parser. | 00:33 |

## Needs you

The crew stopped here. Nothing was merged unless the row says so.

| Issue | Where | Step | Reason | Pull request | Time |
| --- | --- | --- | --- | --- | --- |
| [S7765](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJEAf2dBKbidciHi&open=AaKaAJEAf2dBKbidciHi) | src/markdownit.ts line 188 | verify | The quality gate is ERROR on the pull request (new\_maintainability\_rating). | [#24](https://github.com/aimanmalib/lamplighter-markdown-it/pull/24) | 20:49 |
| [S7741](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJCEf2dBKbidciF5&open=AaKaAJCEf2dBKbidciF5) | src/rules\_block/reference.ts line 231 | verify | The quality gate is ERROR on the pull request (new\_maintainability\_rating). | [#32](https://github.com/aimanmalib/lamplighter-markdown-it/pull/32) | 21:59 |
| [S7780](https://sonarcloud.io/project/issues?id=aimanmalib_lamplighter-markdown-it&issues=AaKaAJD5f2dBKbidciHb&open=AaKaAJD5f2dBKbidciHb) | src/common/html\_re.ts line 12 | fix | no acceptable fix: the test suite fails with the fix |  | 22:22 |

## Pull-the-plug drills

These crashes were planned: the times were drawn before the night began. Each one is a real SIGKILL.

| Plug pulled | Resumed from | Repeated |
| --- | --- | --- |
| 20:10 | step 4 of 6 (verify) | 0 |
| 21:42 | step 6 of 6 (record) | 0 |
| 23:41 | step 6 of 6 (record) | 0 |

## SonarQube issues

Open issues on master: 274 when the night began, 235 at 01:03.

## Cost

USD 10.41 at list price, over 127 model runs.

## Check this report

The journal is a chain: each line holds the hash of the line before it. This report was made from 1499 lines ending in the hash below. Run npm run verify to check the chain and every merge.

Journal root hash: 341404d891da9b9d4ed05aacbfa2c6d58cd78d6b92c6571067f4f9d65e5395ce
