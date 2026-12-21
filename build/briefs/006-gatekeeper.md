# Brief 006 — the Gatekeeper: no merge without a fresh gate receipt

Module five of **Lamplighter**, part one. Read `docs/decisions/0009` and `0010`, `src/steps.ts`, `src/github.ts`, `src/sonar.ts` (`GateReceipt`, `receipt`), `src/agents/verifier.ts` (what step `verify` hands over and what `record` needs),
`src/journal.ts` (`once`), `test/helpers.ts`, `test/verifier.test.ts` and `test/github.test.ts`. This headless run has NO network. Do not commit, do not touch `docs/`, `build/`, `README.md`, `package.json`, `scripts/`, `locales/`.
Write files only with your file tools; in the shell run only the two check commands at the end.

Hard rules: Node 22 ESM, TypeScript strict, `.js` import suffix, files ≤ 400 lines, English, changing values live in `lamplighter.config.json`. SonarQube analyses this with a strict profile: cognitive complexity ≤ 15 per function, a `Set` for
membership lists, `for…of`, `.at(-1)`, `replaceAll`, `??=`, no nested ternaries, no nested template literals, `node:` imports, no more than 7 parameters.

## 1. Config

`limits.maxReceiptAgeSeconds`: integer 1 to 60 (the schema enforces the maximum), value 60, required, in the config type, the schema (with a description) and `lamplighter.config.json`. Extend `test/config.test.ts`: 61 and 0 are refused.

## 2. `src/github.ts`

Make the private `gh(args, what)` method public, with one sentence of documentation: it runs the GitHub CLI for this repository. Nothing else there changes. `GitHub` still has no merge method.

## 3. `src/agents/gatekeeper.ts`

```ts
export type RefusalCode = 'receipt' | 'stale' | 'gate' | 'revision' | 'state';
export class GatekeeperError extends Error { readonly code: RefusalCode }
export interface Merged { pullRequest: number; url: string; mergeSha: string; mergedAt: string | null; revision: string }
export class Gatekeeper {
  constructor(opts: { config; github: Pick<GitHub, 'viewPullRequest' | 'gh' | 'assertOrigin'>; now?: () => Date });
  merge(pr: number, receipt: GateReceipt): Promise<Merged>;
}
export function createGatekeeper(opts: { config; github; sonar: Pick<SonarClient, 'receipt'>; journal: Pick<Journal, 'append' | 'entries'>; now? }): { merge: StepHandler };
```

`Gatekeeper.merge` is the ONLY place in the code base that merges. It trusts no type: the receipt may be `undefined`, an empty object or forged JSON at run time. In this order, each refusal a `GatekeeperError`, and no `gh` call that changes anything before all of them passed:
1. `receipt`: not a record, or `pullRequest` is not `String(pr)`, or `revision` is not a full sha, or `analysisKey` is empty or not a string, or `fetchedAt` is not a date.
2. `gate`: `status` is not exactly `OK`.
3. `assertOrigin()`, then `viewPullRequest(pr)`: `state` when it is not `OPEN`; `revision` when its head sha is not `receipt.revision`.
4. `stale`: the age (now − `fetchedAt`) is negative or more than `limits.maxReceiptAgeSeconds`. Checked last, right before the merge, so the time spent on the calls above counts.
Then `gh pr merge <n> --repo <target.repo> --squash --match-head-commit <receipt.revision>` (GitHub itself refuses when the head moved in between). Never `--admin`, `--auto`, `--delete-branch`. Then view it again: it must be `MERGED` with a merge sha, else throw a plain `Error`.

`createGatekeeper` gives the handler of step `merge`:
- From `results.verify` read `pullRequest` (integer), `taskId` (string), `headSha` (sha). Anything missing → throw.
- One effect `merge`:
  - `act`: `sonar.receipt(String(pr), taskId)` is read NOW (the Verifier's older receipt is never reused). `receipt.revision` must equal `headSha`, else `GatekeeperError` `revision`. Journal it as event `gate.receipt`, actor `gatekeeper`, before the merge:
    `{ label: issue.key, pullRequest, analysis: receipt.analysisKey, revision, status, fetchedAt, executedAt }` (never a field named `analysisKey` in the journal). Then `gatekeeper.merge(pr, receipt)`. Result = `Merged` + `analysis`, `gate: 'OK'`, `fetchedAt`, `executedAt`.
  - `reconcile` (after a crash): `viewPullRequest`; not `MERGED` → `undefined`. Merged: the last journalled `gate.receipt` of this label and pull request with status `OK` and `revision` equal to the pull request's head sha → the same result shape from it. Merged without such a receipt means somebody else merged it: return `{ foreign: true, url }`.
- Outcome: a `foreign` result → `needs-you`, reason `Pull request <n> was merged by someone else, without a gate receipt from this night.` A `GatekeeperError` with code `gate`, `revision` or `state` → `needs-you` with its message and `data { pullRequest, url }`; codes `receipt` and `stale`, and every other error, are thrown on (the
  night retries the step and a fresh receipt is read). Success → `done` with the result. A refusal is a decision, so catch it around `ctx.effect`; the journal keeps `effect.failed`.
- Messages are one plain sentence a person reads in the morning report, short shas (12), no path, no token.

## 4. Tried and undone attempts

The morning report lists attempts the crew threw away, but the journal does not hold why. In `src/agents/fixer.ts` `runAttempts`, for every attempt that did not lead to an accepted commit (no commit, or a failed check), append `attempt.refused`, actor `fixer`:
`{ label: issue.key, step: plan.kind, attempt: n, reason }`. After a crash the handler runs again, so do not append when the journal already holds the same label, step and attempt. The reason passes through `safeMessage`. Not for `BUDGET_USED`.

## 5. Tests (vitest, no network), `test/gatekeeper.test.ts`

Fakes for GitHub (records every `gh` call, state changes to MERGED on `pr merge`), a real `Journal`, `runTask` or a small `StepContext` as `test/verifier.test.ts` does. Cover, each asserting that no `pr merge` call was made: no receipt (`undefined`, `{}`), a receipt for another pull request, status `ERROR` and `NONE`, 61 s old, from the future, exactly 60 s old is accepted, time
passing during `viewPullRequest` counts, revision not the head, a closed pull request. And: the exact merge arguments; a merge that reports success but is not `MERGED` throws; the receipt is journalled before the merge call; the step reads a fresh receipt; a crash after the merge landed and before `effect.done` (fresh handler on a reopened journal) does not merge
twice and returns the same data; a crash before the merge merges once; merged by someone else → `needs-you`; `stale` is thrown, `gate` is `needs-you`; `mergeSha` is a full sha `record` accepts; no `analysisKey` field in any journal line. A test that reads every file below `src/` and finds the merge command (`'pr', 'merge'`, `pr merge`, `/merge`) only in
`src/agents/gatekeeper.ts`. In `test/fixer.test.ts`: `attempt.refused` is written once per refused attempt, also when the handler runs again after a crash. Expected values are set in the tests, never read from the shipped config.

## Done when

Run ONLY `npx tsc --noEmit` and `npx vitest run test/gatekeeper.test.ts test/fixer.test.ts test/github.test.ts test/config.test.ts test/verifier.test.ts`, get both clean, then stop. No mutation checks. Report the last lines and anything in this brief you could not follow.
