import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LamplighterConfig } from '../src/config.js';
import { testConfig } from './helpers.js';

// scripts/sonar-visibility.sh, copied into a temporary repository, against stubbed gh-test and curl on a PATH of
// /usr/bin:/bin: no network. The curl stub logs its arguments and each call's standard input in separate files.
const TOKEN = 'fake-sonar-token-for-tests';
const CREW = 'acme/crew=acme_crew';
const TARGET = 'acme/target=acme_target';
let root: string;
let repo: string;
let bin: string;
let stubs: string;
let state: string;

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function stub(name: string, body: string): void {
  const file = join(bin, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

// gh-test answers .visibility from $STUB_DIR/gh/<owner>_<name>, else fails.
const GH_STUB = `printf '%s token=%s\\n' "$*" "\${TEST_SONAR_TOKEN:-}" >>"$STUB_DIR/gh.log"
name="\${2#repos/}"; f="$STUB_DIR/gh/\${name/\\//_}"
[[ -f "$f" ]] || exit 1
cat "$f"`;

// curl answers from $STUB_DIR/resp/<path with / ? = replaced by _>, else fails like --fail on a 404.
// A POST to update_visibility makes the project's show answer public.
const CURL_STUB = `n=$(( $(cat "$STUB_DIR/curl.count" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$STUB_DIR/curl.count"
printf '%s\\n' "$*" >>"$STUB_DIR/curl-args.log"
cat >"$STUB_DIR/curl-stdin-$n"
url=''; project=''
for a in "$@"; do
  case "$a" in
    https://*) url="\${a#https://sonar.example/}" ;;
    project=*) project="\${a#project=}" ;;
  esac
done
if [[ "$url" == api/projects/update_visibility ]]; then
  echo '{"component":{"visibility":"public"}}' >"$STUB_DIR/resp/api_components_show_component_$project"
  exit "\${STUB_POST_EXIT:-0}"
fi
f="$STUB_DIR/resp/\${url//[\\/?=]/_}"
[[ -f "$f" ]] || exit 22
cat "$f"`;

function writeConfig(file: string, change: (cfg: LamplighterConfig) => void = () => undefined): void {
  const cfg = testConfig();
  cfg.target.repo = 'acme/target';
  cfg.target.sonarProject = 'acme_target';
  cfg.paths.secretsFile = 'secrets.env';
  change(cfg);
  writeFileSync(file, JSON.stringify(cfg));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-sonar-visibility-'));
  repo = join(root, 'repo');
  bin = join(root, 'stub-bin');
  stubs = join(root, 'stubs');
  state = join(root, 'state');
  for (const dir of [join(repo, 'scripts'), bin, join(stubs, 'gh'), join(stubs, 'resp'), join(root, 'home'), join(root, 'elsewhere')]) {
    mkdirSync(dir, { recursive: true });
  }
  for (const name of ['sonar-visibility.sh', 'token-lib.sh']) copyFileSync(resolve('scripts', name), join(repo, 'scripts', name));
  writeConfig(join(repo, 'cfg.json'));
  stub('gh-test', GH_STUB);
  stub('curl', CURL_STUB);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string | undefined> = {}): Run {
  const merged: Record<string, string | undefined> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: join(root, 'home'),
    LAMPLIGHTER_CONFIG: join(repo, 'cfg.json'),
    LAMPLIGHTER_STATE: state,
    STUB_DIR: stubs,
    TEST_SONAR_TOKEN: TOKEN,
    ...env,
  };
  const childEnv = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const script = join(repo, 'scripts', 'sonar-visibility.sh');
  const result = spawnSync('/bin/bash', [script, ...args], { cwd: join(root, 'elsewhere'), encoding: 'utf8', env: childEnv });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function lines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
}

const curlCalls = (): string[] => lines(join(stubs, 'curl-args.log'));
const ghCalls = (): string[] => lines(join(stubs, 'gh.log'));
const stdinOf = (n: number): string => readFileSync(join(stubs, `curl-stdin-${n}`), 'utf8');
const posts = (): string[] => curlCalls().filter((c) => c.includes('update_visibility'));
const stateFile = (name: string): string => join(state, name);

function setRepo(name: string, visibility: string): void {
  writeFileSync(join(stubs, 'gh', name.replace('/', '_')), `${visibility}\n`);
}

function setShow(key: string, visibility: string): void {
  writeFileSync(join(stubs, 'resp', `api_components_show_component_${key}`), JSON.stringify({ component: { key, visibility } }));
}

function setGate(key: string, status: string | null): void {
  const file = join(stubs, 'resp', `api_qualitygates_project_status_projectKey_${key}`);
  if (status === null) rmSync(file, { force: true });
  else writeFileSync(file, JSON.stringify({ projectStatus: { status } }));
}

/** Both repositories public, both projects private, both gates green. */
function allPublic(): void {
  const pairs = [['acme/crew', 'acme_crew'], ['acme/target', 'acme_target']] as const;
  for (const [name, key] of pairs) {
    setRepo(name, 'public');
    setShow(key, 'private');
    setGate(key, 'OK');
  }
}

function writeSince(secondsAgo: number): void {
  mkdirSync(state, { recursive: true });
  writeFileSync(stateFile('sonar-public.since'), `${Math.floor(Date.now() / 1000) - secondsAgo}\n`);
}

function writeHook(exitFile: string): void {
  mkdirSync(state, { recursive: true });
  const hook = stateFile('on-visibility-late');
  writeFileSync(
    hook,
    `#!/usr/bin/env bash\nprintf '%s|token=%s\\n' "$1" "\${TEST_SONAR_TOKEN:-}" >>"$STUB_DIR/hook.log"\nexit "$(cat ${exitFile})"\n`,
  );
  chmodSync(hook, 0o755);
}

function git(...args: string[]): void {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: join(root, 'home') } });
  expect(r.status, r.stderr).toBe(0);
}

