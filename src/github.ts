import { createHash } from 'node:crypto';
import { baseEnv, type Exec, type ExecResult } from './exec.js';
import { integerField, isRecord, parseJson, recordField, SHA40, stringField } from './json.js';

/** A git or GitHub problem. The message never holds a token. */
export class GitHubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitHubError';
  }
}

export type PullRequestState = 'OPEN' | 'CLOSED' | 'MERGED';

export interface PullRequest {
  number: number;
  url: string;
  state: PullRequestState;
  headSha: string;
  mergedAt?: string;
  mergeSha?: string;
}

export interface GitHubOptions {
  repo: string;
  baseBranch: string;
  branchPrefix: string;
  /** The GitHub CLI program. */
  command: string;
  cwd: string;
  timeoutMs: number;
  exec: Exec;
  /** Source of `PATH`, `HOME`, `LANG` and `GH_TOKEN`; nothing else is passed on. */
  env?: Record<string, string | undefined>;
}

/** A pull request merged into the base branch. */
export interface MergedPullRequest {
  number: number;
  headBranch: string;
  mergedAt: string;
}

const PR_FIELDS = 'number,url,state,headRefOid,mergedAt,mergeCommit';
const MERGED_FIELDS = 'number,headRefName,mergedAt';
/** More merged pull requests in one window than this, and the list may be cut off. */
const MERGED_LIMIT = 1000;
const STATES: ReadonlySet<string> = new Set(['OPEN', 'CLOSED', 'MERGED']);
const GITHUB_URL =
  /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i;
const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;

/** `owner/name` of a github.com remote URL, or `undefined` for other URLs. */
export function githubRepoOf(url: string): string | undefined {
  return GITHUB_URL.exec(url.trim())?.[1];
}

function looksLikeGithub(url: string): boolean {
  return /github\.com/i.test(url);
}

/** Validates one `gh pr` JSON object. */
export function toPullRequest(raw: unknown): PullRequest {
  if (!isRecord(raw)) throw new GitHubError('gh returned a malformed pull request');
  const number = integerField(raw, 'number');
  const url = stringField(raw, 'url');
  const state = stringField(raw, 'state');
  const headSha = stringField(raw, 'headRefOid');
  if (number === undefined || url === undefined || state === undefined || !STATES.has(state)) {
    throw new GitHubError('gh returned a malformed pull request');
  }
  if (headSha === undefined || !SHA40.test(headSha)) throw new GitHubError(`pull request #${number} has no valid head sha`);
  const pr: PullRequest = { number, url, state: state as PullRequestState, headSha };
  const mergedAt = stringField(raw, 'mergedAt');
  if (mergedAt !== undefined && mergedAt !== '') pr.mergedAt = mergedAt;
  const mergeCommit = recordField(raw, 'mergeCommit');
  const mergeSha = mergeCommit === undefined ? undefined : stringField(mergeCommit, 'oid');
  if (mergeSha !== undefined) {
    if (!SHA40.test(mergeSha)) throw new GitHubError(`pull request #${number} has no valid merge sha`);
    pr.mergeSha = mergeSha;
  }
  return pr;
}

/** Validates one merged pull request of `gh pr list --json number,headRefName,mergedAt`. */
export function toMergedPullRequest(raw: unknown): MergedPullRequest {
  if (!isRecord(raw)) throw new GitHubError('gh returned a malformed merged pull request');
  const number = integerField(raw, 'number');
  const headBranch = stringField(raw, 'headRefName');
  const mergedAt = stringField(raw, 'mergedAt');
  if (number === undefined || headBranch === undefined || mergedAt === undefined || Number.isNaN(Date.parse(mergedAt))) {
    throw new GitHubError('gh returned a malformed merged pull request');
  }
  return { number, headBranch, mergedAt };
}

