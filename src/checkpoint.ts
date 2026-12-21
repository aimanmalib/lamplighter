import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core';
import { isRecord, parseJson } from './json.js';

export interface SavedCheckpoint {
  workflowRunId: string;
  checkpoint: AgentWorkflowCheckpoint;
}

export const CHECKPOINT_DIR = 'checkpoints';

/** One Omega checkpoint per task, as `<dir>/checkpoints/<first 16 hex digits of sha256(task id)>.json`. */
export class CheckpointStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = join(dir, CHECKPOINT_DIR);
  }

  fileOf(taskId: string): string {
    const name = createHash('sha256').update(taskId, 'utf8').digest('hex').slice(0, 16);
    return join(this.dir, `${name}.json`);
  }

  /** Writes a temporary file in the same folder, fsyncs it and renames it over the old one. */
  save(taskId: string, saved: SavedCheckpoint): void {
    mkdirSync(this.dir, { recursive: true });
    const file = this.fileOf(taskId);
    const temp = `${file}.${process.pid}.tmp`;
    const text = `${JSON.stringify({ taskId, workflowRunId: saved.workflowRunId, checkpoint: saved.checkpoint })}\n`;
    const fd = openSync(temp, 'w');
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      renameSync(temp, file);
    } catch (err) {
      rmSync(temp, { force: true });
      throw err;
    }
  }

  /** The saved checkpoint, or `undefined` when the file is missing, does not parse or belongs to another task. */
  load(taskId: string): SavedCheckpoint | undefined {
    let text: string;
    try {
      text = readFileSync(this.fileOf(taskId), 'utf8');
    } catch {
      return undefined;
    }
    const parsed = parseJson(text);
    if (!isRecord(parsed) || parsed.taskId !== taskId) return undefined;
    const { workflowRunId, checkpoint } = parsed;
    if (typeof workflowRunId !== 'string' || !isRecord(checkpoint)) return undefined;
    return { workflowRunId, checkpoint: checkpoint as unknown as AgentWorkflowCheckpoint };
  }
}
