import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blameCounts, gitEnv, ledgerCommand, sessionOf, shareText } from '../src/ledger.js';
import { testConfig } from './helpers.js';

let root: string;
let repo: string;
const SESSION = 'sess_a1b2c3d4';

function git(cwd: string, args: string[]): string {
  // No GIT_* variable of the test runner (a hook sets GIT_DIR, for one) may point git at another repository.
  return execFileSync(
    'git',
    ['-c', 'user.name=Ledger Test', '-c', 'user.email=ledger@test.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args],
    { cwd, env: gitEnv(process.env), encoding: 'utf8' },
  );
}

function write(file: string, text: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
}

function lines(n: number, tag: string): string {
  return Array.from({ length: n }, (_, i) => `export const ${tag}${i} = ${i};\n`).join('');
}

function commit(message: string): void {
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', message]);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-ledger-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q']);
  write('src/a.ts', lines(6, 'a'));
  write('src/agents/b.ts', lines(4, 'b'));
  // A squash merge: the trailer sits in the middle of the message.
  commit(`Add a and b (#3)\n\n* first part\n\nTirion-Session: ${SESSION}\nOutcome: done\n\n* second part`);
  write('src/c.ts', lines(2, 'c'));
  write('README.md', lines(30, 'r'));
  commit('Hand fix of c');
  write('src/d.ts', lines(1, 'd'));
  commit('Empty session value\n\nTirion-Session: \n');
});

afterAll(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

function results(files: Record<string, string>): void {
  const dir = join(repo, 'build', 'tirion');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
}

const GOOD = JSON.stringify({
  session_id: SESSION,
  outcome: { status: 'completed' },
  tools: { calls: 12 },
  usage: { session: { estimated_usd_micros: 1_234_567 } },
});

async function ledger(minTirionShare: number, cwd = repo): Promise<{ code: number; out: string[] }> {
  const config = testConfig();
  config.ledger = { minTirionShare };
  const out: string[] = [];
  // A GIT_DIR that would break every git call unless it is removed.
  const env = { ...process.env, GIT_DIR: join(root, 'nowhere'), GIT_INDEX_FILE: join(root, 'nowhere-index') };
  const code = await ledgerCommand({ cwd, config, out: (line) => out.push(line), env });
  return { code, out };
}

beforeEach(() => {
  results({ '001-first.json': GOOD, '001-first.session-requests.json': '{ not read' });
});

describe('ledger helpers', () => {
  it('finds the session anywhere in the message, never an empty one', () => {
    expect(sessionOf(`subject\n\nbody\nTirion-Session: ${SESSION}\nmore`)).toBe(SESSION);
    expect(sessionOf('subject\n\nTirion-Session: \n')).toBeUndefined();
    expect(sessionOf('subject\n\nTirion-Session: sess_\n')).toBeUndefined();
    expect(sessionOf('subject mentions Tirion-Session: sess_x inline')).toBeUndefined();
  });

  it('rounds the share down to one decimal', () => {
    expect(shareText(10, 13)).toBe('76.9 %');
    expect(shareText(2, 3)).toBe('66.6 %');
    expect(shareText(0, 0)).toBe('0.0 %');
  });

  it('counts blamed lines per commit', () => {
    const sha = 'a'.repeat(40);
    const text = [`${sha} 1 1 2`, 'author X', '\tline one', `${sha} 2 2`, 'author X', '\tline two'].join('\n');
    expect(blameCounts(text)).toEqual(new Map([[sha, 2]]));
  });
});

describe('ledger', () => {
  it('counts the lines per group and passes at the threshold', async () => {
    const { code, out } = await ledger(0.75);
    expect(out).toContain('src/         6 of 9 lines by Tirion, 66.6 %');
    expect(out).toContain('src/agents/  4 of 4 lines by Tirion, 100.0 %');
    expect(out.some((l) => l.startsWith('total: 10 of 13 lines, Tirion share 76.9 %'))).toBe(true);
    expect(out).toContain('A squashed commit counts as a whole; hand edits are listed in docs/BUILD-LEDGER.md.');
    expect(out.some((l) => l.endsWith('Hand fix of c (2 lines)'))).toBe(true);
    expect(out.some((l) => l.endsWith('Empty session value (1 lines)'))).toBe(true);
    expect(out).toContain(`  ${SESSION}  001-first  completed, 12 tool calls, $1.23`);
    expect(out).toContain('total cost of the sessions: $1.23');
    expect(out.at(-1)).toBe('ledger passed');
    expect(code).toBe(0);
  });

  it('fails below the threshold', async () => {
    const { code, out } = await ledger(0.8);
    expect(out.at(-1)).toBe('ledger failed');
    expect(code).toBe(1);
  });

  it('fails when a session named in a commit has no result file', async () => {
    results({});
    const { code, out } = await ledger(0.5);
    expect(out).toContain(`session named in a commit without a result file: ${SESSION}`);
    expect(code).toBe(1);
  });

  it('names a broken result file and goes on', async () => {
    results({ '001-first.json': GOOD, '002-broken.json': '{ nope', '003-none.json': '{"outcome":{"status":"failed"}}' });
    const { code, out } = await ledger(0.5);
    expect(out).toContain('result file without a readable session: 002-broken.json');
    expect(out).toContain('result file without a readable session: 003-none.json');
    expect(code).toBe(0);
  });

  it('works from a folder inside the repository', async () => {
    const { code } = await ledger(0.5, join(repo, 'src'));
    expect(code).toBe(0);
  });

  it('says the history is incomplete in a shallow clone', async () => {
    const shallow = join(root, 'shallow');
    git(root, ['clone', '-q', '--depth', '1', `file://${repo}`, shallow]);
    const { code, out } = await ledger(0.5, shallow);
    expect(code).toBe(2);
    expect(out[0]).toMatch(/shallow clone: the history is incomplete/);
  });
});
