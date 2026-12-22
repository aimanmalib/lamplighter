import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stopStrays, StrayError } from '../src/strays.js';

// The tests with real processes read the whole process table of the machine at least twice each, thousands of entries on a
// shared one, so their time grows with the machine and not with the code. The scan itself gives up after 20 rounds.
const REAL_TABLE_LIMIT_MS = 60_000;

let root: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lamplighter-strays-'));
});

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  rmSync(root, { recursive: true, force: true });
});

const noSleep = async (): Promise<void> => {};

describe('stopStrays with a fake process table', () => {
  let proc: string;
  let work: string;

  beforeEach(() => {
    proc = join(root, 'proc');
    work = join(root, 'work');
    mkdirSync(proc);
    mkdirSync(work);
  });

  function fakeProcess(pid: number, cwd: string | undefined, ppid: number, state = 'S', args: string[] = []): void {
    mkdirSync(join(proc, String(pid)));
    if (cwd !== undefined) symlinkSync(cwd, join(proc, String(pid), 'cwd'));
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (odd) name) ${state} ${ppid} 1 1 0\n`);
    writeFileSync(join(proc, String(pid), 'cmdline'), args.map((arg) => `${arg}\0`).join(''));
  }

  function strays(): Promise<{ count: number; killed: number[] }> {
    const killed: number[] = [];
    let scans = 0;
    const kill = (pid: number): void => {
      killed.push(pid);
      scans += 1;
      rmSync(join(proc, String(pid)), { recursive: true });
    };
    return stopStrays(work, { procRoot: proc, kill, sleep: noSleep }).then((count) => {
      expect(scans).toBe(count);
      return { count, killed: killed.sort((a, b) => a - b) };
    });
  }

  it('kills a process with a hidden cwd whose arguments name the folder', async () => {
    fakeProcess(20, undefined, 1, 'S', ['tirion', '--prompt', 'go', '--cd', work]);
    fakeProcess(21, undefined, 1, 'S', ['tirion', `--cd=${work}`]);
    fakeProcess(22, undefined, 1, 'S', ['tirion', '--cd', join(work, 'sub')]);
    expect(await strays()).toEqual({ count: 3, killed: [20, 21, 22] });
  });

  it('spares hidden processes naming a sibling, a relative path or the folder only inside text', async () => {
    fakeProcess(30, undefined, 1, 'S', ['tirion', '--cd', `${work}-other`]);
    fakeProcess(31, undefined, 1, 'S', ['tirion', '--prompt', `clean ${work} now`]);
    fakeProcess(32, undefined, 1, 'S', ['tirion', '--prompt', `${work}/a is broken, fix it`]);
    fakeProcess(33, undefined, 1, 'S', [work]);
    fakeProcess(34, undefined, 1, 'S', ['tirion', '--cd', 'work']);
    fakeProcess(35, undefined, 1, 'S', []);
    expect(await strays()).toEqual({ count: 0, killed: [] });
  });

  it('lets a readable cwd decide even when the arguments name the folder', async () => {
    fakeProcess(40, root, 1, 'S', ['vim', join(work, 'file.ts')]);
    fakeProcess(41, root, 1, 'S', ['tirion', '--cd', work]);
    expect(await strays()).toEqual({ count: 0, killed: [] });
  });

  it('spares protected ancestors with a hidden cwd naming the folder', async () => {
    const parent = process.pid + 100_000;
    fakeProcess(process.pid, undefined, parent, 'S', ['node', '--cd', work]);
    fakeProcess(parent, undefined, 1, 'S', ['tirion', `--cd=${work}`]);
    expect(await strays()).toEqual({ count: 0, killed: [] });
  });

  it('throws without a process table', async () => {
    await expect(stopStrays(work, { procRoot: join(root, 'none') })).rejects.toThrow('cannot look for stray processes: no /proc');
  });

  it('spares this process and its ancestors, zombies and other folders', async () => {
    const parent = process.pid + 100_000;
    fakeProcess(process.pid, work, parent);
    fakeProcess(parent, join(work, 'sub'), 1);
    fakeProcess(7, join(work, 'sub'), 1, 'Z');
    fakeProcess(8, `${work}-other`, 1);
    const killed: number[] = [];
    expect(await stopStrays(work, { procRoot: proc, kill: (pid) => killed.push(pid), sleep: noSleep })).toBe(0);
    expect(killed).toEqual([]);
  });

  it('counts a process once and stops when it is gone', async () => {
    fakeProcess(9, join(work, 'deep', 'er'), 1);
    let scans = 0;
    const kill = (pid: number): void => {
      scans += 1;
      if (scans === 2) rmSync(join(proc, String(pid)), { recursive: true });
    };
    expect(await stopStrays(work, { procRoot: proc, kill, sleep: noSleep })).toBe(1);
    expect(scans).toBe(2);
  });

  it('ignores a process that vanished before the kill', async () => {
    fakeProcess(10, work, 1);
    const kill = (pid: number): void => {
      rmSync(join(proc, String(pid)), { recursive: true });
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    };
    expect(await stopStrays(work, { procRoot: proc, kill, sleep: noSleep })).toBe(1);
  });

  it('throws when a process survives every scan', async () => {
    fakeProcess(11, work, 1);
    let kills = 0;
    const sleeps: number[] = [];
    const run = stopStrays(work, {
      procRoot: proc,
      kill: () => (kills += 1),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(run).rejects.toThrow(StrayError);
    await expect(run).rejects.toThrow(/1 stray process\(es\) still running/);
    expect(kills).toBe(19);
    expect(sleeps).toEqual(Array.from({ length: 19 }, () => 100));
  });
});

describe.skipIf(!existsSync('/proc/self/cwd'))('stopStrays with real processes', { timeout: REAL_TABLE_LIMIT_MS }, () => {
  function sleeper(cwd: string): Promise<ChildProcess> {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { cwd, stdio: 'ignore' });
    children.push(child);
    return new Promise((res, rej) => {
      child.once('spawn', () => res(child));
      child.once('error', rej);
    });
  }

  function exited(child: ChildProcess): Promise<NodeJS.Signals | null> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.signalCode);
    return new Promise((res) => child.once('exit', (_code, signal) => res(signal)));
  }

  it('kills the processes in the folder and below it, not in a sibling with a longer name', async () => {
    const dir = join(root, 'wo');
    const sibling = join(root, 'work');
    mkdirSync(join(dir, 'nested'), { recursive: true });
    mkdirSync(sibling);
    const inside = await sleeper(dir);
    const below = await sleeper(join(dir, 'nested'));
    const survivor = await sleeper(sibling);
    expect(await stopStrays(dir)).toBe(2);
    expect(await exited(inside)).toBe('SIGKILL');
    expect(await exited(below)).toBe('SIGKILL');
    expect(survivor.exitCode).toBeNull();
    expect(survivor.signalCode).toBeNull();
    expect(await stopStrays(dir)).toBe(0);
  });

  it('compares real paths', async () => {
    const dir = join(root, 'real');
    mkdirSync(dir);
    symlinkSync(dir, join(root, 'link'));
    const child = await sleeper(dir);
    expect(await stopStrays(join(root, 'link'))).toBe(1);
    expect(await exited(child)).toBe('SIGKILL');
  });
});
