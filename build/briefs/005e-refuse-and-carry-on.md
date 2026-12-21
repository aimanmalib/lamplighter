# Brief 005e — a refused command must not end a Tirion run

Measured on 2026-12-22: in `fail-on-ask` mode one shell command that needs approval (a harmless read with `$(…)` was enough) ends the whole run with exit code 1; two pin attempts of a real issue were lost that way. A `PermissionRequest` hook that answers `deny` refuses the same command, tells the agent why, and lets the run go on. Nothing more is allowed than before.

Read `src/tirion.ts`, `test/tirion.test.ts`, the two prompts in `src/agents/fixer.ts` and `test/fixer.test.ts`. Same hard rules as brief 005 (strict SonarQube profile, no nested template literals, no new dependency). Change only these four files. Write files ONLY with your file tools; in the shell run ONLY the two check commands at the end, one per call, no pipes or redirects, plus plain read-only `grep`, `sed -n`, `ls`, `cat`.

1. `src/tirion.ts`: export `REFUSAL_MESSAGE` = `Nobody is here to approve this, so it was refused. Read and write with your file tools, run only the command you were given, exactly as written, and carry on.` and `denyHooks(message = REFUSAL_MESSAGE): string`, the JSON text of
   `{ hooks: { PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command }] }] } }` where `command` is `printf %s '<json>'` and `<json>` is `{ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } }`. The JSON sits in single quotes for `/bin/sh`: a message with a single quote must still arrive intact (escape it).
   `TirionFixer.args` adds `--hooks-config`, `denyHooks()` after the permission mode, which stays `fail-on-ask`.
2. `src/agents/fixer.ts`, both prompts: after the rule about the only allowed command, add the rule `- Read and search with your file tools, not with the shell; anything else in the shell is refused.`
3. Tests: `denyHooks()` parses; its command, run for real with `/bin/sh -c`, prints JSON with `behavior` `deny` and the exact message, also for a message holding `'`, `"`, `%` and `\`; `args` holds the flag and still `fail-on-ask`; no `allow` anywhere in the hook document; both prompts hold the new rule.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/tirion.test.ts test/fixer.test.ts`, get both clean, then stop. Report the last lines and anything you could not follow.
