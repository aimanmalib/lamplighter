import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { baseEnv, type Exec, type ExecResult } from './exec.js';
import { SHA40 } from './json.js';
import type { LineRange } from './lcov.js';
import { stopStrays as realStopStrays } from './strays.js';

/** A workspace problem. The message names the git subcommand and exit code, never a host path. */
export class WorkspaceError extends Error {
  /** Output of a failed operator command, with the workspace path replaced by `.`. */
  readonly output: string | undefined;

  constructor(message: string, output?: string) {
    super(message);
    this.name = 'WorkspaceError';
    this.output = output;
  }
}

export interface WorkspaceOptions {
  /** Absolute folder of the clone. */
  dir: string;
  url: string;
  baseBranch: string;
  /** Shell command that installs the target's dependencies. */
  install: string;
  commandTimeoutMs: number;
  gitTimeoutMs: number;
  committer: { name: string; email: string };
  exec: Exec;
  /** Source of `PATH`, `HOME` and `LANG`; nothing else is passed on. */
  env?: Record<string, string | undefined>;
  stopStrays?: (dir: string) => Promise<number>;
}

export type FileStatus = 'A' | 'M' | 'D' | 'T';

export interface FileChange {
  /** Repository-relative path. */
  file: string;
  status: FileStatus;
  added: number;
  deleted: number;
  binary: boolean;
}

export interface CommandResult {
  ok: boolean;
  output: string;
  /** It ran longer than `commandTimeoutMs` and was killed; then it says nothing about the code. */
  timedOut: boolean;
}

const INSTALL_MARKER = 'lamplighter-installed';
const SNAPSHOT_INDEX = 'lamplighter-snapshot-index';
const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;
const CREW_REF = /^refs\/lamplighter\/[A-Za-z0-9._/-]+$/;
const STATUSES: ReadonlySet<string> = new Set(['A', 'M', 'D', 'T']);
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/;
const DIFF_FLAGS = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];

function assertSha(sha: string): void {
  if (!SHA40.test(sha)) throw new WorkspaceError('not a full commit sha');
}

function hasBadRefParts(name: string): boolean {
  return name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.lock') || name.includes('/.');
}

function assertCrewRef(ref: string): void {
  if (!CREW_REF.test(ref) || hasBadRefParts(ref)) throw new WorkspaceError('the ref must be a valid name below refs/lamplighter/');
}

