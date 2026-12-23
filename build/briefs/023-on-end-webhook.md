# Brief 023: the morning report reaches the team

No network, no commit. Files: new `docs/examples/on-end-webhook.sh`, new `test/on-end-webhook.test.ts`. Nothing in `src/` or `scripts/`. Write files only with your file tools.

`scripts/clock-out.sh` runs an optional executable hook, `<state>/on-end <finished|failed> <night>`, after the night is sealed. This example posts a short version of the morning report to a Slack or Discord incoming webhook. A team copies it to `~/.local/state/lamplighter/on-end`.

## `docs/examples/on-end-webhook.sh <finished|failed> <night>`

Bash, `set -euo pipefail`, small functions, no `eval`. It needs only `bash`, `curl`, `jq` and the usual text tools. A header comment of a few lines says what it does, how to install it and the exit codes.

- Arguments: exactly two, the first `finished` or `failed`, the second a name that matches `^[A-Za-z0-9][A-Za-z0-9._-]*$`. Otherwise usage on stderr, exit 2.
- State folder: `$LAMPLIGHTER_STATE`, by default `$HOME/.local/state/lamplighter`. The report is `<state>/<night>/MORNING-REPORT.md`.
- Webhook URL: `$LAMPLIGHTER_WEBHOOK_URL`; when that is unset or empty, the first line of the file `<state>/webhook-url` (cron has no environment). Neither: one line on stderr that names both places, exit 2. The URL must match `^https?://` and hold no white space, double quote or backslash; otherwise one line on stderr, exit 2.
- **The URL is a secret.** Never print it, not even in an error. Give it to `curl` only on standard input, `curl --config -` with a `url = "..."` line, so that it is not in the process list. Unset `LAMPLIGHTER_WEBHOOK_URL` before `curl` or `jq` starts. Drop what `curl` writes to stderr and report its exit code in a line of your own. The first option of `curl` is `--disable`, so a `.curlrc` cannot change the request.
- Exactly ONE POST with `Content-Type: application/json`, `--connect-timeout 10`, `--max-time 20`, no retry, redirects not followed. The body is built by `jq`, never by joining strings into JSON.
- Host `discord.com` or `discordapp.com`, or a subdomain of either (host only, not a match somewhere in the path): `{"content": <text>, "allowed_mentions": {"parse": []}}`. Any other host: `{"text": <text>}`, with `&`, `<` and `>` of the text escaped as `&amp;`, `&lt;`, `&gt;`, as Slack asks.
- HTTP status 2xx: one line on stdout, `on-end-webhook: posted <night>`, exit 0. Any other status, or a failure of `curl`: one line on stderr with the status or the exit code of `curl`, exit 1.

The text of a finished night, separated by line breaks:

1. the title: the first line that starts with `# `, without the `# `;
2. three lines taken from the list of numbers, `Merged: 38`, `Needs you: 3`, `Open issues, before and after: 274 to 235`. In the report they are `- Merged: 38` and so on;
3. an empty line, `What went wrong`, and the paragraph below the heading `## What went wrong` up to the next heading;
4. an empty line and `Report: <link>`, where the link is `$LAMPLIGHTER_REPORT_URL`, or the path of the report file when that is unset or empty.

A part that the report does not have (a report in another language, or from an older version) is left out; the others are still sent. The report escapes Markdown with a backslash (`src/rules\_block`): remove a backslash that stands before a punctuation character. A Discord text has at most 2000 characters: shorten the paragraph, with `...` at its end, never the title, the numbers or the link.

A `failed` night: `Night <night> failed. No fix is lost: merged work stays merged.`, then the `reason: ` line of `<state>/<night>/FAILED` if that file has one, then the `Report:` line only if the report exists or `$LAMPLIGHTER_REPORT_URL` is set. A `finished` night without a report file: `Night <night> finished, but there is no morning report.` These short messages are also sent and also end with exit 0.

## Tests

`test/on-end-webhook.test.ts`, helpers in the style of `test/demo.test.ts`. A real `node:http` server on `127.0.0.1`, port 0, records every request (method, content type, body) and answers with a status the test chooses. The server lives in the test process, so start the script with asynchronous `spawn` and await its end; `spawnSync` would block the server. The input is a small report written into a temporary folder by the test, never a file below `runs/`. The environment of the child is built from nothing: `PATH`, `HOME` (the temporary folder) and what the test adds.

For Discord, no request may leave the machine: put a stub `curl` first on `PATH` that saves its arguments and its standard input to files and prints the status.

Cover: exactly one POST with the title, the three numbers, the paragraph and the link; the link falls back to the path; the URL from the file; the variable wins over the file; Slack escaping; backslashes removed; the `content` field for Discord and not for a host such as `discord.com.example.test` or a path that contains `discord.com`; a 3000-character paragraph for Discord stays within 2000 with the link whole; a failed night with a reason; a failed night without a folder; a finished night without a report; a report without `## What went wrong`; no URL anywhere gives exit 2 and no request; a malformed URL; bad arguments; status 500 and 302 give exit 1 after one request; a closed port gives exit 1. In every run the secret part of the URL is in neither stdout nor stderr, and with the stub it is not in the arguments of `curl`. Share the set-up; keep each function below a cognitive complexity of 15. No regular expression that can backtrack.

## Done when

Run ONLY `npx tsc --noEmit`, `bash -n docs/examples/on-end-webhook.sh` and `npx vitest run test/on-end-webhook.test.ts`, get all clean, then stop. Report the last lines and anything you could not follow.
