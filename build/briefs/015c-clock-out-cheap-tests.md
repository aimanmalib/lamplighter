# Brief 015c — the clock-out tests cost too much

Follow-up of briefs 015 and 015b; their rules still apply. This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `locales/`. Write files only with your file tools; in the shell run only the check command, at most twice.

`test/clock-out.test.ts` runs out of its 30 s on a busy machine, although nothing in it is wrong. The cause is processor time: every night starts the real `npm` twice and `node` three more times before anything is tested. Do not raise a time limit, do not add retries, do not drop an assertion.

1. `scripts/clock-out.sh`: read the version with `node --version` (it starts no engine) instead of `node -p`. Same refusal text.
2. `test/clock-out.test.ts`: all nights but `n-complete` use a node folder of their own (`LAMPLIGHTER_NODE_BIN`): a link `node` to `process.execPath` and a stub `npm`, a small `sh` script that appends its arguments and what it sees of the two secret variables to `<state>/npm.log` and exits as the scenario says. `n-complete` keeps the real `npm`. New assertions, inside existing nights: the stub never saw a secret; in `n-restart` the first `npm ci` fails and is tried again (log line and count).
3. Same file: in `n-restart` the drill exits 1 first, then 0: it is started again (log line and count). No other case covers that.
4. The night that overwrites the script (it was merged into `n-killed`) keeps its assertion on the inode and on the FINISHED end.

## Done when

`npx tsc --noEmit & npx vitest run test/clock-out.test.ts & wait` is clean, or shows only time limits: then stop as well and say so. Report the last lines.
