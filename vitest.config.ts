import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/no-disk-sync.ts'],
    // Many tests start real git and Node processes. Vitest starts one worker per core of the machine, also inside a
    // container or a job that may use only one of them; every test then waits for its turn and runs out of time.
    maxWorkers: 2,
    minWorkers: 1,
    // Concurrent tests (test/clock-out.test.ts) each run a whole supervisor with git, npm and node: at most 4 at once.
    maxConcurrency: 4,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/**'],
      thresholds: { lines: 90 },
    },
  },
});
