import type { LamplighterConfig } from '../config.js';
import type { GitHub, PullRequest } from '../github.js';
import type { Journal, JsonObject } from '../journal.js';
import { integerField, isRecord, SHA40, stringField } from '../json.js';
import type { GateReceipt, SonarClient } from '../sonar.js';
import { STEP_ACTORS, type StepContext, type StepHandler, type StepOutcome } from '../steps.js';

/** Why the Gatekeeper refused a merge. */
export type RefusalCode = 'receipt' | 'stale' | 'gate' | 'revision' | 'state';

/** A refused merge; the message is one sentence for the morning report. */
export class GatekeeperError extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.name = 'GatekeeperError';
    this.code = code;
  }
}

export interface Merged {
  pullRequest: number;
  url: string;
  mergeSha: string;
  mergedAt: string | null;
  revision: string;
}

export type GatekeeperGitHub = Pick<GitHub, 'viewPullRequest' | 'gh' | 'assertOrigin'>;

export interface GatekeeperOptions {
  config: LamplighterConfig;
  github: GatekeeperGitHub;
  now?: () => Date;
}

export interface GatekeeperStepOptions extends GatekeeperOptions {
  sonar: Pick<SonarClient, 'receipt'>;
  journal: Pick<Journal, 'append' | 'entries'>;
}

/** Refusals that a person has to look at; the others are thrown so the night reads a fresh receipt. */
const NEEDS_YOU: ReadonlySet<RefusalCode> = new Set(['gate', 'revision', 'state']);
const READABLE_WORD = /^[A-Z_]{1,20}$/;
const ACTOR = STEP_ACTORS.merge;

function short(sha: unknown): string {
  return typeof sha === 'string' && SHA40.test(sha) ? sha.slice(0, 12) : 'an unreadable commit';
}

function word(value: unknown): string {
  return typeof value === 'string' && READABLE_WORD.test(value) ? value : 'unreadable';
}

/** The receipt is a record for pull request `pr`, with a full sha, an analysis key and a date. */
function isWellFormed(pr: number, raw: unknown): raw is GateReceipt {
  if (!isRecord(raw) || !Number.isInteger(pr) || pr < 1) return false;
  if (stringField(raw, 'pullRequest') !== String(pr)) return false;
  const revision = stringField(raw, 'revision');
  if (revision === undefined || !SHA40.test(revision)) return false;
  const analysisKey = stringField(raw, 'analysisKey');
  if (analysisKey === undefined || analysisKey === '') return false;
  const fetchedAt = stringField(raw, 'fetchedAt');
  return fetchedAt !== undefined && !Number.isNaN(Date.parse(fetchedAt));
}

/** The only place in Lamplighter that merges a pull request. */
export class Gatekeeper {
  private readonly config: LamplighterConfig;
  private readonly github: GatekeeperGitHub;
  private readonly now: () => Date;

  constructor(opts: GatekeeperOptions) {
    this.config = opts.config;
    this.github = opts.github;
    this.now = opts.now ?? (() => new Date());
  }

  /** Squash-merges pull request `pr` on a fresh, green receipt for its head commit; refuses otherwise. */
  async merge(pr: number, receipt: GateReceipt): Promise<Merged> {
    const raw: unknown = receipt;
    if (!isWellFormed(pr, raw)) throw new GatekeeperError('receipt', `There is no valid gate receipt for pull request ${pr}.`);
    if (raw.status !== 'OK') {
      throw new GatekeeperError('gate', `The quality gate of pull request ${pr} is ${word(raw.status)}, so it was not merged.`);
    }
    await this.github.assertOrigin();
    const open = await this.github.viewPullRequest(pr);
    if (open.state !== 'OPEN') throw new GatekeeperError('state', `Pull request ${pr} is ${open.state}, not open, so it was not merged.`);
    if (open.headSha !== raw.revision) {
      throw new GatekeeperError(
        'revision',
        `The head of pull request ${pr} is ${short(open.headSha)}, not the analysed commit ${short(raw.revision)}, so it was not merged.`,
      );
    }
    this.checkAge(pr, raw.fetchedAt);
    const args = ['pr', 'merge', String(pr), '--repo', this.config.target.repo, '--squash', '--match-head-commit', raw.revision];
    await this.github.gh(args, 'gh pr merge');
    const after = await this.github.viewPullRequest(pr);
    if (after.state !== 'MERGED' || after.mergeSha === undefined) {
      throw new Error(`GitHub accepted the merge of pull request ${pr}, but it is ${after.state} without a merge commit.`);
    }
    return { pullRequest: pr, url: after.url, mergeSha: after.mergeSha, mergedAt: after.mergedAt ?? null, revision: raw.revision };
  }

  private checkAge(pr: number, fetchedAt: string): void {
    const max = this.config.limits.maxReceiptAgeSeconds;
    const ageMs = this.now().getTime() - Date.parse(fetchedAt);
    if (ageMs < 0) throw new GatekeeperError('stale', `The gate receipt of pull request ${pr} is dated in the future, so it was not merged.`);
    if (ageMs > max * 1000) {
      const seconds = Math.floor(ageMs / 1000);
      throw new GatekeeperError('stale', `The gate receipt of pull request ${pr} is ${seconds} seconds old, more than ${max}, so it was not merged.`);
    }
  }
}

