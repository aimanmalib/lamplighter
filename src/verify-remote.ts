import type { GitHub } from './github.js';
import { inPool } from './pool.js';
import type { SonarClient } from './sonar.js';
import { safeMessage } from './steps.js';
import type { Check, MergeRecord, NightWindow } from './verify.js';

/** What `verify` asks; tests pass fakes. */
export interface RemoteDeps {
  sonar: Pick<SonarClient, 'pullRequest' | 'issue'>;
  github: Pick<GitHub, 'viewPullRequest' | 'mergedPullRequests'>;
}

export interface RemoteInput {
  merges: readonly MergeRecord[];
  window: NightWindow;
  /** The target's base branch. */
  branch: string;
  deps: RemoteDeps;
}

/** Questions in flight at the same time. */
export const PARALLEL = 4;
/** GitHub's times have whole seconds. */
const SLACK_MS = 1000;
const SHORT_SHA = 12;
const NOT_ASKED = 'not asked (--offline)';

function pass(id: string, text: string): Check {
  return { id, status: 'pass', text };
}

function fail(id: string, text: string): Check {
  return { id, status: 'fail', text };
}

function short(sha: string | null | undefined): string {
  return typeof sha === 'string' && sha !== '' ? sha.slice(0, SHORT_SHA) : 'no commit';
}

function prNumber(merge: MergeRecord): string {
  return merge.pullRequest === null ? '?' : String(merge.pullRequest);
}

/** A question that got no answer is a failure with the reason, never a pass. */
async function asked(id: string, question: () => Promise<Check>): Promise<Check> {
  try {
    return await question();
  } catch (error) {
    return fail(id, `no answer: ${safeMessage(error)}`);
  }
}

function gateCheck(merge: MergeRecord, deps: RemoteDeps): Promise<Check> {
  const id = `gate #${prNumber(merge)}`;
  return asked(id, async () => {
    if (merge.pullRequest === null) return fail(id, 'the journal names no pull request');
    const entry = await deps.sonar.pullRequest(String(merge.pullRequest));
    if (entry === undefined) return fail(id, `SonarQube does not list pull request ${merge.pullRequest}`);
    if (entry.qualityGateStatus !== 'OK') return fail(id, `SonarQube says the gate is ${entry.qualityGateStatus ?? 'unknown'}`);
    if (entry.commitSha !== merge.revision) {
      return fail(id, `SonarQube analysed ${short(entry.commitSha)}, the journal merged ${short(merge.revision)}`);
    }
    return pass(id, `gate OK on ${short(merge.revision)}`);
  });
}

function mergeCheck(merge: MergeRecord, deps: RemoteDeps): Promise<Check> {
  const id = `merge #${prNumber(merge)}`;
  return asked(id, async () => {
    if (merge.pullRequest === null) return fail(id, 'the journal names no pull request');
    const view = await deps.github.viewPullRequest(merge.pullRequest);
    if (view.state !== 'MERGED') return fail(id, `GitHub says the pull request is ${view.state}`);
    if (view.headSha !== merge.revision) return fail(id, `GitHub's head is ${short(view.headSha)}, the journal's ${short(merge.revision)}`);
    if (view.mergeSha !== merge.mergeSha) {
      return fail(id, `GitHub merged it as ${short(view.mergeSha)}, the journal says ${short(merge.mergeSha)}`);
    }
    return pass(id, `merged as ${short(merge.mergeSha)}, head ${short(merge.revision)}`);
  });
}

function issueCheck(merge: MergeRecord, input: RemoteInput): Promise<Check> {
  const id = `issue #${prNumber(merge)}`;
  return asked(id, async () => {
    const found = await input.deps.sonar.issue(merge.issue, { branch: input.branch });
    if (found === undefined) return fail(id, `SonarQube does not know issue ${merge.issue} on ${input.branch}`);
    if (!found.open) {
      const how = found.resolution === undefined ? found.status : found.status.concat(' ', found.resolution);
      return pass(id, `issue ${merge.issue} is ${how} on ${input.branch}`);
    }
    if (!merge.confirmed) {
      return { id, status: 'note', text: `issue ${merge.issue} is still open on ${input.branch}; the report lists the merge as not confirmed` };
    }
    return fail(id, `issue ${merge.issue} is still open on ${input.branch}, but the report counts it as fixed`);
  });
}

function numbers(list: Iterable<number>): string {
  return [...list]
    .sort((a, b) => a - b)
    .map((n) => '#'.concat(String(n)))
    .join(', ');
}

function unlistedCheck(input: RemoteInput): Promise<Check> {
  const id = 'unlisted';
  return asked(id, async () => {
    const start = Date.parse(input.window.start ?? '');
    const end = Date.parse(input.window.end ?? '');
    if (Number.isNaN(start) || Number.isNaN(end)) return fail(id, 'the journal does not say when the night began and ended');
    const from = start - SLACK_MS;
    const to = end + SLACK_MS;
    const listed = await input.deps.github.mergedPullRequests(new Date(from), new Date(to));
    const remote = new Set<number>();
    for (const pr of listed) {
      const at = Date.parse(pr.mergedAt);
      if (at >= from && at <= to) remote.add(pr.number);
    }
    const journal = new Set<number>();
    for (const merge of input.merges) if (merge.pullRequest !== null) journal.add(merge.pullRequest);
    const unknown = [...remote].filter((n) => !journal.has(n));
    const missing = [...journal].filter((n) => !remote.has(n));
    if (unknown.length > 0) return fail(id, `merged into ${input.branch} during the night, unknown to the journal: ${numbers(unknown)}`);
    if (missing.length > 0) return fail(id, `in the journal, but not merged into ${input.branch} during the night: ${numbers(missing)}`);
    return pass(id, `${remote.size} pull requests merged into ${input.branch} during the night, all of them in the journal`);
  });
}

function noMerges(): Check[] {
  return ['gate', 'merge', 'issue'].map((id) => pass(id, 'no merges'));
}

/** The checks that ask SonarQube and GitHub: three per merge, then `unlisted`; at most `PARALLEL` at a time. */
export async function remoteChecks(input: RemoteInput): Promise<Check[]> {
  const jobs: Array<() => Promise<Check>> = [];
  for (const merge of input.merges) {
    jobs.push(
      () => gateCheck(merge, input.deps),
      () => mergeCheck(merge, input.deps),
      () => issueCheck(merge, input),
    );
  }
  jobs.push(() => unlistedCheck(input));
  const checks = await inPool(jobs, PARALLEL);
  return input.merges.length === 0 ? [...noMerges(), ...checks] : checks;
}

/** The same checks, skipped: nothing is asked. */
export function skippedRemote(merges: readonly MergeRecord[]): Check[] {
  const skipped = (id: string): Check => ({ id, status: 'skipped', text: NOT_ASKED });
  const perMerge = merges.flatMap((m) => [skipped(`gate #${prNumber(m)}`), skipped(`merge #${prNumber(m)}`), skipped(`issue #${prNumber(m)}`)]);
  const head = merges.length === 0 ? noMerges() : perMerge;
  return [...head, skipped('unlisted')];
}
