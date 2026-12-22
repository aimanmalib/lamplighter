import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCommand } from '../src/exec.js';
import { GitHub, GitHubError, githubRepoOf, toPullRequest } from '../src/github.js';
import { fakeExec, type FakeAnswer, type RecordedCall } from './helpers.js';

const REPO = 'crew-owner/target';
const GH_TOKEN = 'ghp_secret_token_value';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

let root: string;
let work: string;
let bare: string;
let env: Record<string, string>;

/** The test's git environment: no inherited GIT_* variable, a private HOME. */
function gitEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('GIT_')) out[k] = v;
  return { ...out, HOME: join(root, 'home'), GIT_CONFIG_NOSYSTEM: '1' };
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, env: gitEnv(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-github-'));
  work = join(root, 'work');
  bare = join(root, 'remote.git');
  mkdirSync(join(root, 'home'));
  mkdirSync(work);
  git(root, 'init', '--bare', '-b', 'main', bare);
  git(work, 'init', '-b', 'main');
  writeFileSync(join(work, 'a.txt'), 'a\n');
  git(work, 'add', 'a.txt');
  git(work, 'commit', '-m', 'first');
  git(work, 'remote', 'add', 'origin', bare);
  env = { PATH: process.env.PATH ?? '', HOME: join(root, 'home'), GH_TOKEN, GIT_DIR: 'must-not-pass' };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Real git for everything except the origin URL answer and gh. */
function client(urls: string[], gh: (call: RecordedCall) => FakeAnswer | undefined = () => ({})) {
  const fake = fakeExec((call) => {
    if (call.command === 'gh-test') return gh(call);
    if (call.args.slice(0, 2).join(' ') === 'remote get-url') return { stdout: `${urls.join('\n')}\n` };
    return () => runCommand(call.command, call.args, call.opts);
  });
  const hub = new GitHub({ repo: REPO, baseBranch: 'main', branchPrefix: 'crew/', command: 'gh-test', cwd: work, timeoutMs: 10_000, exec: fake.exec, env });
  return { hub, calls: fake.calls };
}

function assertNoToken(calls: RecordedCall[]): void {
  for (const call of calls) {
    expect(JSON.stringify(call.args)).not.toContain(GH_TOKEN);
    if (call.command === 'git') expect(call.opts.env.GH_TOKEN).toBeUndefined();
    expect(Object.keys(call.opts.env).filter((k) => k.startsWith('GIT_'))).toEqual(call.command === 'git' ? ['GIT_TERMINAL_PROMPT'] : []);
  }
}

const OWN = `https://github.com/${REPO}.git`;

describe('assertOrigin', () => {
  it('accepts https and ssh forms of the crew repository', async () => {
    for (const url of [OWN, `git@github.com:${REPO}.git`, `ssh://git@github.com/${REPO}`, `https://x-access@github.com/${REPO}/`]) {
      await expect(client([url]).hub.assertOrigin()).resolves.toBeUndefined();
    }
  });

  it('refuses an upstream URL, also as a second push URL, and a missing github URL', async () => {
    await expect(client(['https://github.com/markdown-it/markdown-it.git']).hub.assertOrigin()).rejects.toThrow(GitHubError);
    await expect(client([OWN, 'git@github.com:markdown-it/markdown-it.git']).hub.assertOrigin()).rejects.toThrow(/another GitHub repository/);
    await expect(client([OWN, 'https://github.com/evil']).hub.assertOrigin()).rejects.toThrow(/another GitHub repository/);
    await expect(client(['https://gitlab.com/crew-owner/target.git']).hub.assertOrigin()).rejects.toThrow(/does not push/);
    await expect(client([]).hub.assertOrigin()).rejects.toThrow(/does not push/);
  });

  it('parses repository URLs', () => {
    expect(githubRepoOf('git@github.com:a/b.git')).toBe('a/b');
    expect(githubRepoOf('https://example.com/a/b')).toBeUndefined();
  });
});

describe('branches and pushes', () => {
  it('names branches without collisions between keys that differ in case', () => {
    const { hub } = client([OWN]);
    const lower = hub.branchName('AZ_x-1');
    expect(lower).toMatch(/^crew\/az-x-1-[0-9a-f]{8}$/);
    expect(hub.branchName('az_x-1')).not.toBe(lower);
    expect(hub.branchName('AZ_x-1')).toBe(lower);
  });

  it('pushes once, then sees the remote already matches', async () => {
    const { hub, calls } = client([OWN]);
    const head = await hub.headSha();
    expect(await hub.remoteSha('crew/fix-1')).toBeUndefined();
    expect(await hub.ensurePushed('crew/fix-1')).toEqual({ sha: head, pushed: true });
    expect(git(bare, 'rev-parse', 'refs/heads/crew/fix-1')).toBe(head);
    expect(await hub.ensurePushed('crew/fix-1')).toEqual({ sha: head, pushed: false });
    const pushes = calls.filter((c) => c.args[0] === 'push');
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.args).toEqual(['push', 'origin', 'HEAD:refs/heads/crew/fix-1']);
    assertNoToken(calls);
  });

  it('lists only the crew branches on origin with one ls-remote', async () => {
    const { hub, calls } = client([OWN]);
    git(work, 'push', '--quiet', 'origin', 'HEAD:refs/heads/crew/fix-1', 'HEAD:refs/heads/crew/fix-2', 'HEAD:refs/heads/feature/x', 'HEAD:refs/heads/main');
    git(work, 'push', '--quiet', 'origin', 'HEAD:refs/tags/crew/t');
    expect(await hub.crewBranches()).toEqual(new Set(['crew/fix-1', 'crew/fix-2']));
    expect(calls.map((c) => c.args)).toEqual([['ls-remote', '--heads', 'origin']]);
    assertNoToken(calls);
  });

  it('refuses the base branch, a branch without the prefix and a foreign origin', async () => {
    const { hub, calls } = client([OWN]);
    await expect(hub.ensurePushed('main')).rejects.toThrow(GitHubError);
    await expect(hub.ensurePushed('feature/x')).rejects.toThrow(/crew\/\*/);
    await expect(hub.ensurePushed('crew/../x')).rejects.toThrow(/not allowed/);
    expect(calls).toHaveLength(0);
    const upstream = client(['https://github.com/markdown-it/markdown-it']);
    await expect(upstream.hub.ensurePushed('crew/fix-1')).rejects.toThrow(GitHubError);
    expect(upstream.calls.some((c) => c.args[0] === 'push')).toBe(false);
  });

  it('throws when git fails and when the remote does not match after a push', async () => {
    const failing = fakeExec((call) => (call.args[0] === 'remote' ? { stdout: OWN } : { code: 128 }));
    const hub = new GitHub({ repo: REPO, baseBranch: 'main', branchPrefix: 'crew/', command: 'gh-test', cwd: work, timeoutMs: 1000, exec: failing.exec, env });
    await expect(hub.headSha()).rejects.toThrow(/git rev-parse failed \(exit 128\)/);
    const liar = fakeExec((call) => {
      if (call.args[0] === 'remote') return { stdout: OWN };
      if (call.args[0] === 'rev-parse') return { stdout: `${SHA_A}\n` };
      if (call.args[0] === 'ls-remote') return { stdout: `${SHA_B}\trefs/heads/crew/x\n` };
      return {};
    });
    const lying = new GitHub({ repo: REPO, baseBranch: 'main', branchPrefix: 'crew/', command: 'gh-test', cwd: work, timeoutMs: 1000, exec: liar.exec, env });
    await expect(lying.ensurePushed('crew/x')).rejects.toThrow(/does not match HEAD/);
    const slow = fakeExec(() => ({ timedOut: true, code: null, signal: 'SIGKILL' }));
    const slowHub = new GitHub({ repo: REPO, baseBranch: 'main', branchPrefix: 'crew/', command: 'gh-test', cwd: work, timeoutMs: 1000, exec: slow.exec, env });
    await expect(slowHub.headSha()).rejects.toThrow(/timed out/);
    const garbage = fakeExec(() => ({ stdout: 'not-a-sha' }));
    const garbageHub = new GitHub({ repo: REPO, baseBranch: 'main', branchPrefix: 'crew/', command: 'gh-test', cwd: work, timeoutMs: 1000, exec: garbage.exec, env });
    await expect(garbageHub.headSha()).rejects.toThrow(/did not print a sha/);
  });
});