interface HandedOver {
  pullRequest: number;
  taskId: string;
  headSha: string;
  url: string;
}

function handedOver(ctx: StepContext, repo: string): HandedOver {
  const verify = ctx.results.verify;
  if (verify === undefined) throw new Error('step verify handed over nothing');
  const pullRequest = integerField(verify, 'pullRequest');
  const taskId = stringField(verify, 'taskId');
  const headSha = stringField(verify, 'headSha');
  if (pullRequest === undefined || pullRequest < 1) throw new Error('step verify handed over no pull request');
  if (taskId === undefined || taskId === '') throw new Error('step verify handed over no analysis task');
  if (headSha === undefined || !SHA40.test(headSha)) throw new Error('step verify handed over no head commit');
  const url = stringField(verify, 'url') ?? `https://github.com/${repo}/pull/${pullRequest}`;
  return { pullRequest, taskId, headSha, url };
}

function mergedResult(merged: Merged, receipt: { analysis?: unknown; fetchedAt?: unknown; executedAt?: unknown }): JsonObject {
  return {
    pullRequest: merged.pullRequest,
    url: merged.url,
    mergeSha: merged.mergeSha,
    mergedAt: merged.mergedAt,
    revision: merged.revision,
    analysis: String(receipt.analysis),
    gate: 'OK',
    fetchedAt: String(receipt.fetchedAt),
    executedAt: String(receipt.executedAt),
  };
}

async function act(opts: GatekeeperStepOptions, gatekeeper: Gatekeeper, ctx: StepContext, handed: HandedOver): Promise<JsonObject> {
  const { pullRequest, taskId, headSha } = handed;
  const receipt = await opts.sonar.receipt(String(pullRequest), taskId);
  if (receipt.revision !== headSha) {
    throw new GatekeeperError(
      'revision',
      `SonarQube analysed ${short(receipt.revision)} on pull request ${pullRequest}, not its head ${short(headSha)}, so it was not merged.`,
    );
  }
  const journalled = {
    label: ctx.task.issue.key,
    pullRequest,
    analysis: receipt.analysisKey ?? null,
    revision: receipt.revision,
    status: receipt.status ?? null,
    fetchedAt: receipt.fetchedAt ?? null,
    executedAt: receipt.executedAt ?? null,
  };
  opts.journal.append(ACTOR, 'gate.receipt', journalled);
  const merged = await gatekeeper.merge(pullRequest, receipt);
  return mergedResult(merged, journalled);
}

/** The last journalled green receipt of this label and pull request for commit `head`. */
function journalledReceipt(opts: GatekeeperStepOptions, label: string, pullRequest: number, head: string): JsonObject | undefined {
  return opts.journal
    .entries()
    .findLast(
      (e) =>
        e.event === 'gate.receipt' &&
        e.data.label === label &&
        e.data.pullRequest === pullRequest &&
        e.data.status === 'OK' &&
        e.data.revision === head,
    )?.data;
}

async function reconcile(opts: GatekeeperStepOptions, ctx: StepContext, handed: HandedOver): Promise<JsonObject | undefined> {
  const { pullRequest } = handed;
  const view: PullRequest = await opts.github.viewPullRequest(pullRequest);
  if (view.state !== 'MERGED') return undefined;
  const receipt = journalledReceipt(opts, ctx.task.issue.key, pullRequest, view.headSha);
  if (receipt === undefined) return { foreign: true, url: view.url };
  if (view.mergeSha === undefined) throw new Error(`Pull request ${pullRequest} is merged but has no merge commit.`);
  const merged: Merged = { pullRequest, url: view.url, mergeSha: view.mergeSha, mergedAt: view.mergedAt ?? null, revision: view.headSha };
  return mergedResult(merged, receipt);
}

async function mergeStep(opts: GatekeeperStepOptions, gatekeeper: Gatekeeper, ctx: StepContext): Promise<StepOutcome> {
  const handed = handedOver(ctx, opts.config.target.repo);
  const { pullRequest, url } = handed;
  let result: JsonObject;
  try {
    result = await ctx.effect<JsonObject>('merge', {
      act: () => act(opts, gatekeeper, ctx, handed),
      reconcile: () => reconcile(opts, ctx, handed),
    });
  } catch (error) {
    if (error instanceof GatekeeperError && NEEDS_YOU.has(error.code)) {
      return { status: 'stop', outcome: 'needs-you', reason: error.message, data: { pullRequest, url } };
    }
    throw error;
  }
  if (result.foreign === true) {
    const reason = `Pull request ${pullRequest} was merged by someone else, without a gate receipt from this night.`;
    return { status: 'stop', outcome: 'needs-you', reason, data: { pullRequest, url: result.url ?? url } };
  }
  return { status: 'done', data: result };
}

/** The handler of step `merge`: a fresh receipt, journalled, then `Gatekeeper.merge`. */
export function createGatekeeper(opts: GatekeeperStepOptions): { merge: StepHandler } {
  const gatekeeper = new Gatekeeper(opts);
  return { merge: (ctx) => mergeStep(opts, gatekeeper, ctx) };
}
