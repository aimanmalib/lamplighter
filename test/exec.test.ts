import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { baseEnv, ExecError, lastLines, runCommand } from '../src/exec.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lamplighter-exec-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function node(script: string, env: Record<string, string> = {}, timeoutMs = 10_000, secrets?: string[]) {
  return runCommand(process.execPath, ['-e', script], { cwd: dir, env, timeoutMs, ...(secrets ? { secrets } : {}) });
}

describe('runCommand', () => {
  it('returns the exit code and output', async () => {
    const r = await node('process.stdout.write("out"); process.stderr.write("err"); process.exit(3)');
    expect(r).toEqual({ code: 3, signal: null, stdout: 'out', stderr: 'err', timedOut: false });
  });

  it('redacts secrets in stdout and stderr', async () => {
    const r = await node('console.log("t=s3cr3t"); console.error("s3cr3t!")', {}, 10_000, ['s3cr3t']);
    expect(r.stdout).toBe('t=***\n');
    expect(r.stderr).toBe('***!\n');
  });

  it('does not inherit the environment', async () => {
    process.env.LAMPLIGHTER_EXEC_LEAK = 'leak';
    try {
      const r = await node('console.log(JSON.stringify(process.env))', { ONLY: '1' });
      const env = JSON.parse(r.stdout) as Record<string, string>;
      expect(env.ONLY).toBe('1');
      expect(env.LAMPLIGHTER_EXEC_LEAK).toBeUndefined();
      expect(env.PATH).toBeUndefined();
    } finally {
      delete process.env.LAMPLIGHTER_EXEC_LEAK;
    }
  });

  it('ignores stdin', async () => {
    const r = await node('let n=0; process.stdin.on("data",d=>n+=d.length); process.stdin.on("end",()=>console.log(n))');
    expect(r.stdout.trim()).toBe('0');
  });

  it('kills the whole process group on timeout, grandchild included', async () => {
    const marker = join(dir, 'grandchild-survived');
    const grandchild = `setTimeout(()=>require("fs").writeFileSync(${JSON.stringify(marker)},"x"),1500)`;
    const script = `require("child_process").spawn(process.execPath,["-e",${JSON.stringify(grandchild)}],{stdio:"ignore"}); setInterval(()=>{},1000)`;
    const started = Date.now();
    const r = await node(script, {}, 400);
    expect(r.timedOut).toBe(true);
    expect(r.signal).toBe('SIGKILL');
    expect(Date.now() - started).toBeLessThan(1500);
    await new Promise((res) => setTimeout(res, 2000));
    expect(existsSync(marker)).toBe(false);
  });

  it('rejects with ExecError when the command cannot start', async () => {
    const p = runCommand(join(dir, 'no-such-program'), [], { cwd: dir, env: {}, timeoutMs: 1000 });
    await expect(p).rejects.toBeInstanceOf(ExecError);
    await expect(p).rejects.toThrow(/^cannot start no-such-program \(ENOENT\)$/);
  });
});

describe('baseEnv and lastLines', () => {
  it('keeps only PATH, HOME and LANG', () => {
    expect(baseEnv({ PATH: 'p', HOME: 'h', LANG: 'C', SECRET: 'x', GIT_DIR: 'y' })).toEqual({ PATH: 'p', HOME: 'h', LANG: 'C' });
    expect(baseEnv({ PATH: 'p' })).toEqual({ PATH: 'p' });
    expect(Object.keys(baseEnv()).every((k) => ['PATH', 'HOME', 'LANG'].includes(k))).toBe(true);
  });

  it('returns the last non-empty lines', () => {
    expect(lastLines('a\n\nb\r\nc\n', 2)).toBe('b\nc');
  });
});