function assertRelativeFile(file: string): void {
  const parts = file.split(/[/\\]/);
  if (file === '' || isAbsolute(file) || file.includes('\0') || parts.includes('..')) {
    throw new WorkspaceError('file arguments must be repository-relative paths inside the workspace');
  }
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

function splitZ(text: string): string[] {
  const parts = text.split('\0');
  if (parts.at(-1) === '') parts.pop();
  return parts;
}

function count(text: string): number {
  return text === '-' ? 0 : Number(text);
}

/** One clone of the target, reused for every task. */
export class Workspace {
  readonly dir: string;
  private readonly opts: WorkspaceOptions;
  private readonly env: Record<string, string | undefined>;
  private readonly stopStrays: (dir: string) => Promise<number>;

  constructor(opts: WorkspaceOptions) {
    if (!isAbsolute(opts.dir)) throw new WorkspaceError('the workspace folder must be an absolute path');
    if (!SAFE_BRANCH.test(opts.baseBranch) || opts.baseBranch.startsWith('-') || hasBadRefParts(opts.baseBranch)) {
      throw new WorkspaceError('the base branch name is not allowed');
    }
    this.opts = opts;
    this.dir = resolve(opts.dir);
    this.env = opts.env ?? process.env;
    this.stopStrays = opts.stopStrays ?? ((dir) => realStopStrays(dir));
  }

  private gitDir(...parts: string[]): string {
    return join(this.dir, '.git', ...parts);
  }

  private async git(args: string[], options: { cwd?: string; env?: Record<string, string>; okCodes?: ReadonlySet<number> } = {}): Promise<ExecResult> {
    const what = `git ${args[0] ?? ''}`;
    const result = await this.opts.exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: options.cwd ?? this.dir,
      env: { ...baseEnv(this.env), GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', ...options.env },
      timeoutMs: this.opts.gitTimeoutMs,
    });
    if (result.timedOut) throw new WorkspaceError(`${what} timed out`);
    const ok = result.code === 0 || (result.code !== null && options.okCodes?.has(result.code) === true);
    if (!ok) throw new WorkspaceError(`${what} failed (exit ${result.code ?? result.signal ?? 'unknown'})`);
    return result;
  }

  private async revParse(spec: string): Promise<string> {
    const sha = (await this.git(['rev-parse', '--verify', '--quiet', spec])).stdout.trim();
    if (!SHA40.test(sha)) throw new WorkspaceError('git rev-parse did not print a sha');
    return sha;
  }

  /** Clones the target when there is no clone yet, then installs its dependencies once. */
  async ensure(): Promise<void> {
    if (!existsSync(join(this.dir, '.git'))) await this.cloneFresh();
    const marker = this.gitDir(INSTALL_MARKER);
    if (existsSync(marker)) return;
    const result = await this.run(this.opts.install);
    if (!result.ok) throw new WorkspaceError('the install command failed', result.output);
    writeFileSync(marker, this.opts.install);
  }

  private async cloneFresh(): Promise<void> {
    const parent = dirname(this.dir);
    mkdirSync(parent, { recursive: true });
    const prefix = `.${basename(this.dir)}.clone-`;
    for (const name of readdirSync(parent)) {
      if (name.startsWith(prefix)) rmSync(join(parent, name), { recursive: true, force: true });
    }
    const temp = join(parent, `${prefix}${randomBytes(6).toString('hex')}`);
    try {
      await this.git(['clone', '--no-tags', '--branch', this.opts.baseBranch, '--', this.opts.url, temp], { cwd: parent });
      rmSync(this.dir, { recursive: true, force: true });
      renameSync(temp, this.dir);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  /** Fetches the base branch into `refs/remotes/origin/<base>` and returns its sha. */
  async fetchBase(): Promise<string> {
    const remoteRef = `refs/remotes/origin/${this.opts.baseBranch}`;
    await this.git(['fetch', '--no-tags', 'origin', `+refs/heads/${this.opts.baseBranch}:${remoteRef}`]);
    return this.revParse(`${remoteRef}^{commit}`);
  }

  /** Stops stray processes and puts the working tree exactly at `sha`; ignored files stay. */
  async checkout(sha: string): Promise<void> {
    assertSha(sha);
    await this.stopStrays(this.dir);
    rmSync(this.gitDir('index.lock'), { force: true });
    await this.git(['checkout', '--force', '--detach', sha]);
    await this.git(['reset', '--hard', sha]);
    await this.git(['clean', '-ffd']);
  }

  /**
   * Records the whole working tree as one commit on `parent`, whatever happened to HEAD or the index, points `ref`
   * at it and checks it out. Returns `undefined`, after checking `parent` out, when nothing changed.
   */
  async snapshot(input: { parent: string; message: string; ref: string }): Promise<string | undefined> {
    assertSha(input.parent);
    assertCrewRef(input.ref);
    await this.stopStrays(this.dir);
    const index = this.gitDir(SNAPSHOT_INDEX);
    rmSync(index, { force: true });
    rmSync(`${index}.lock`, { force: true });
    const env = { GIT_INDEX_FILE: index };
    let tree: string;
    try {
      await this.git(['read-tree', input.parent], { env });
      await this.git(['add', '-A'], { env });
      tree = (await this.git(['write-tree'], { env })).stdout.trim();
    } finally {
      rmSync(index, { force: true });
    }
    if (!SHA40.test(tree)) throw new WorkspaceError('git write-tree did not print a tree');
    if (tree === (await this.revParse(`${input.parent}^{tree}`))) {
      await this.checkout(input.parent);
      return undefined;
    }
    const sha = await this.commitTree(tree, input.parent, input.message);
    await this.git(['update-ref', input.ref, sha]);
    await this.checkout(sha);
    return sha;
  }

  private async commitTree(tree: string, parent: string, message: string): Promise<string> {
    const { name, email } = this.opts.committer;
    const env = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
    const sha = (await this.git(['commit-tree', '--no-gpg-sign', tree, '-p', parent, '-m', message], { env })).stdout.trim();
    if (!SHA40.test(sha)) throw new WorkspaceError('git commit-tree did not print a sha');
    return sha;
  }

  /** The commit `ref` points at, or `undefined` when it does not exist. */
  async resolve(ref: string): Promise<string | undefined> {
    if (!SAFE_BRANCH.test(ref) || ref.startsWith('-') || ref.includes('..')) throw new WorkspaceError('the ref name is not allowed');
    const result = await this.git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { okCodes: new Set([1]) });
    const sha = result.stdout.trim();
    return result.code === 0 && SHA40.test(sha) ? sha : undefined;
  }

  /** The full commit message of `sha`. */
  async message(sha: string): Promise<string> {
    assertSha(sha);
    const raw = (await this.git(['cat-file', 'commit', sha])).stdout;
    const start = raw.indexOf('\n\n');
    return start === -1 ? '' : raw.slice(start + 2);
  }

  /** The text of `file` at commit `sha`. */
  async show(sha: string, file: string): Promise<string> {
    assertSha(sha);
    assertRelativeFile(file);
    const listing = (await this.git(['ls-tree', '-z', sha, '--', file])).stdout;
    const entry = splitZ(listing).find((line) => line.slice(line.indexOf('\t') + 1) === file);
    const [, type, blob] = (entry ?? '').split('\t')[0]?.split(' ') ?? [];
    if (type !== 'blob' || blob === undefined) throw new WorkspaceError(`${file} is not a file in commit ${sha.slice(0, 12)}`);
    return (await this.git(['cat-file', 'blob', blob])).stdout;
  }

  /** Every file changed between two commits, renames split into a deletion and an addition. */
  async changes(from: string, to: string): Promise<FileChange[]> {
    assertSha(from);
    assertSha(to);
    const names = splitZ((await this.git(['diff', ...DIFF_FLAGS, '-z', '--name-status', from, to])).stdout);
    const stats = splitZ((await this.git(['diff', ...DIFF_FLAGS, '-z', '--numstat', from, to])).stdout);
    const counts = new Map<string, { added: number; deleted: number; binary: boolean }>();
    for (const line of stats) {
      const [added = '', deleted = '', ...rest] = line.split('\t');
      counts.set(rest.join('\t'), { added: count(added), deleted: count(deleted), binary: added === '-' });
    }
    const out: FileChange[] = [];
    for (let i = 0; i + 1 < names.length; i += 2) {
      const status = names[i] ?? '';
      const file = names[i + 1] ?? '';
      if (!STATUSES.has(status)) throw new WorkspaceError(`git diff reported status ${status} for ${file}`);
      const stat = counts.get(file) ?? { added: 0, deleted: 0, binary: false };
      out.push({ file, status: status as FileStatus, ...stat });
    }
    return out;
  }

  /** The old side of every hunk of `file`; a pure insertion after old line n is `{ start: n, end: n + 1 }`. */
  async oldRanges(from: string, to: string, file: string): Promise<LineRange[]> {
    assertSha(from);
    assertSha(to);
    assertRelativeFile(file);
    const diff = (await this.git(['diff', ...DIFF_FLAGS, '-U0', from, to, '--', file])).stdout;
    const out: LineRange[] = [];
    for (const line of diff.split('\n')) {
      const match = HUNK.exec(line);
      if (match === null) continue;
      const start = Number(match[1]);
      const length = match[2] === undefined ? 1 : Number(match[2]);
      out.push(length === 0 ? { start, end: start + 1 } : { start, end: start + length - 1 });
    }
    return out;
  }

  /** The text of every line `to` adds to any file compared with `from`, in diff order. */
  async addedLines(from: string, to: string): Promise<string[]> {
    assertSha(from);
    assertSha(to);
    const diff = (await this.git(['diff', ...DIFF_FLAGS, '-U0', from, to])).stdout;
    const out: string[] = [];
    let inHunk = false;
    for (const line of diff.split('\n')) {
      if (line.startsWith('diff --git ')) inHunk = false;
      else if (line.startsWith('@@ ')) inHunk = true;
      else if (inHunk && line.startsWith('+')) out.push(line.slice(1));
    }
    return out;
  }

  /** Runs an operator's command through `/bin/sh -c` in the workspace, with `CI=1` and no token. */
  async run(command: string, secrets?: readonly string[]): Promise<CommandResult> {
    const result = await this.opts.exec('/bin/sh', ['-c', command], {
      cwd: this.dir,
      env: { ...baseEnv(this.env), CI: '1' },
      timeoutMs: this.opts.commandTimeoutMs,
      ...(secrets === undefined ? {} : { secrets }),
    });
    return { ok: result.code === 0 && !result.timedOut, output: this.hidePaths(result.stdout + result.stderr), timedOut: result.timedOut };
  }

  private hidePaths(text: string): string {
    const dirs = new Set([this.dir]);
    try {
      dirs.add(realpathSync(this.dir));
    } catch {
      // The folder does not exist (yet); its given path is enough.
    }
    let out = text;
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) out = out.replaceAll(dir, '.');
    return out;
  }

  /** The absolute path of `relativePath`, refused when it or its real folder leaves the workspace. */
  private inside(relativePath: string): string {
    const path = resolve(this.dir, relativePath);
    if (isAbsolute(relativePath) || !isInside(this.dir, path)) throw new WorkspaceError('refusing a path outside the workspace');
    let realParent: string;
    try {
      realParent = realpathSync(dirname(path));
    } catch {
      return path;
    }
    const realDir = realpathSync(this.dir);
    if (realParent !== realDir && !isInside(realDir, realParent)) throw new WorkspaceError('refusing a path outside the workspace');
    return path;
  }

  /** Deletes one file below the workspace; a missing file is fine. */
  remove(relativePath: string): void {
    const path = this.inside(relativePath);
    try {
      unlinkSync(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw new WorkspaceError(`cannot remove ${relativePath} (${code ?? 'error'})`);
    }
  }

  /** The text of one file below the workspace, or `undefined` when it does not exist. */
  read(relativePath: string): string | undefined {
    const path = this.inside(relativePath);
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      return undefined;
    }
    if (!isInside(realpathSync(this.dir), real)) throw new WorkspaceError('refusing a path outside the workspace');
    try {
      return readFileSync(real, 'utf8');
    } catch (error) {
      throw new WorkspaceError(`cannot read ${relativePath} (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  }
}
