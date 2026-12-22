import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claimCrew, CREW_FILE, crewAlive, CrewLockError, procStat, readCrew } from '../src/crew-lock.js';
import { tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-crew-lock-');
afterEach(() => temp.cleanup());

/** A fake `/proc` entry; the command name holds spaces and parentheses, as real ones may. */
function fakeProc(root: string, pid: number, ticks: number, state = 'S'): void {
  mkdirSync(join(root, String(pid)), { recursive: true });
  const filler = Array.from({ length: 18 }, (_, i) => String(i + 1)).join(' ');
  writeFileSync(join(root, String(pid), 'stat'), `${pid} (node (crew) x) ${state} ${filler} ${ticks} 0 0\n`);
}

const NOW = () => new Date('2026-12-21T14:00:00.000Z');

describe('procStat', () => {
  it('reads the state and field 22 after the last parenthesis', () => {
    const proc = temp.make();
    fakeProc(proc, 41, 98_765, 'R');
    expect(procStat(41, proc)).toEqual({ state: 'R', startTicks: 98_765 });
    expect(procStat(42, proc)).toBeUndefined();
    expect(procStat(0, proc)).toBeUndefined();
  });

  it('reads this very process from the real /proc', () => {
    const stat = procStat(process.pid);
    expect(stat?.startTicks).toBeGreaterThan(0);
  });
});

describe('claimCrew', () => {
  it('records this process through a rename and reads it back', () => {
    const proc = temp.make();
    const dir = join(temp.make(), 'night-1');
    fakeProc(proc, 500, 1234);
    const record = claimCrew(dir, { pid: 500, procRoot: proc, now: NOW });
    expect(record).toEqual({ pid: 500, startTicks: 1234, startedAt: NOW().toISOString() });
    expect(readCrew(dir)).toEqual(record);
    expect(readdirSync(dir)).toEqual([CREW_FILE]);
    expect(JSON.parse(readFileSync(join(dir, CREW_FILE), 'utf8'))).toEqual(record);
  });

  it('refuses while the recorded crew is alive with the same start ticks', () => {
    const proc = temp.make();
    const dir = temp.make();
    fakeProc(proc, 500, 1234);
    fakeProc(proc, 600, 999);
    claimCrew(dir, { pid: 500, procRoot: proc, now: NOW });
    expect(() => claimCrew(dir, { pid: 600, procRoot: proc, now: NOW })).toThrow(CrewLockError);
    expect(readCrew(dir)?.pid).toBe(500);
  });

  it('takes over from a dead crew', () => {
    const proc = temp.make();
    const dir = temp.make();
    fakeProc(proc, 600, 999);
    writeFileSync(join(dir, CREW_FILE), JSON.stringify({ pid: 500, startTicks: 1234, startedAt: NOW().toISOString() }));
    expect(claimCrew(dir, { pid: 600, procRoot: proc, now: NOW }).pid).toBe(600);
  });

  it('takes over when the pid was reused by another process', () => {
    const proc = temp.make();
    const dir = temp.make();
    fakeProc(proc, 500, 7777);
    fakeProc(proc, 600, 999);
    writeFileSync(join(dir, CREW_FILE), JSON.stringify({ pid: 500, startTicks: 1234, startedAt: NOW().toISOString() }));
    expect(claimCrew(dir, { pid: 600, procRoot: proc, now: NOW }).pid).toBe(600);
  });
});

describe('crewAlive', () => {
  it('is true only for the same pid and start ticks, not zombie or dead', () => {
    const proc = temp.make();
    fakeProc(proc, 10, 100);
    fakeProc(proc, 11, 100, 'Z');
    fakeProc(proc, 12, 100, 'X');
    expect(crewAlive({ pid: 10, startTicks: 100 }, proc)).toBe(true);
    expect(crewAlive({ pid: 10, startTicks: 101 }, proc)).toBe(false);
    expect(crewAlive({ pid: 11, startTicks: 100 }, proc)).toBe(false);
    expect(crewAlive({ pid: 12, startTicks: 100 }, proc)).toBe(false);
    expect(crewAlive({ pid: 13, startTicks: 100 }, proc)).toBe(false);
  });

  it('reads a malformed crew.json as no crew', () => {
    const dir = temp.make();
    writeFileSync(join(dir, CREW_FILE), '{"pid":');
    expect(readCrew(dir)).toBeUndefined();
  });
});