const pr = (number: number, state: string, extra: Record<string, unknown> = {}) => ({
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  state,
  headRefOid: SHA_A,
  mergedAt: null,
  mergeCommit: null,
  ...extra,
});

describe('pull requests', () => {
  it('prefers an open pull request, then a merged one, ignoring closed ones', async () => {
    let list: unknown[] = [pr(1, 'CLOSED'), pr(2, 'MERGED', { mergedAt: '2026-12-22T01:00:00Z', mergeCommit: { oid: SHA_B } }), pr(3, 'OPEN')];
    const { hub, calls } = client([OWN], () => ({ stdout: JSON.stringify(list) }));
    expect((await hub.findPullRequest('crew/x'))?.number).toBe(3);
    expect(calls[0]!.args).toEqual([
      'pr', 'list', '--repo', REPO, '--head', 'crew/x', '--base', 'main', '--state', 'all',
      '--json', 'number,url,state,headRefOid,mergedAt,mergeCommit', '--limit', '20',
    ]);
    expect(calls[0]!.opts.env).toMatchObject({ GH_TOKEN, GH_PROMPT_DISABLED: '1' });
    expect(calls[0]!.opts.secrets).toEqual([GH_TOKEN]);
    list = list.slice(0, 2);
    expect(await hub.findPullRequest('crew/x')).toEqual({
      number: 2, url: `https://github.com/${REPO}/pull/2`, state: 'MERGED', headSha: SHA_A, mergedAt: '2026-12-22T01:00:00Z', mergeSha: SHA_B,
    });
    list = list.slice(0, 1);
    expect(await hub.findPullRequest('crew/x')).toBeUndefined();
    assertNoToken(calls);
  });

  it('views a pull request and validates the JSON', async () => {
    const { hub, calls } = client([OWN], () => ({ stdout: JSON.stringify(pr(5, 'OPEN')) }));
    expect((await hub.viewPullRequest(5)).state).toBe('OPEN');
    expect(calls[0]!.args.slice(0, 5)).toEqual(['pr', 'view', '5', '--repo', REPO]);
    await expect(hub.viewPullRequest(0)).rejects.toThrow(GitHubError);
    expect(() => toPullRequest(pr(1, 'DRAFT'))).toThrow(GitHubError);
    expect(() => toPullRequest({ ...pr(1, 'OPEN'), headRefOid: 'abc' })).toThrow(/head sha/);
    expect(() => toPullRequest({ ...pr(1, 'MERGED'), mergeCommit: { oid: 'x' } })).toThrow(/merge sha/);
    expect(() => toPullRequest('nope')).toThrow(GitHubError);
    const bad = client([OWN], () => ({ stdout: '{' }));
    await expect(bad.hub.findPullRequest('crew/x')).rejects.toThrow(/malformed JSON/);
  });

  it('creates a pull request once when called twice', async () => {
    const created: unknown[] = [];
    const { hub, calls } = client([OWN], (call) => {
      if (call.args[1] === 'create') {
        created.push(pr(9, 'OPEN'));
        return { stdout: 'https://github.com/x/pull/9\n' };
      }
      return { stdout: JSON.stringify(created) };
    });
    const input = { branch: 'crew/x', title: 'Fix S1481', body: 'Body' };
    expect(await hub.ensurePullRequest(input)).toMatchObject({ number: 9, created: true });
    expect(await hub.ensurePullRequest(input)).toMatchObject({ number: 9, created: false });
    const creates = calls.filter((c) => c.args[1] === 'create');
    expect(creates).toHaveLength(1);
    expect(creates[0]!.args).toEqual(['pr', 'create', '--repo', REPO, '--base', 'main', '--head', 'crew/x', '--title', 'Fix S1481', '--body', 'Body']);
    await expect(hub.ensurePullRequest({ ...input, branch: 'main' })).rejects.toThrow(GitHubError);
    assertNoToken(calls);
  });

  it('throws when the created pull request cannot be found', async () => {
    const { hub } = client([OWN], () => ({ stdout: '[]' }));
    await expect(hub.ensurePullRequest({ branch: 'crew/x', title: 't', body: 'b' })).rejects.toThrow(/no pull request exists/);
  });

  it('omits GH_TOKEN when it is not set', async () => {
    env = { PATH: process.env.PATH ?? '' };
    const { hub, calls } = client([OWN], () => ({ stdout: '[]' }));
    await hub.findPullRequest('crew/x');
    expect(calls[0]!.opts.env).toEqual({ PATH: process.env.PATH ?? '', GH_PROMPT_DISABLED: '1' });
    expect(calls[0]!.opts.secrets).toEqual([]);
  });
});

