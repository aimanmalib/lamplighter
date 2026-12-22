# Brief 022b — fixes from SonarQube on pull request 19

No network, no commit. Files: `demo/run.sh`, `test/demo.test.ts`. Write files only with your file tools.

SonarQube refused the pull request (`new_security_rating` 3):

- `shell:S6505` `demo/run.sh` line 62: omitting `--ignore-scripts` allows lifecycle scripts to run during package installation. Add `--ignore-scripts` to that `npm ci`. The demo needs only `tsc` and `node`, so no package has to run a script. Update the expected command in the test.
- `typescript:S5906` `test/demo.test.ts` line 201: use `expect(r.calls).toHaveLength(4)`.

Change nothing else.

## Done when

Run ONLY `bash -n demo/run.sh` and `npx vitest run test/demo.test.ts`, get both clean, then stop.
