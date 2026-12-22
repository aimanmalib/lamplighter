import { vi } from 'vitest';

/**
 * Setup for every test file: `fsyncSync` returns at once. A night in a test appends dozens of journal lines, and each
 * fsync waits for the disk of the machine; next to a busy neighbour those waits alone passed the five seconds a test may
 * take. An fsync only matters when the machine loses power, which no test does: a killed process keeps what it wrote.
 * That every durable write does ask for its fsync is checked in test/durable-writes.test.ts, and the processes that
 * tests start (test/resume.test.ts, test/clock-out.test.ts, the end-to-end plug test) sync for real.
 */
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, fsyncSync: vi.fn() };
});
