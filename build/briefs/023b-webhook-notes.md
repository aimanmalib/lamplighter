# Brief 023b: three small notes on the webhook example

No network, no commit. File: `docs/examples/on-end-webhook.sh` only. Write files only with your file tools.

- The install line of the header comment is wrong: `chmod +x on-end` names a file in another folder, and `cp` keeps the executable bit anyway. Leave only the `cp`.
- ShellCheck SC2016 on `JQ_PROGRAM`: the `$` names belong to `jq`. Add a `# shellcheck disable=SC2016` line directly above that assignment, with the reason in the comment before it.
- ShellCheck SC1003 on the message for a malformed URL: write `a double quote or a backslash` in words instead of the two characters.

Change nothing else.

## Done when

Run ONLY `bash -n docs/examples/on-end-webhook.sh` and `npx vitest run test/on-end-webhook.test.ts`, get both clean, then stop.
