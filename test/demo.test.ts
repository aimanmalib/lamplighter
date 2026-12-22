import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// demo/run.sh copied into a temporary repository, against stubbed node and npm on a temporary PATH: no network.
const source = resolve('demo/run.sh');
const nightName = 'runs/2026-12-22-night-1';
let root: string;
let bin: string;
let log: string;

interface Call {
  args: string;
  tokens: string;
  tmp: string;
}

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: Call[];
}

// Each stub logs one line per call: its arguments, whether a token variable was set, and TMPDIR.
const logLine = `tokens=none
for v in SONAR_TOKEN ANTHROPIC_API_KEY GH_TOKEN GITHUB_TOKEN; do [[ -n "\${!v:-}" ]] && tokens=set; done
log() { printf '%s|%s|%s\\n' "$*" "$tokens" "\${TMPDIR:-}" >>"$STUB_LOG"; }`;

const verifyOutput = ['ok    files: run.jsonl is whole', 'skip  sonar: not asked', 'skip  github: not asked', 'fail  ledger: one line short'];

function stub(name: string, body: string): void {
  const file = join(bin, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${logLine}\n${body}\n`);
  chmodSync(file, 0o755);
}

function makeNight(folder: string): string {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'run.jsonl'), '{}\n');
  return folder;
}

function parseCall(line: string): Call {
  const [args = '', tokens = '', tmp = ''] = line.split('|');
  return { args, tokens, tmp };
}

function readCalls(): Call[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8').trim().split('\n').map(parseCall);
}

function run(args: string[] = [], env: Record<string, string> = {}, cwd: string = root): Result {
  const childEnv: Record<string, string> = {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    HOME: root,
    STUB_LOG: log,
    SONAR_TOKEN: 'secret',
    ANTHROPIC_API_KEY: 'secret',
    GH_TOKEN: 'secret',
    GITHUB_TOKEN: 'secret',
    ...env,
  };
  const result = spawnSync('bash', [join(root, 'demo', 'run.sh'), ...args], { cwd, encoding: 'utf8', env: childEnv });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls: readCalls() };
}

function argsOf(r: Result): string[] {
  return r.calls.map((c) => c.args);
}

const install = ['npm ci --ignore-scripts --no-audit --no-fund --loglevel=error', 'npm run -s build'];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-demo-'));
  bin = join(root, 'stub-bin');
  log = join(root, 'calls.log');
  mkdirSync(bin);
  mkdirSync(join(root, 'demo'));
  copyFileSync(source, join(root, 'demo', 'run.sh'));
  stub('npm', 'log "npm $@"\n[[ "$1" == ci ]] && exit "${STUB_NPM_CI_EXIT:-0}"\nexit 0');
  stub(
    'node',
    `if [[ "$1" == --version ]]; then echo "\${STUB_NODE_VERSION:-v22.11.0}"; exit 0; fi
log "node $@"
if [[ "$2" == verify ]]; then printf '%s\\n' ${verifyOutput.map((l) => `'${l}'`).join(' ')}; exit "\${STUB_VERIFY_EXIT:-0}"; fi
exit 0`,
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('demo/run.sh', () => {
  it('runs the three steps in order on the default night', () => {
    const night = makeNight(join(root, nightName));
    const r = run();
    expect(r.status).toBe(0);
    expect(argsOf(r)).toEqual([...install, `node dist/cli.js verify ${night} --offline`, 'node dist/cli.js plug']);
    expect(r.stdout).toContain('== 1 of 3: install and build (the only step that uses the network)');
    expect(r.stdout).toContain('== 2 of 3:');
    expect(r.stdout).toContain('== 3 of 3:');
    expect(r.stdout.trimEnd().endsWith('demo passed')).toBe(true);
  });

  it('counts the skip lines instead of printing them, and prints the other lines', () => {
    makeNight(join(root, nightName));
    const r = run();
    expect(r.stdout).not.toContain('not asked');
    expect(r.stdout).toContain(verifyOutput[0]);
    expect(r.stdout).toContain(verifyOutput[3]);
    expect(r.stdout).toContain(
      `2 checks left out because they ask SonarQube or GitHub; to ask them: npm run verify -- ${nightName}`,
    );
  });

  it('stops with the exit code of verify and runs no plug', () => {
    makeNight(join(root, nightName));
    const r = run([], { STUB_VERIFY_EXIT: '5' });
    expect(r.status).toBe(5);
    expect(r.stderr).toContain('demo failed in step 2 of 3');
    expect(argsOf(r)).not.toContain('node dist/cli.js plug');
    expect(r.stdout).toContain('2 checks left out');
    expect(r.stdout).not.toContain('demo passed');
  });

  it('stops after a failed npm ci', () => {
    makeNight(join(root, nightName));
    const r = run([], { STUB_NPM_CI_EXIT: '9' });
    expect(r.status).toBe(9);
    expect(r.stderr).toContain('demo failed in step 1 of 3');
    expect(argsOf(r)).toEqual([install[0]]);
  });

  it('skips step 2 when the default night is not in the copy', () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(argsOf(r)).toEqual([...install, 'node dist/cli.js plug']);
    expect(r.stdout).toContain('is not in this copy; step skipped');
    expect(r.stdout.trimEnd().endsWith('demo passed, without the recorded night')).toBe(true);
  });

  it('refuses a given folder without run.jsonl before installing anything', () => {
    mkdirSync(join(root, 'empty'));
    for (const arg of ['missing', 'empty']) {
      const r = run([arg]);
      expect(r.status).toBe(2);
      expect(r.stderr.trim().split('\n')).toEqual([`demo: ${arg} is not a folder with a run.jsonl`]);
      expect(r.calls).toEqual([]);
    }
  });

  it('resolves a relative folder against the caller, then works from the repository root', () => {
    const night = makeNight(join(root, 'nights', 'n1'));
    const r = run(['n1'], {}, join(root, 'nights'));
    expect(r.status).toBe(0);
    expect(argsOf(r)).toContain(`node dist/cli.js verify ${night} --offline`);
    expect(r.stdout).toContain('npm run verify -- n1');
  });

  it('accepts a folder with a space in its name', () => {
    const night = makeNight(join(root, 'my night'));
    const r = run(['my night']);
    expect(r.status).toBe(0);
    expect(argsOf(r)).toContain(`node dist/cli.js verify ${night} --offline`);
  });

  it('refuses Node.js 18 and names the version found', () => {
    const r = run([], { STUB_NODE_VERSION: 'v18.20.4' });
    expect(r.status).toBe(2);
    expect(r.stderr.trim()).toBe('demo: Node.js 22 is needed; found v18.20.4');
    expect(r.calls).toEqual([]);
  });

  it('prints the usage on stderr with exit 2 for bad arguments', () => {
    for (const args of [['-x'], ['--offline'], ['a', 'b']]) {
      const r = run(args);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('usage: demo/run.sh [night folder]');
      expect(r.calls).toEqual([]);
    }
  });

  it('prints the usage on stdout with exit 0 for help', () => {
    for (const arg of ['-h', '--help']) {
      const r = run([arg]);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('usage: demo/run.sh [night folder]');
      expect(r.stderr).toBe('');
      expect(r.calls).toEqual([]);
    }
  });

  it('removes every token from what it starts and says so', () => {
    makeNight(join(root, nightName));
    const r = run();
    expect(r.calls).toHaveLength(4);
    expect(r.calls.every((c) => c.tokens === 'none')).toBe(true);
    expect(r.stdout).toContain('no token is used');
  });

  it('removes its temporary folder after success', () => {
    makeNight(join(root, nightName));
    const r = run();
    const tmp = r.calls[0]?.tmp ?? '';
    expect(tmp).not.toBe('');
    expect(r.calls.every((c) => c.tmp === tmp)).toBe(true);
    expect(existsSync(tmp)).toBe(false);
  });

  it('removes its temporary folder after a failure and keeps the exit code', () => {
    makeNight(join(root, nightName));
    const r = run([], { STUB_VERIFY_EXIT: '3' });
    expect(r.status).toBe(3);
    const tmp = r.calls[0]?.tmp ?? '';
    expect(tmp).not.toBe('');
    expect(existsSync(tmp)).toBe(false);
  });
});
