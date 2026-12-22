import { describe, expect, it } from 'vitest';
import { inPool } from '../src/pool.js';

/** A job that resolves when `release` is called, and counts the jobs running with it. */
function gate(running: { now: number; most: number }, value: number): { job: () => Promise<number>; release: () => void } {
  let release = (): void => undefined;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  const job = async (): Promise<number> => {
    running.now += 1;
    running.most = Math.max(running.most, running.now);
    await done;
    running.now -= 1;
    return value;
  };
  return { job, release: () => release() };
}

describe('inPool', () => {
  it('returns nothing for no jobs', async () => {
    expect(await inPool([], 4)).toEqual([]);
  });

  it('keeps the order of the jobs, also when later ones finish first', async () => {
    const running = { now: 0, most: 0 };
    const gates = [1, 2, 3, 4, 5].map((n) => gate(running, n));
    const result = inPool(
      gates.map((g) => g.job),
      2,
    );
    for (const g of [...gates].reverse()) g.release();
    expect(await result).toEqual([1, 2, 3, 4, 5]);
  });

  it('runs at most limit jobs at a time', async () => {
    const running = { now: 0, most: 0 };
    const gates = Array.from({ length: 7 }, (_, n) => gate(running, n));
    const result = inPool(
      gates.map((g) => g.job),
      3,
    );
    await Promise.resolve();
    expect(running.now).toBe(3);
    for (const g of gates) g.release();
    await result;
    expect(running.most).toBe(3);
  });

  it('runs every job once when the limit is above their number', async () => {
    let calls = 0;
    const jobs = [0, 1].map((n) => async () => {
      calls += 1;
      return n * 10;
    });
    expect(await inPool(jobs, 10)).toEqual([0, 10]);
    expect(calls).toBe(2);
  });

  it('rejects with the error of a failing job', async () => {
    const jobs = [async () => 1, async () => Promise.reject(new Error('boom'))];
    await expect(inPool(jobs, 1)).rejects.toThrow('boom');
  });
});