/** `2026-12-21T14:00:00Z`: GitHub's search takes whole seconds. */
function searchTime(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

export class GitHub {
  private readonly opts: GitHubOptions;
  private readonly env: Record<string, string | undefined>;

  constructor(opts: GitHubOptions) {
    this.opts = opts;
    this.env = opts.env ?? process.env;
  }

  private ghToken(): string | undefined {
    const token = this.env.GH_TOKEN;
    return token === undefined || token === '' ? undefined : token;
  }

  private async run(command: string, args: string[], env: Record<string, string>, what: string): Promise<ExecResult> {
    const token = this.ghToken();
    const result = await this.opts.exec(command, args, {
      cwd: this.opts.cwd,
      env,
      timeoutMs: this.opts.timeoutMs,
      secrets: token === undefined ? [] : [token],
    });
    if (result.timedOut) throw new GitHubError(`${what} timed out`);
    if (result.code !== 0) throw new GitHubError(`${what} failed (exit ${result.code ?? result.signal ?? 'unknown'})`);
    return result;
  }

  private git(args: string[], what: string): Promise<ExecResult> {
    return this.run('git', args, { ...baseEnv(this.env), GIT_TERMINAL_PROMPT: '0' }, what);
  }

  /** Runs the GitHub CLI for this repository; `what` names the call in errors. */
  gh(args: string[], what: string): Promise<ExecResult> {
    const token = this.ghToken();
    const env: Record<string, string> = { ...baseEnv(this.env), GH_PROMPT_DISABLED: '1' };
    if (token !== undefined) env.GH_TOKEN = token;
    return this.run(this.opts.command, args, env, what);
  }

  /** Every push URL of `origin` must be this repository; at least one must be on github.com. */
  async assertOrigin(): Promise<void> {
    const result = await this.git(['remote', 'get-url', '--push', '--all', 'origin'], 'git remote get-url');
    const urls = result.stdout.split('\n').map((u) => u.trim()).filter((u) => u !== '');
    const want = this.opts.repo.toLowerCase();
    let matched = false;
    for (const url of urls) {
      const repo = githubRepoOf(url)?.toLowerCase();
      if (repo === want) matched = true;
      else if (repo !== undefined || looksLikeGithub(url)) {
        throw new GitHubError(`origin has a push URL for another GitHub repository; only ${this.opts.repo} is allowed`);
      }
    }
    if (!matched) throw new GitHubError(`origin does not push to github.com/${this.opts.repo}`);
  }

  /** Prefix + key in `[a-z0-9-]` + `-` + the first 8 hex digits of SHA-256 of the original key. */
  branchName(issueKey: string): string {
    const slug = issueKey.toLowerCase().replaceAll(/[^a-z0-9-]/g, '-');
    const hash = createHash('sha256').update(issueKey, 'utf8').digest('hex').slice(0, 8);
    return `${this.opts.branchPrefix}${slug}-${hash}`;
  }

  async headSha(): Promise<string> {
    const sha = (await this.git(['rev-parse', 'HEAD'], 'git rev-parse')).stdout.trim();
    if (!SHA40.test(sha)) throw new GitHubError('git rev-parse did not print a sha');
    return sha;
  }

  async remoteSha(branch: string): Promise<string | undefined> {
    this.checkBranchName(branch);
    const ref = `refs/heads/${branch}`;
    const result = await this.git(['ls-remote', 'origin', ref], 'git ls-remote');
    for (const line of result.stdout.split('\n')) {
      const [sha, name] = line.trim().split(/\s+/);
      if (name === ref && sha !== undefined && SHA40.test(sha)) return sha;
    }
    return undefined;
  }

  /** Every branch on origin under `branchPrefix`, from one `git ls-remote --heads origin`. */
  async crewBranches(): Promise<Set<string>> {
    const result = await this.git(['ls-remote', '--heads', 'origin'], 'git ls-remote');
    const out = new Set<string>();
    for (const line of result.stdout.split('\n')) {
      const [sha, ref] = line.trim().split(/\s+/);
      if (sha === undefined || !SHA40.test(sha) || ref?.startsWith('refs/heads/') !== true) continue;
      const name = ref.slice('refs/heads/'.length);
      if (name.startsWith(this.opts.branchPrefix)) out.add(name);
    }
    return out;
  }

  private checkBranchName(branch: string): void {
    if (!SAFE_BRANCH.test(branch) || branch.startsWith('-') || branch.includes('..')) {
      throw new GitHubError('branch name is not allowed');
    }
  }

  private checkCrewBranch(branch: string): void {
    this.checkBranchName(branch);
    if (!branch.startsWith(this.opts.branchPrefix) || branch === this.opts.baseBranch) {
      throw new GitHubError(`refusing branch ${branch}: the crew only uses ${this.opts.branchPrefix}* branches`);
    }
  }

  /** Pushes HEAD to `branch` on origin (never forced) unless it is already there. */
  async ensurePushed(branch: string): Promise<{ sha: string; pushed: boolean }> {
    this.checkCrewBranch(branch);
    await this.assertOrigin();
    const sha = await this.headSha();
    if ((await this.remoteSha(branch)) === sha) return { sha, pushed: false };
    await this.git(['push', 'origin', `HEAD:refs/heads/${branch}`], 'git push');
    if ((await this.remoteSha(branch)) !== sha) throw new GitHubError(`origin ${branch} does not match HEAD after the push`);
    return { sha, pushed: true };
  }

  /** The open pull request from `branch`, else a merged one; closed ones are ignored. */
  async findPullRequest(branch: string): Promise<PullRequest | undefined> {
    this.checkBranchName(branch);
    const args = ['pr', 'list', '--repo', this.opts.repo, '--head', branch, '--base', this.opts.baseBranch];
    args.push('--state', 'all', '--json', PR_FIELDS, '--limit', '20');
    const list = parseJson((await this.gh(args, 'gh pr list')).stdout);
    if (!Array.isArray(list)) throw new GitHubError('gh pr list returned malformed JSON');
    const prs = list.map((raw) => toPullRequest(raw));
    return prs.find((pr) => pr.state === 'OPEN') ?? prs.find((pr) => pr.state === 'MERGED');
  }

  async viewPullRequest(number: number): Promise<PullRequest> {
    if (!Number.isInteger(number) || number < 1) throw new GitHubError('pull request number is not valid');
    const args = ['pr', 'view', String(number), '--repo', this.opts.repo, '--json', PR_FIELDS];
    const raw = parseJson((await this.gh(args, 'gh pr view')).stdout);
    return toPullRequest(raw);
  }

  /** Pull requests merged into the base branch from `since` to `until`, both included, oldest first. */
  async mergedPullRequests(since: Date, until: Date): Promise<MergedPullRequest[]> {
    const from = since.getTime();
    const to = until.getTime();
    const range = `merged:${searchTime(Math.floor(from / 1000) * 1000)}..${searchTime(Math.ceil(to / 1000) * 1000)}`;
    const args = ['pr', 'list', '--repo', this.opts.repo, '--base', this.opts.baseBranch, '--state', 'merged'];
    args.push('--search', range, '--json', MERGED_FIELDS, '--limit', String(MERGED_LIMIT));
    const list = parseJson((await this.gh(args, 'gh pr list')).stdout);
    if (!Array.isArray(list)) throw new GitHubError('gh pr list returned malformed JSON');
    if (list.length >= MERGED_LIMIT) throw new GitHubError(`gh pr list returned ${MERGED_LIMIT} merged pull requests; the list may be cut off`);
    return list
      .map((raw) => toMergedPullRequest(raw))
      .filter((pr) => {
        const at = Date.parse(pr.mergedAt);
        return at >= from && at <= to;
      })
      .sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt) || a.number - b.number);
  }

  /** Returns the existing pull request for `branch`, or opens one. */
  async ensurePullRequest(input: { branch: string; title: string; body: string }): Promise<PullRequest & { created: boolean }> {
    this.checkCrewBranch(input.branch);
    const found = await this.findPullRequest(input.branch);
    if (found !== undefined) return { ...found, created: false };
    const args = ['pr', 'create', '--repo', this.opts.repo, '--base', this.opts.baseBranch, '--head', input.branch];
    args.push('--title', input.title, '--body', input.body);
    await this.gh(args, 'gh pr create');
    const created = await this.findPullRequest(input.branch);
    if (created === undefined) throw new GitHubError(`gh pr create reported success but no pull request exists for ${input.branch}`);
    return { ...created, created: true };
  }
}