describe('scripts/sonar-visibility.sh: visibility', () => {
  it('leaves everything alone while the repository is private, and creates the default state folder', () => {
    setRepo('acme/crew', 'private');
    const r = run([CREW], { LAMPLIGHTER_STATE: undefined });
    expect(r).toEqual({ status: 0, stdout: '', stderr: '' });
    expect(curlCalls()).toEqual([]);
    expect(readdirSync(join(root, 'home', '.local', 'state', 'lamplighter'))).toEqual([]);
  });

  it('opens only the project whose repository is public', () => {
    setRepo('acme/crew', 'public');
    setRepo('acme/target', 'private');
    setShow('acme_crew', 'private');
    const r = run([CREW, TARGET]);
    expect(r).toEqual({ status: 0, stdout: 'acme_crew: now public\n', stderr: '' });
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).toContain('project=acme_crew');
    expect(curlCalls().join('\n')).not.toContain('acme_target');
    expect(existsSync(stateFile('sonar-public.since'))).toBe(true);
    expect(existsSync(stateFile('sonar-public.ok'))).toBe(false);
  });

  it('opens both projects and records a green, anonymous gate', () => {
    allPublic();
    const r = run([CREW, TARGET]);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim().split('\n')).toEqual([
      'acme_crew: now public',
      'acme_target: now public',
      'SonarQube gates green and readable without an account: acme_crew acme_target',
    ]);
    expect(posts()).toHaveLength(2);
    const ok = readFileSync(stateFile('sonar-public.ok'), 'utf8').split('\n');
    expect(Number.isNaN(Date.parse(ok[0] ?? ''))).toBe(false);
    expect(ok.slice(1)).toEqual(['acme_crew', 'acme_target', '']);
  });

  it('is silent and makes no POST on a second run', () => {
    allPublic();
    run([CREW, TARGET]);
    const before = curlCalls().length;
    const r = run([CREW, TARGET]);
    expect(r).toEqual({ status: 0, stdout: '', stderr: '' });
    expect(curlCalls().slice(before).filter((c) => c.includes('update_visibility'))).toEqual([]);
  });

  it('gives the token to curl on standard input only, and never to gh or anonymous requests', () => {
    allPublic();
    run([CREW, TARGET]);
    const calls = curlCalls();
    expect(calls.join('\n')).not.toContain(TOKEN);
    expect(ghCalls().every((c) => c.endsWith('token='))).toBe(true);
    for (const [index, call] of calls.entries()) {
      const anonymous = call.includes('qualitygates');
      expect(call.includes('-K -')).toBe(!anonymous);
      expect(stdinOf(index + 1).includes(TOKEN)).toBe(!anonymous);
    }
  });

  it('reads the token from the secrets file when the variable is not set', () => {
    allPublic();
    writeFileSync(join(repo, 'secrets.env'), `export TEST_SONAR_TOKEN="${TOKEN}"\n`);
    const r = run([CREW], { TEST_SONAR_TOKEN: undefined });
    expect(r.status).toBe(0);
    expect(stdinOf(1)).toContain(`Bearer ${TOKEN}`);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it('goes on with the other pair after a failed show, then exits 1', () => {
    allPublic();
    rmSync(join(stubs, 'resp', 'api_components_show_component_acme_crew'));
    const r = run([CREW, TARGET]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('sonar-visibility: acme/crew=acme_crew: GET api/components/show?component=acme_crew failed\n');
    expect(r.stdout).toContain('acme_target: now public');
    expect(posts()).toHaveLength(1);
  });

  it('treats a failed gh call as a failed request', () => {
    const r = run([CREW]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('sonar-visibility: acme/crew=acme_crew: gh-test api repos/acme/crew failed\n');
    expect(curlCalls()).toEqual([]);
  });
});

describe('scripts/sonar-visibility.sh: gate', () => {
  beforeEach(() => {
    allPublic();
    mkdirSync(state, { recursive: true });
    writeFileSync(stateFile('sonar-public.ok'), 'old\n');
  });

  it('removes an old ok file when a gate is red', () => {
    setGate('acme_target', 'ERROR');
    const r = run([CREW, TARGET]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('SonarQube gate not green, no sonar-public.ok: acme_target=ERROR');
    expect(existsSync(stateFile('sonar-public.ok'))).toBe(false);
  });

  it('keeps the ok file when a gate cannot be read', () => {
    setGate('acme_target', null);
    const r = run([CREW, TARGET]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('acme/target=acme_target: anonymous GET api/qualitygates/project_status?projectKey=acme_target failed');
    expect(readFileSync(stateFile('sonar-public.ok'), 'utf8')).toBe('old\n');
  });
});

describe('scripts/sonar-visibility.sh: late hook', () => {
  const exitFile = (): string => join(stubs, 'hook-exit');
  const hookCalls = (): string[] => lines(join(stubs, 'hook.log'));

  beforeEach(() => {
    allPublic();
    setGate('acme_target', 'ERROR');
    writeHook(exitFile());
  });

  it('runs once, and again after it failed', () => {
    writeSince(30 * 60);
    writeFileSync(exitFile(), '1');
    expect(run([CREW, TARGET]).stderr).toContain('on-visibility-late failed');
    expect(existsSync(stateFile('sonar-public.late'))).toBe(false);
    writeFileSync(exitFile(), '0');
    run([CREW, TARGET]);
    run([CREW, TARGET]);
    expect(hookCalls()).toHaveLength(2);
    expect(hookCalls()[1]).toBe(
      'SonarQube is not open with a green gate 20 minutes after a repository went public: acme/target=acme_target gate ERROR.|token=',
    );
    expect(existsSync(stateFile('sonar-public.late'))).toBe(true);
  });

  it('does not run before --late-after minutes', () => {
    writeSince(30 * 60);
    writeFileSync(exitFile(), '0');
    run(['--late-after', '45', CREW, TARGET]);
    expect(hookCalls()).toEqual([]);
  });

  it('prints the sentence and creates the file without an executable hook', () => {
    rmSync(stateFile('on-visibility-late'));
    writeSince(30 * 60);
    const r = run([CREW, TARGET]);
    expect(r.stderr).toContain('sonar-visibility: SonarQube is not open with a green gate 20 minutes');
    expect(existsSync(stateFile('sonar-public.late'))).toBe(true);
  });
});

describe('scripts/sonar-visibility.sh: default pairs', () => {
  it.each(['git@github.com:acme/crew.git', 'https://github.com/acme/crew.git'])('reads the crew from origin %s', (origin) => {
    git('init', '-q');
    git('remote', 'add', 'origin', origin);
    writeFileSync(join(repo, 'sonar-project.properties'), 'sonar.organization=acme\nsonar.projectKey=acme_crew\n');
    writeConfig(join(repo, 'lamplighter.config.json'));
    setRepo('acme/crew', 'private');
    setRepo('acme/target', 'private');
    const r = run([], { LAMPLIGHTER_CONFIG: undefined });
    expect(r).toEqual({ status: 0, stdout: '', stderr: '' });
    expect(ghCalls().map((c) => c.split(' ')[1])).toEqual(['repos/acme/crew', 'repos/acme/target']);
  });
});

describe('scripts/sonar-visibility.sh: refusals', () => {
  const cases: [string, string[], Record<string, string | undefined>, () => void][] = [
    ['an unknown option', ['--now', CREW], {}, () => undefined],
    ['a missing --late-after value', ['--late-after'], {}, () => undefined],
    ['a bad --late-after value', ['--late-after', '5m', CREW], {}, () => undefined],
    ['a bad pair', ['acme-crew=acme_crew'], {}, () => undefined],
    ['a missing config', [CREW], { LAMPLIGHTER_CONFIG: '/nonexistent/cfg.json' }, () => undefined],
    ['a config that is no JSON', [CREW], {}, () => writeFileSync(join(repo, 'cfg.json'), '{')],
    ['a bad tokenEnv', [CREW], {}, () => writeConfig(join(repo, 'cfg.json'), (c) => (c.sonar.tokenEnv = 'A B'))],
    ['an empty host', [CREW], {}, () => writeConfig(join(repo, 'cfg.json'), (c) => (c.sonar.host = ''))],
    ['no token', [CREW], { TEST_SONAR_TOKEN: undefined }, () => undefined],
    ['no origin for the default pairs', [], {}, () => git('init', '-q')],
  ];

  it.each(cases)('exits 2 on %s, without a request', (_name, args, env, setUp) => {
    setUp();
    setRepo('acme/crew', 'public');
    const r = run(args, env);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/^sonar-visibility: /);
    expect(ghCalls()).toEqual([]);
    expect(curlCalls()).toEqual([]);
  });
});
