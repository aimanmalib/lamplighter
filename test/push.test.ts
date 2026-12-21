import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/push.sh against stubbed git, gh, npm and npx on a temporary PATH: no network, no real remotes.
const script = resolve('scripts/push.sh');
let root: string;
let bin: string;
let log: string;

function stub(name: string, body: string): void {
  const file = join(bin, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-push-'));
  bin = join(root, 'stub-bin');
  log = join(root, 'calls.log');
  mkdirSync(bin);
  mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
  const scanner = join(root, 'node_modules', '.bin', 'sonar-scanner-npm');
  writeFileSync(scanner, '#!/bin/sh\n');
  chmodSync(scanner, 0o755);
  writeFileSync(join(root, 'sonar-project.properties'), 'sonar.projectKey=x\n');
  const cfg = JSON.parse(readFileSync('lamplighter.config.json', 'utf8'));
  cfg.sonar.organization = 'test-org';
  cfg.sonar.host = 'https://sonar.example';
  cfg.paths.secretsFile = 'secrets.env';
  writeFileSync(join(root, 'cfg.json'), JSON.stringify(cfg));
  stub(
    'git',
    `case "$1 $2" in
  "rev-parse --show-toplevel") echo "$STUB_ROOT" ;;
  "rev-parse --abbrev-ref") echo "$STUB_BRANCH" ;;
  "symbolic-ref --short") [[ -n "\${STUB_ORIGIN_HEAD:-}" ]] && echo "$STUB_ORIGIN_HEAD" || exit 1 ;;
  push*) echo "git $*" >>"$STUB_LOG" ;;
  *) exit 1 ;;
esac`,
  );
  stub('gh', '[[ -n "${STUB_PR:-}" ]] || exit 1\nprintf "%s\\n%s\\n" "$STUB_PR" "$STUB_PR_BASE"');
  stub('npm', 'echo "npm $*" >>"$STUB_LOG"\nexit "${STUB_NPM_EXIT:-0}"');
  stub('npx', 'echo "npx $* token=${SONAR_TOKEN:-unset}" >>"$STUB_LOG"');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(env: Record<string, string | undefined>): { status: number | null; stderr: string; calls: string[] } {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    LAMPLIGHTER_CONFIG: join(root, 'cfg.json'),
    STUB_ROOT: root,
    STUB_LOG: log,
    SONAR_TOKEN: 'secret-token',
    ...env,
  };
  const childEnv = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const result = spawnSync('bash', [script], { cwd: root, encoding: 'utf8', env: childEnv });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { status: result.status, stderr: result.stderr, calls };
}

const common = '-Dsonar.host.url=https://sonar.example -Dsonar.organization=test-org';

describe('scripts/push.sh', () => {
  it('runs a plain analysis on the main branch, after fresh coverage', () => {
    const r = run({ STUB_BRANCH: 'trunk', STUB_ORIGIN_HEAD: 'origin/trunk' });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(['git push', 'npm run coverage', `npx --no-install sonar-scanner-npm ${common} token=secret-token`]);
  });

  it('falls back to main when origin/HEAD is not set', () => {
    const r = run({ STUB_BRANCH: 'main' });
    expect(r.status).toBe(0);
    expect(r.calls.at(-1)).toBe(`npx --no-install sonar-scanner-npm ${common} token=secret-token`);
  });

  it('runs a pull request analysis for a branch with an open pull request', () => {
    const r = run({ STUB_BRANCH: 'pr/feature', STUB_PR: '7', STUB_PR_BASE: 'main' });
    expect(r.status).toBe(0);
    expect(r.calls.at(-1)).toBe(
      `npx --no-install sonar-scanner-npm ${common} -Dsonar.pullrequest.key=7 ` +
        '-Dsonar.pullrequest.branch=pr/feature -Dsonar.pullrequest.base=main token=secret-token',
    );
  });

  it('skips with exit 3 for a branch without an open pull request', () => {
    const r = run({ STUB_BRANCH: 'pr/feature' });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('no open pull request for pr/feature; open one, then push again');
    expect(r.calls).toEqual(['git push']);
  });

  it('skips with exit 3 when the token is missing', () => {
    const r = run({ STUB_BRANCH: 'main', SONAR_TOKEN: undefined });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('SONAR_TOKEN is not set');
    expect(r.calls).toEqual(['git push']);
  });

  it('loads the token from the secrets file without printing it', () => {
    writeFileSync(join(root, 'secrets.env'), 'export SONAR_TOKEN="from-file"\n');
    const r = run({ STUB_BRANCH: 'main', SONAR_TOKEN: undefined });
    expect(r.status).toBe(0);
    expect(r.calls.at(-1)).toBe(`npx --no-install sonar-scanner-npm ${common} token=from-file`);
    expect(r.stderr).not.toContain('from-file');
  });

  it('skips with exit 3 when coverage fails', () => {
    const r = run({ STUB_BRANCH: 'main', STUB_NPM_EXIT: '1' });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('npm run coverage failed');
    expect(r.calls).toEqual(['git push', 'npm run coverage']);
  });

  it('skips with exit 3 when the scanner is not installed', () => {
    rmSync(join(root, 'node_modules'), { recursive: true });
    const r = run({ STUB_BRANCH: 'main' });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('sonar-scanner-npm is unavailable');
  });
});
