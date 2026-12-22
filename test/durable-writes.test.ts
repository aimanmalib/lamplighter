import { fstatSync, fsyncSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckpointStore } from '../src/checkpoint.js';
import { Journal, JOURNAL_FILE } from '../src/journal.js';
import { tempDirs } from './crew-fakes.js';

const dirs = tempDirs('lamplighter-durable-');
const synced: { inode: number; size: number }[] = [];

beforeEach(() => {
  synced.length = 0;
  // What the file behind the descriptor holds at the moment of the fsync.
  vi.mocked(fsyncSync).mockImplementation((fd) => {
    const { ino, size } = fstatSync(fd);
    synced.push({ inode: ino, size });
  });
});

afterEach(() => {
  vi.mocked(fsyncSync).mockReset();
  dirs.cleanup();
});

describe('durable writes', () => {
  it('syncs the journal after each line, with the whole line in the file', () => {
    const dir = dirs.make();
    const journal = Journal.open(dir);
    const file = join(dir, JOURNAL_FILE);
    for (const n of [1, 2, 3]) {
      synced.length = 0;
      journal.append('night', 'test.line', { n });
      const { ino, size } = statSync(file);
      expect(synced).toContainEqual({ inode: ino, size });
      expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(n);
    }
  });

  it('syncs a checkpoint in full before it takes the place of the old one', () => {
    const store = new CheckpointStore(dirs.make());
    for (const id of ['cp-1', 'cp-2']) {
      synced.length = 0;
      store.save('AX-1@sha', { workflowRunId: 'run-1', checkpoint: { id } as unknown as AgentWorkflowCheckpoint });
      const { ino, size } = statSync(store.fileOf('AX-1@sha'));
      expect(synced).toEqual([{ inode: ino, size }]);
    }
  });
});
