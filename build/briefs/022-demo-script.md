# Brief 022 — one command that shows the night and the plug test

No network, no commit. Files: new `demo/run.sh`, new `test/demo.test.ts`. Nothing in `src/`. Write files only with your file tools.

A judge clones the repository and has five minutes, Node.js 22 and no account. One command must show the two claims of the README: the recorded night can be checked, and a killed crew repeats nothing.

## `demo/run.sh [night folder]`

Bash, `set -euo pipefail`, small functions, no `eval`. It works from any current folder: a relative night folder is resolved against the caller's folder, then the script goes to the root of the repository that holds it. The default folder is `runs/2026-12-22-night-1` of the repository.

- More than one argument, or an argument that starts with `-`: usage on stderr, exit 2. `-h` and `--help`: usage on stdout, exit 0.
- An argument that is not a folder with a `run.jsonl`: one line on stderr, exit 2, before anything is installed.
- No `node`, or a major version other than 22: one line on stderr that names the version found, exit 2.
- Remove `SONAR_TOKEN`, `ANTHROPIC_API_KEY`, `GH_TOKEN` and `GITHUB_TOKEN` from the environment of everything it starts, and say in one line that no token is used.
- All temporary files go below one `mktemp -d` folder, exported as `TMPDIR`. A trap removes it on every exit, also after a failure or Ctrl-C, and the exit code is kept.

Steps, each with a short heading `== 1 of 3: ...`:

1. `npm ci --no-audit --no-fund --loglevel=error`, then `npm run -s build`. This is the only step that uses the network; the heading says so.
2. `node dist/cli.js verify <folder> --offline`. Its output has more than a hundred `skip` lines: write it to a file in the temporary folder, print every line that does not start with `skip`, then one line with the number of checks that were left out because they ask SonarQube or GitHub, and the command that asks them: `npm run verify -- <folder as given>`. The exit code is that of `verify`, never that of a filter. When the default folder does not exist, print one line that says the recorded night is not in this copy and that the step is skipped, and go on.
3. `node dist/cli.js plug`.

A failed step prints `demo failed in step N of 3` on stderr, later steps do not run, and the script exits with the code of that step. At the end print `demo passed`, or `demo passed, without the recorded night` when step 2 was skipped.

## Tests

In the style of `test/push.test.ts`: copy `demo/run.sh` into a temporary repository folder, stub `node` and `npm` on a temporary PATH; the stubs log their arguments, whether a token variable was set, and `TMPDIR`. Cover: all steps in order; the skip lines counted and not printed, the other lines printed; `verify` failing gives its exit code and no plug run; `npm ci` failing; default folder missing; given folder missing; a relative folder from another current folder; a folder with a space; Node.js 18; bad arguments; help; tokens removed; the temporary folder gone after success and after failure. Share set-up through helpers; keep each function below a cognitive complexity of 15. No regular expression that can backtrack. The test must not depend on `runs/` being present.

## Done when

Run ONLY `npx tsc --noEmit`, `bash -n demo/run.sh` and `npx vitest run test/demo.test.ts`, get all clean, then stop. Report the last lines and anything you could not follow.
