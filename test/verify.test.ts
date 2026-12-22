import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runVerify } from '../src/verify-command.js';
import { verifyNight, type Check, type CheckStatus, type Verdict } from '../src/verify.js';
import { A, fakeRemote, HEAD_A, iso, MERGE_A, OTHER, verifyConfig, writeGoodNight, writeSums, type FakeRemote, type NightOptions } from './verify-night.js';

let dir: string;
let remote: FakeRemote;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lamplighter-verify-'));
  remote = fakeRemote();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function night(opts: NightOptions = {}): void {
  writeGoodNight(dir, opts);
}

function verify(): Promise<Verdict> {
  return verifyNight(dir, verifyConfig(), remote.deps);
}

function byId(verdict: Verdict, id: string): Check {
  const found = verdict.checks.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no check ${id}`);
  return found;
}

/** The checks that failed, by id. */
function failures(verdict: Verdict): string[] {
  return verdict.checks.filter((c) => c.status === 'fail').map((c) => c.id);
}

function statuses(verdict: Verdict): Record<string, CheckStatus> {
  return Object.fromEntries(verdict.checks.map((c) => [c.id, c.status]));
}

async function run(args: string[]): Promise<{ code: number; out: string[] }> {
  const out: string[] = [];
  const io = { out: (line: string) => out.push(line), err: (line: string) => out.push(line) };
  const code = await runVerify(args, io, { loadConfig: () => verifyConfig(), remote: () => remote.deps });
  return { code, out };
}

describe('verify: a good night', () => {
  it('passes every check, in a stable order', async () => {
    night();
    const verdict = await verify();
    expect(failures(verdict)).toEqual([]);
    expect(statuses(verdict)).toEqual({
      chain: 'pass',
      hours: 'pass',
      silence: 'note',
      hands: 'pass',
      repeats: 'pass',
      drills: 'pass',
      receipts: 'pass',
      report: 'pass',
      checksums: 'pass',
      'gate #11': 'pass',
      'merge #11': 'pass',
      'issue #11': 'pass',
      'gate #12': 'pass',
      'merge #12': 'pass',
      'issue #12': 'note',
      unlisted: 'pass',
    });
    expect(verdict.checks.map((c) => c.id).slice(9)).toEqual(['gate #11', 'merge #11', 'issue #11', 'gate #12', 'merge #12', 'issue #12', 'unlisted']);
    expect(byId(verdict, 'silence').text).toContain(`from ${iso(132)} to ${iso(360)}`);
    expect(byId(verdict, 'hours').text).toContain('6.00 hours');
    expect(verdict.merges).toBe(2);
  });

  it('asks at most four questions at a time, each once', async () => {
    night();
    await verify();
    expect(remote.calls).toBe(7);
    expect(remote.maxInFlight).toBe(4);
  });

  it('prints one line per check and a summary, exit 0', async () => {
    night();
    const { code, out } = await run([dir]);
    expect(code).toBe(0);
    expect(out).toHaveLength(17);
    expect(out[0]).toMatch(/^pass {2}chain: \d+ lines, root hash [0-9a-f]{64}$/);
    expect(out).toContain('note  issue #12: issue AZ-B is still open on main; the report lists the merge as not confirmed');
    expect(out.at(-1)).toBe('16 checks: 14 pass, 0 FAIL, 2 note, 0 skip; 2 merges checked');
  });

  it('reading changes no file', async () => {
    night();
    const snapshot = (): string[] =>
      readdirSync(dir)
        .sort((a, b) => a.localeCompare(b))
        .map((name) => `${name}:${statSync(join(dir, name)).mtimeMs}:${readFileSync(join(dir, name), 'utf8')}`);
    const before = snapshot();
    await run([dir]);
    await run([dir, '--offline']);
    expect(snapshot()).toEqual(before);
  });

  it('--offline skips SonarQube and GitHub and says so in the last line', async () => {
    night();
    const { code, out } = await run([dir, '--offline']);
    expect(code).toBe(0);
    expect(remote.calls).toBe(0);
    expect(out.filter((line) => line.startsWith('skip'))).toHaveLength(7);
    expect(out.at(-2)).toBe('16 checks: 8 pass, 0 FAIL, 1 note, 7 skip; 2 merges checked');
    expect(out.at(-1)).toBe('SonarQube and GitHub were not asked (--offline)');
  });

  it('a usage error throws for the CLI to turn into exit 2', async () => {
    await expect(run([])).rejects.toThrow(/exactly one night/);
    await expect(run([dir, '--fast'])).rejects.toThrow(/unknown option/);
  });
});

describe('verify: one change at a time', () => {
  it('a changed byte breaks the chain; the other checks still run', async () => {
    night();
    const file = join(dir, 'run.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"total":2', '"total":3'));
    const verdict = await verify();
    expect(byId(verdict, 'chain')).toMatchObject({ status: 'fail' });
    expect(byId(verdict, 'chain').text).toMatch(/^broken at line 2: hash does not recompute/);
    expect(verdict.checks).toHaveLength(13);
    expect(byId(verdict, 'hands').status).toBe('pass');
    expect(byId(verdict, 'checksums').status).toBe('fail');
  });

  it('5.99 hours is too short', async () => {
    night({ endMinutes: 359.4 });
    const verdict = await verify();
    expect(failures(verdict)).toEqual(['hours']);
    expect(byId(verdict, 'hours').text).toContain('5.99 hours');
  });

  it("a small minHours in the journal's own header does not count", async () => {
    night({ header: { minHours: 1 }, endMinutes: 300 });
    expect(failures(await verify())).toEqual(['hours']);
  });

  it('a human hand fails', async () => {
    night({ before: (j) => j.append('operator', 'human.input', { text: 'go on' }) });
    const verdict = await verify();
    expect(failures(verdict)).toEqual(['hands']);
    expect(byId(verdict, 'hands').text).toContain('human.input');
  });

  it('a merge without a receipt fails', async () => {
    night({ receiptA: null });
    const verdict = await verify();
    expect(failures(verdict)).toEqual(['receipts']);
    expect(byId(verdict, 'receipts').text).toBe('#11: no gate.receipt before the merge');
  });

  it('a receipt for another commit fails', async () => {
    night({ receiptA: { revision: OTHER } });
    expect(failures(await verify())).toEqual(['receipts']);
  });

  it('a receipt of another pull request or a red one fails', async () => {
    night({ receiptA: { pullRequest: 99 } });
    expect(failures(await verify())).toEqual(['receipts']);
    rmSync(dir, { recursive: true, force: true });
    night({ receiptA: { status: 'ERROR' } });
    expect(byId(await verify(), 'receipts').text).toBe('#11: the receipt says "ERROR"');
  });

  it('an old receipt fails; one second of slack is allowed', async () => {
    night({ receiptA: { fetchedAt: iso(39, 28) } });
    expect(byId(await verify(), 'receipts').text).toBe('#11: the receipt was fetched 62 s before the merge, more than 60');
    rmSync(dir, { recursive: true, force: true });
    night({ receiptA: { fetchedAt: iso(39, 29) } });
    expect(byId(await verify(), 'receipts').status).toBe('pass');
  });

  it('a report with another hash fails', async () => {
    night();
    const file = join(dir, 'MORNING-REPORT.md');
    const lines = readFileSync(join(dir, 'run.jsonl'), 'utf8').trim().split('\n');
    const hash = (JSON.parse(lines.at(-1)!) as { hash: string }).hash;
    const text = readFileSync(file, 'utf8');
    expect(text).toContain(hash);
    writeFileSync(file, text.replaceAll(hash, 'f'.repeat(64)));
    writeSums(dir);
    expect(failures(await verify())).toEqual(['report']);
  });

  it('a wrong checksum fails, a path that leaves the folder fails, no SHA256SUMS is skipped', async () => {
    night();
    const sums = join(dir, 'SHA256SUMS');
    const text = readFileSync(sums, 'utf8');
    writeFileSync(sums, `${text.startsWith('0') ? '1' : '0'}${text.slice(1)}`);
    expect(failures(await verify())).toEqual(['checksums']);
    writeFileSync(sums, `${text}${'0'.repeat(64)}  ../outside.txt\n`);
    expect(byId(await verify(), 'checksums').text).toBe('a listed path leaves the folder');
    rmSync(sums);
    expect(byId(await verify(), 'checksums').status).toBe('skipped');
  });

  it('SonarQube: ERROR, another commit, no such pull request, no answer', async () => {
    night();
    remote.sonarPrs.set('11', { key: '11', qualityGateStatus: 'ERROR', commitSha: HEAD_A });
    expect(failures(await verify())).toEqual(['gate #11']);
    remote.sonarPrs.set('11', { key: '11', qualityGateStatus: 'OK', commitSha: OTHER });
    expect(byId(await verify(), 'gate #11').text).toMatch(/^SonarQube analysed eeeeeeeeeeee, the journal merged a1a1a1a1a1a1$/);
    remote.sonarPrs.delete('11');
    expect(byId(await verify(), 'gate #11').text).toBe('SonarQube does not list pull request 11');
    remote.sonarDown = true;
    const verdict = await verify();
    expect(failures(verdict)).toEqual(['gate #11', 'gate #12']);
    expect(byId(verdict, 'gate #12').text).toBe('no answer: GET api/project_pull_requests/list failed: HTTP 503');
  });

  it('GitHub: not merged, another merge sha, no answer', async () => {
    night();
    const merged = remote.views.get(11)!;
    remote.views.set(11, { ...merged, state: 'OPEN' });
    expect(failures(await verify())).toEqual(['merge #11']);
    remote.views.set(11, { ...merged, mergeSha: OTHER });
    expect(byId(await verify(), 'merge #11').text).toContain(`the journal says ${MERGE_A.slice(0, 12)}`);
    remote.views.delete(11);
    expect(byId(await verify(), 'merge #11').text).toBe('no answer: gh pr view failed (exit 1)');
  });

  it('a merge the journal does not know fails, and so does one GitHub does not list', async () => {
    night();
    remote.merged.push({ number: 99, headBranch: 'someone/else', mergedAt: '2026-12-21T16:00:00Z' });
    remote.merged.push({ number: 98, headBranch: 'later', mergedAt: '2026-12-22T09:00:00Z' });
    const verdict = await verify();
    expect(failures(verdict)).toEqual(['unlisted']);
    expect(byId(verdict, 'unlisted').text).toBe('merged into main during the night, unknown to the journal: #99');
    remote.merged.splice(0);
    expect(byId(await verify(), 'unlisted').text).toBe('in the journal, but not merged into main during the night: #11, #12');
  });

  it('an issue still open fails when the report counts it as fixed', async () => {
    night();
    remote.issues.set('AZ-A', { issue: A, open: true, status: 'OPEN' });
    const verdict = await verify();
    expect(failures(verdict)).toEqual(['issue #11']);
    expect(byId(verdict, 'issue #11').text).toBe('issue AZ-A is still open on main, but the report counts it as fixed');
    remote.issues.delete('AZ-A');
    expect(byId(await verify(), 'issue #11').text).toBe('SonarQube does not know issue AZ-A on main');
  });

  it('a failed check exits 1', async () => {
    night();
    remote.sonarDown = true;
    const { code, out } = await run([dir]);
    expect(code).toBe(1);
    expect(out.at(-1)).toBe('16 checks: 12 pass, 2 FAIL, 2 note, 0 skip; 2 merges checked');
  });
});
