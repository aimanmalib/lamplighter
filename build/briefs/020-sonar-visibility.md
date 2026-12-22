# Brief 020 — open the SonarQube projects once their repositories are public

No network, no commit. Files: new `scripts/sonar-visibility.sh`, new `scripts/token-lib.sh`, `scripts/push.sh`, new `test/sonar-visibility.test.ts`. Nothing in `src/`. Write files only with your file tools.

A person opening the README must be able to follow its SonarQube links without an account. The projects are private while the GitHub repositories are private. A scheduler runs this script every five minutes; it makes each project public only after its own repository is public, then checks as an anonymous visitor that the gate can be read and is green.

## `scripts/token-lib.sh`

Move the block of `scripts/push.sh` that loads only the token variable from the secrets file into a function here, and source it from both scripts, found next to the script itself. `push.sh` behaves exactly as before and `test/push.test.ts` stays as it is.

## `scripts/sonar-visibility.sh [--late-after <minutes>] [<owner/name>=<SonarQube project key> ...]`

`set -euo pipefail`, small functions, no `eval`. It works from the root of the repository that holds the script, whatever the current folder is, with `PATH=/usr/bin:/bin`. JSON is read with `jq`.

- Without pairs there are two: the crew (`origin` of this repository, https or ssh form, and `sonar.projectKey` of `sonar-project.properties`) and the target (`target.repo`, `target.sonarProject`). Config file: `LAMPLIGHTER_CONFIG`, else `lamplighter.config.json`. `--late-after` is 20 when not given.
- State folder: `LAMPLIGHTER_STATE`, else `$HOME/.local/state/lamplighter`; created when missing.
- Token: the variable named by `sonar.tokenEnv`, else read from `paths.secretsFile` with the function above. It is given to `curl` on standard input (`-K -`), never as an argument, never printed, and never exported to `gh` or the hook.
- Each request has a time limit: `sonar.requestTimeoutSeconds` for curl, `timeout` with `github.timeoutSeconds` for `gh`.
- Bad arguments, an unusable config or no token: one line on stderr, exit 2, no request made.

For each pair, in order:

1. `<github.command> api repos/<owner/name> --jq .visibility`. Anything but `public`: leave the project alone, silently. A failed command is a failed request.
2. With the token, GET `<sonar.host>/api/components/show?component=<key>` and read `.component.visibility`. When it is `private`, POST `api/projects/update_visibility` with `project` and `visibility=public` and print `<key>: now public`. When it is already `public`, print nothing.

A failed request prints one line on stderr that names the pair and the request, the other pairs still run, and the script exits 1 at the end.

Then, in the state folder:

- `sonar-public.since`: epoch seconds, written once, the first time any of the repositories is seen public. While it does not exist, stop here with exit 0 (1 after a failed request).
- When every repository is public, GET `api/qualitygates/project_status?projectKey=<key>` for every pair WITHOUT the token and read `.projectStatus.status`.
  - All `OK`: write `sonar-public.ok` (UTC time, then one line for each project key), atomically, and print one line. If it already exists, change nothing and print nothing.
  - An answer with another status: remove an existing `sonar-public.ok` and print one line. A failed request (a 404 included) does not remove it.
- `sonar-public.ok` does not exist and `sonar-public.since` is at least `--late-after` minutes old and `sonar-public.late` does not exist: run `<state>/on-visibility-late` with one argument, a short sentence that says which pairs are not public or not `OK`. Create `sonar-public.late` only when the hook exits 0, so a failed hook is tried again next time. No executable hook: print the sentence on stderr and create the file.

So a second run after success prints nothing and makes no POST.

## Tests

In the style of `test/push.test.ts`: stub `gh` and `curl` on a temporary PATH; the `curl` stub logs its arguments and its standard input in separate files. No network. Cover: repository private (no SonarQube request at all); one public and one private (only its own project is changed); both public (two POSTs, `ok` written); second run silent and without POST; anonymous requests carry no token and the token is in no argument; a failed `show` on one pair does not stop the other, exit 1; a red gate gives no `ok` and removes an old one; a 404 keeps it; late hook runs once, is retried after it fails, and does not run early; default pairs from an ssh and an https origin; each exit 2 case. Share set-up through helpers; keep each function below a cognitive complexity of 15. No regular expression that can backtrack.

## Done when

Run ONLY `npx tsc --noEmit`, `bash -n` on the three scripts and `npx vitest run test/sonar-visibility.test.ts test/push.test.ts`, get all clean, then stop. Report the last lines and anything you could not follow.
