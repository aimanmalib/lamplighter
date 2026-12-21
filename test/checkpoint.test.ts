import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core';
import { CheckpointStore } from '../src/checkpoint.js';
import { tempDirs } from './crew-fakes.js';

const temp = tempDirs('lamplighter-checkpoint-');
afterEach(() => temp.cleanup());

function checkpoint(superstep: number): AgentWorkflowCheckpoint {
  return {
    id: `cp-${superstep}`,
    phase: 'after_superstep',
    superstep,
    createdAt: '2026-01-01T00:00:00.000Z',
    completedNodeIds: ['input'],
    scheduledNodeIds: [],
    matchedEdgeIds: [],
    nextNodeIds: ['brief'],
    state: {},
  } as unknown as AgentWorkflowCheckpoint;
}

describe('CheckpointStore', () => {
  it('saves one file per task, named by the first 16 hex digits of sha256, holding the task id', () => {
    const dir = temp.make();
    const store = new CheckpointStore(dir);
    store.save('AX-1@sha', { workflowRunId: 'run-1', checkpoint: checkpoint(0) });
    store.save('AX-1@sha', { workflowRunId: 'run-1', checkpoint: checkpoint(1) });
    store.save('AX-2@sha', { workflowRunId: 'run-2', checkpoint: checkpoint(0) });
    const name = createHash('sha256').update('AX-1@sha').digest('hex').slice(0, 16);
    expect(readdirSync(join(dir, 'checkpoints')).sort()).toEqual(
      [`${name}.json`, `${createHash('sha256').update('AX-2@sha').digest('hex').slice(0, 16)}.json`].sort(),
    );
    const saved = JSON.parse(readFileSync(join(dir, 'checkpoints', `${name}.json`), 'utf8')) as Record<string, unknown>;
    expect(saved.taskId).toBe('AX-1@sha');
    expect(store.load('AX-1@sha')).toEqual({ workflowRunId: 'run-1', checkpoint: checkpoint(1) });
  });

  it('returns undefined for a missing, unparsable or foreign file', () => {
    const dir = temp.make();
    const store = new CheckpointStore(dir);
    expect(store.load('AX-1@sha')).toBeUndefined();
    store.save('AX-1@sha', { workflowRunId: 'run-1', checkpoint: checkpoint(0) });
    const file = store.fileOf('AX-1@sha');
    writeFileSync(file, '{ torn');
    expect(store.load('AX-1@sha')).toBeUndefined();
    writeFileSync(file, JSON.stringify({ taskId: 'AX-9@sha', workflowRunId: 'r', checkpoint: checkpoint(0) }));
    expect(store.load('AX-1@sha')).toBeUndefined();
    writeFileSync(file, JSON.stringify({ taskId: 'AX-1@sha', workflowRunId: 7, checkpoint: checkpoint(0) }));
    expect(store.load('AX-1@sha')).toBeUndefined();
    writeFileSync(file, '[]');
    expect(store.load('AX-1@sha')).toBeUndefined();
  });

  it('leaves no temporary file behind', () => {
    const dir = temp.make();
    const store = new CheckpointStore(dir);
    for (let i = 0; i < 5; i++) store.save('AX-1@sha', { workflowRunId: 'run-1', checkpoint: checkpoint(i) });
    expect(readdirSync(join(dir, 'checkpoints')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});
