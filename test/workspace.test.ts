import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from '../src/exec.js';
import { Workspace, WorkspaceError, type WorkspaceOptions } from '../src/workspace.js';
import { REAL_CLONE_LIMIT_MS } from './target-repo.js';

vi.setConfig({ testTimeout: REAL_CLONE_LIMIT_MS, hookTimeout: REAL_CLONE_LIMIT_MS });

let root: string;
let home: string;
let origin: string;
let seed: string;
let dir: string;
let strayCalls: number;

const LINES = Array.from({ length: 10 }, (_, i) => `const l${i + 1} = ${i + 1};`);

/** The test process's environment without any inherited `GIT_*` variable, with an empty home. */
function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_') && value !== undefined) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Seed',
    GIT_AUTHOR_EMAIL: 'seed@test.invalid',
    GIT_COMMITTER_NAME: 'Seed',
    GIT_COMMITTER_EMAIL: 'seed@test.invalid',
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd, env: gitEnv(), encoding: 'utf8' }).trim();
}

function write(base: string, file: string, text: string): void {
  mkdirSync(join(base, file, '..'), { recursive: true });
  writeFileSync(join(base, file), text);
}

function workspace(overrides: Partial<WorkspaceOptions> = {}): Workspace {
  return new Workspace({
    dir,
    url: origin,
    baseBranch: 'main',
    install: 'mkdir -p node_modules && echo run >> node_modules/installs',
    commandTimeoutMs: 10_000,
    gitTimeoutMs: 10_000,
    committer: { name: 'Crew Test', email: 'crew@test.invalid' },
    exec: runCommand,
    env: { PATH: process.env.PATH, HOME: home, GIT_DIR: join(root, 'nowhere'), GH_TOKEN: 'gh-secret-token' },
    stopStrays: async () => {
      strayCalls += 1;
      return 0;
    },
    ...overrides,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-workspace-'));
  home = join(root, 'home');
  origin = join(root, 'origin.git');
  seed = join(root, 'seed');
  dir = join(root, 'state', 'ws');
  strayCalls = 0;
  mkdirSync(home);
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'init', '--quiet', '-b', 'main', seed);
  write(seed, '.gitignore', 'node_modules/\n');
  write(seed, 'lib/a.js', `${LINES.join('\n')}\n`);
  write(seed, 'lib/b.js', 'export const b = 1;\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '--quiet', '-m', 'seed');
  git(seed, 'push', '--quiet', origin, 'main');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function ready(): Promise<{ ws: Workspace; base: string }> {
  const ws = workspace();
  await ws.ensure();
  const base = await ws.fetchBase();
  await ws.checkout(base);
  return { ws, base };
}

describe('Workspace.ensure', () => {
  it('clones once, installs once and leaves no temporary folder', async () => {
    const ws = workspace();
    await ws.ensure();
    write(dir, 'untracked.txt', 'kept');
    await ws.ensure();
    expect(readFileSync(join(dir, 'node_modules', 'installs'), 'utf8')).toBe('run\n');
    expect(existsSync(join(dir, 'untracked.txt'))).toBe(true);
    expect(readdirSync(join(root, 'state'))).toEqual(['ws']);
  });

  it('replaces a half clone and removes leftover temporary folders', async () => {
    write(dir, 'half/file.txt', 'partial');
    write(join(root, 'state'), '.ws.clone-old/x', 'old');
    await workspace().ensure();
    expect(existsSync(join(dir, 'half'))).toBe(false);
    expect(existsSync(join(dir, 'lib', 'a.js'))).toBe(true);
    expect(readdirSync(join(root, 'state'))).toEqual(['ws']);
  });

  it('reports a failed install with its output and installs again next time', async () => {
    const failing = workspace({ install: 'echo "broken in $PWD" >&2; exit 4' });
    const error = await failing.ensure().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceError);
    expect((error as WorkspaceError).message).toBe('the install command failed');
    expect((error as WorkspaceError).output).toBe('broken in .\n');
    await workspace().ensure();
    expect(readFileSync(join(dir, 'node_modules', 'installs'), 'utf8')).toBe('run\n');
  });

  it('names the git subcommand and exit code, never a path', async () => {
    const error = await workspace({ url: join(root, 'missing.git') }).ensure().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceError);
    expect((error as Error).message).toMatch(/^git clone failed \(exit \d+\)$/);
    expect(existsSync(dir)).toBe(false);
  });

  it('rejects a relative folder and an unsafe base branch', () => {
    expect(() => workspace({ dir: 'ws' })).toThrow(WorkspaceError);
    expect(() => workspace({ baseBranch: '--upload-pack=x' })).toThrow('the base branch name is not allowed');
  });
});

describe('Workspace git operations', () => {
  it('fetches the newest base sha', async () => {
    const { ws, base } = await ready();
    expect(base).toBe(git(seed, 'rev-parse', 'HEAD'));
    write(seed, 'lib/c.js', 'export const c = 3;\n');
    git(seed, 'add', '-A');
    git(seed, 'commit', '--quiet', '-m', 'second');
    git(seed, 'push', '--quiet', origin, 'main');
    expect(await ws.fetchBase()).toBe(git(seed, 'rev-parse', 'HEAD'));
  });

  it('snapshots an agent that made its own commits, deleted a file and left a new one untracked', async () => {
    const { ws, base } = await ready();
    write(dir, 'lib/a.js', `${LINES.slice(0, 9).join('\n')}\nconst changed = 1;\n`);
    git(dir, 'commit', '--quiet', '-am', 'agent one');
    unlinkSync(join(dir, 'lib', 'b.js'));
    git(dir, 'commit', '--quiet', '-am', 'agent two');
    git(dir, 'checkout', '--quiet', '-b', 'agent-branch');
    write(dir, 'lib/new.js', 'export const n = 1;\nexport const m = 2;\n');
    const sha = await ws.snapshot({ parent: base, message: 'fix: one\n\nbody', ref: 'refs/lamplighter/t1/fix' });
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(git(dir, 'rev-parse', `${sha}^`)).toBe(base);
    expect(git(dir, 'rev-list', '--count', `${base}..${sha}`)).toBe('1');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(sha);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', sha!)).toBe('Crew Test <crew@test.invalid>|Crew Test <crew@test.invalid>');
    expect(await ws.resolve('refs/lamplighter/t1/fix')).toBe(sha);
    expect(await ws.message(sha!)).toBe('fix: one\n\nbody\n');
    const changes = await ws.changes(base, sha!);
    expect(changes.sort((x, y) => x.file.localeCompare(y.file))).toEqual([
      { file: 'lib/a.js', status: 'M', added: 1, deleted: 1, binary: false },
      { file: 'lib/b.js', status: 'D', added: 0, deleted: 1, binary: false },
      { file: 'lib/new.js', status: 'A', added: 2, deleted: 0, binary: false },
    ]);
    expect(await ws.show(sha!, 'lib/new.js')).toBe('export const n = 1;\nexport const m = 2;\n');
    expect(await ws.show(base, 'lib/b.js')).toBe('export const b = 1;\n');
  });

  it('returns undefined for an agent that changed nothing, even after committing nothing new', async () => {
    const { ws, base } = await ready();
    write(dir, 'node_modules/cache.txt', 'ignored');
    git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'empty');
    expect(await ws.snapshot({ parent: base, message: 'nothing', ref: 'refs/lamplighter/t2/fix' })).toBeUndefined();
    expect(await ws.resolve('refs/lamplighter/t2/fix')).toBeUndefined();
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(base);
  });

  it('reports binary and type changes', async () => {
    const { ws, base } = await ready();
    writeFileSync(join(dir, 'lib', 'bin.dat'), Buffer.from([0, 1, 2, 0, 255]));
    unlinkSync(join(dir, 'lib', 'b.js'));
    symlinkSync('a.js', join(dir, 'lib', 'b.js'));
    const sha = await ws.snapshot({ parent: base, message: 'bin', ref: 'refs/lamplighter/t3/pin' });
    const changes = await ws.changes(base, sha!);
    expect(changes.find((c) => c.file === 'lib/bin.dat')).toEqual({ file: 'lib/bin.dat', status: 'A', added: 0, deleted: 0, binary: true });
    expect(changes.find((c) => c.file === 'lib/b.js')?.status).toBe('T');
  });

  it('lists the old side of every hunk', async () => {
    const { ws, base } = await ready();
    const next = [...LINES];
    next[2] = 'const changed = 3;';
    next.splice(8, 1);
    next.splice(7, 0, 'const inserted = 0;');
    write(dir, 'lib/a.js', `${next.join('\n')}\n`);
    const sha = await ws.snapshot({ parent: base, message: 'edit', ref: 'refs/lamplighter/t4/fix' });
    expect(await ws.oldRanges(base, sha!, 'lib/a.js')).toEqual([
      { start: 3, end: 3 },
      { start: 7, end: 8 },
      { start: 9, end: 9 },
    ]);
    expect(await ws.oldRanges(base, sha!, 'lib/b.js')).toEqual([]);
  });

  it('lists the added lines of every file, even ones that look like diff headers', async () => {
    const { ws, base } = await ready();
    const next = [...LINES];
    next[2] = '++ const x = 3; // NOSONAR';
    write(dir, 'lib/a.js', `${next.join('\n')}\n`);
    write(dir, 'lib/c.js', '// @ts-ignore\n');
    unlinkSync(join(dir, 'lib', 'b.js'));
    const sha = await ws.snapshot({ parent: base, message: 'edit', ref: 'refs/lamplighter/t6/fix' });
    expect(await ws.addedLines(base, sha!)).toEqual(['++ const x = 3; // NOSONAR', '// @ts-ignore']);
    expect(await ws.addedLines(base, base)).toEqual([]);
    await expect(ws.addedLines(base, 'HEAD')).rejects.toThrow('not a full commit sha');
  });

  it('checks out over a dirty tree, keeps the ignored folder and ignores a stale index.lock', async () => {
    const { ws, base } = await ready();
    write(dir, 'lib/a.js', 'dirty\n');
    write(dir, 'lib/stray.js', 'stray\n');
    write(dir, 'junk/deep/file.txt', 'junk\n');
    write(dir, 'node_modules/keep.txt', 'keep\n');
    writeFileSync(join(dir, '.git', 'index.lock'), '');
    const calls = strayCalls;
    await ws.checkout(base);
    expect(strayCalls).toBe(calls + 1);
    expect(readFileSync(join(dir, 'lib', 'a.js'), 'utf8')).toBe(`${LINES.join('\n')}\n`);
    expect(existsSync(join(dir, 'lib', 'stray.js'))).toBe(false);
    expect(existsSync(join(dir, 'junk'))).toBe(false);
    expect(readFileSync(join(dir, 'node_modules', 'keep.txt'), 'utf8')).toBe('keep\n');
    expect(existsSync(join(dir, '.git', 'index.lock'))).toBe(false);
  });

  it('never runs a repository hook', async () => {
    const { ws, base } = await ready();
    const marker = join(root, 'hook-ran');
    for (const hook of ['post-checkout', 'reference-transaction', 'pre-commit']) {
      const file = join(dir, '.git', 'hooks', hook);
      writeFileSync(file, `#!/bin/sh\necho ${hook} >> "${marker}"\n`);
      chmodSync(file, 0o755);
    }
    git(dir, 'checkout', '--quiet', '--detach', base);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    write(dir, 'lib/c.js', 'export const c = 1;\n');
    const sha = await ws.snapshot({ parent: base, message: 'hooks', ref: 'refs/lamplighter/t5/fix' });
    await ws.checkout(base);
    await ws.checkout(sha!);
    expect(existsSync(marker)).toBe(false);
  });

  it('validates shas, refs and file arguments', async () => {
    const { ws, base } = await ready();
    await expect(ws.checkout('HEAD')).rejects.toThrow('not a full commit sha');
    await expect(ws.snapshot({ parent: base, message: 'x', ref: 'refs/heads/main' })).rejects.toThrow(/refs\/lamplighter\//);
    await expect(ws.snapshot({ parent: base, message: 'x', ref: 'refs/lamplighter/../heads/main' })).rejects.toThrow(WorkspaceError);
    await expect(ws.show(base, '../outside')).rejects.toThrow(WorkspaceError);
    await expect(ws.show(base, 'lib/none.js')).rejects.toThrow('lib/none.js is not a file');
    await expect(ws.oldRanges(base, base, '/etc/passwd')).rejects.toThrow(WorkspaceError);
    await expect(ws.resolve('--all')).rejects.toThrow(WorkspaceError);
    expect(await ws.resolve('refs/lamplighter/none')).toBeUndefined();
    expect(await ws.resolve('refs/remotes/origin/main')).toBe(base);
  });
});

describe('Workspace.run', () => {
  it('runs through /bin/sh with CI=1, no token, and the folder shown as .', async () => {
    const { ws } = await ready();
    const result = await ws.run('echo "at $(pwd)/lib"; echo "CI=$CI token=[$GH_TOKEN] gitdir=[$GIT_DIR]"; echo hunter2 >&2', ['hunter2']);
    expect(result).toEqual({ ok: true, output: 'at ./lib\nCI=1 token=[] gitdir=[]\n***\n', timedOut: false });
  });

  it('is not ok on a non-zero exit or a timeout, and says which', async () => {
    await ready();
    expect(await workspace().run('exit 3')).toEqual({ ok: false, output: '', timedOut: false });
    const slow = await workspace({ commandTimeoutMs: 200 }).run('sleep 5');
    expect(slow).toMatchObject({ ok: false, timedOut: true });
  });
});

describe('Workspace files', () => {
  it('reads and removes files below the folder only', async () => {
    const { ws } = await ready();
    expect(ws.read('lib/b.js')).toBe('export const b = 1;\n');
    expect(ws.read('lib/none.js')).toBeUndefined();
    ws.remove('lib/b.js');
    expect(existsSync(join(dir, 'lib', 'b.js'))).toBe(false);
    expect(() => ws.remove('lib/b.js')).not.toThrow();
    writeFileSync(join(root, 'secret.txt'), 'secret');
    symlinkSync(root, join(dir, 'out'));
    symlinkSync(join(root, 'secret.txt'), join(dir, 'secret-link'));
    for (const path of ['../secret.txt', join(root, 'secret.txt'), 'out/secret.txt', '.', '']) {
      expect(() => ws.read(path)).toThrow('refusing a path outside the workspace');
      expect(() => ws.remove(path)).toThrow('refusing a path outside the workspace');
    }
    expect(() => ws.read('secret-link')).toThrow('refusing a path outside the workspace');
    ws.remove('secret-link');
    expect(readFileSync(join(root, 'secret.txt'), 'utf8')).toBe('secret');
  });
});