describe('merged pull requests', () => {
  const merged = (number: number, headRefName: string, mergedAt: string) => ({ number, headRefName, mergedAt });

  it('lists the merges into the base branch within the window, oldest first', async () => {
    const list = [merged(7, 'crew/b', '2026-12-21T16:00:00Z'), merged(5, 'crew/a', '2026-12-21T15:00:00Z'), merged(9, 'late', '2026-12-22T01:00:01Z')];
    const { hub, calls } = client([OWN], () => ({ stdout: JSON.stringify(list) }));
    const since = new Date('2026-12-21T14:00:00.500Z');
    const until = new Date('2026-12-22T01:00:00.200Z');
    expect(await hub.mergedPullRequests(since, until)).toEqual([
      { number: 5, headBranch: 'crew/a', mergedAt: '2026-12-21T15:00:00Z' },
      { number: 7, headBranch: 'crew/b', mergedAt: '2026-12-21T16:00:00Z' },
    ]);
    expect(calls[0]!.args).toEqual([
      'pr', 'list', '--repo', REPO, '--base', 'main', '--state', 'merged',
      '--search', 'merged:2026-12-21T14:00:00Z..2026-12-22T01:00:01Z', '--json', 'number,headRefName,mergedAt', '--limit', '1000',
    ]);
    assertNoToken(calls);
  });

  it('refuses malformed answers and a list that may be cut off', async () => {
    const window: [Date, Date] = [new Date('2026-12-21T14:00:00Z'), new Date('2026-12-22T02:00:00Z')];
    let stdout = JSON.stringify([{ number: 1, headRefName: 'x' }]);
    const { hub } = client([OWN], () => ({ stdout }));
    await expect(hub.mergedPullRequests(...window)).rejects.toThrow(/malformed merged pull request/);
    stdout = JSON.stringify([merged(1, 'x', 'yesterday')]);
    await expect(hub.mergedPullRequests(...window)).rejects.toThrow(/malformed merged pull request/);
    stdout = '{';
    await expect(hub.mergedPullRequests(...window)).rejects.toThrow(/malformed JSON/);
    stdout = JSON.stringify(Array.from({ length: 1000 }, (_, i) => merged(i + 1, 'x', '2026-12-21T15:00:00Z')));
    await expect(hub.mergedPullRequests(...window)).rejects.toThrow(/cut off/);
  });
});
