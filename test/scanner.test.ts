import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultScannerBin, parseProperties, REPORT_TASK, reportedTask, runAnalysis, type AnalysisOptions } from '../src/scanner.js';
import { SonarError } from '../src/sonar.js';
import { fakeExec } from './helpers.js';

const TOKEN = 'scan-token-987';
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lamplighter-scanner-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function options(scope: AnalysisOptions['scope']): AnalysisOptions {
  return {
    cwd: dir,
    host: 'https://sonar.example',
    organization: 'crew-org',
    project: 'crew_target',
    token: TOKEN,
    scannerBin: 'scanner.js',
    timeoutMs: 5000,
    scope,
  };
}

function writeReport(projectKey = 'crew_target'): void {
  mkdirSync(join(dir, '.scannerwork'), { recursive: true });
  writeFileSync(
    join(dir, REPORT_TASK),
    `projectKey=${projectKey}\r\nserverUrl=https://sonar.example\nceTaskId=AZ-task\ndashboardUrl=https://sonar.example/dashboard?id=crew_target&pullRequest=4\n`,
  );
}

describe('runAnalysis', () => {
  it('runs the scanner for a pull request with the token in the environment only', async () => {
    const { exec, calls } = fakeExec(() => {
      writeReport();
      return {};
    });
    const result = await runAnalysis(options({ pullRequest: '4', branch: 'crew/x', base: 'main' }), exec);
    expect(result).toEqual({ taskId: 'AZ-task', project: 'crew_target', dashboardUrl: 'https://sonar.example/dashboard?id=crew_target&pullRequest=4' });
    const call = calls[0]!;
    expect(call.command).toBe(process.execPath);
    expect(call.args).toEqual([
      'scanner.js',
      '-Dsonar.host.url=https://sonar.example',
      '-Dsonar.organization=crew-org',
      '-Dsonar.projectKey=crew_target',
      '-Dsonar.pullrequest.key=4',
      '-Dsonar.pullrequest.branch=crew/x',
      '-Dsonar.pullrequest.base=main',
    ]);
    expect(call.opts.env.SONAR_TOKEN).toBe(TOKEN);
    expect(Object.keys(call.opts.env).every((k) => ['PATH', 'HOME', 'LANG', 'SONAR_TOKEN'].includes(k))).toBe(true);
    expect(call.opts.secrets).toEqual([TOKEN]);
    expect(JSON.stringify(call.args)).not.toContain(TOKEN);
  });

  it('adds nothing for a branch', async () => {
    const { exec, calls } = fakeExec(() => {
      writeReport();
      return {};
    });
    await runAnalysis(options({ branch: 'main' }), exec);
    expect(calls[0]!.args).toHaveLength(4);
  });

  it('never reuses a stale report-task.txt', async () => {
    writeReport();
    const { exec } = fakeExec(() => ({}));
    const err = await runAnalysis(options({ branch: 'main' }), exec).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SonarError);
    expect((err as Error).message).toMatch(/no report-task.txt/);
    expect(existsSync(join(dir, REPORT_TASK))).toBe(false);
  });

  it('throws on a wrong projectKey or a missing ceTaskId', async () => {
    const wrong = fakeExec(() => {
      writeReport('someone_else');
      return {};
    });
    await expect(runAnalysis(options({ branch: 'main' }), wrong.exec)).rejects.toThrow(/someone_else/);
    const noTask = fakeExec(() => {
      mkdirSync(join(dir, '.scannerwork'), { recursive: true });
      writeFileSync(join(dir, REPORT_TASK), 'projectKey=crew_target\n');
      return {};
    });
    await expect(runAnalysis(options({ branch: 'main' }), noTask.exec)).rejects.toThrow(/ceTaskId/);
  });

  it('throws with the last 20 redacted lines on a failure or timeout', async () => {
    const lines = Array.from({ length: 30 }, (_v, i) => `line ${i} ${TOKEN}`).join('\n');
    const failing = fakeExec(() => ({ code: 2, stdout: lines, stderr: 'ERROR: boom' }));
    const err = (await runAnalysis(options({ branch: 'main' }), failing.exec).catch((e: unknown) => e)) as SonarError;
    expect(err).toBeInstanceOf(SonarError);
    expect(err.message).not.toContain(TOKEN);
    expect(err.message.split('\n')).toHaveLength(21);
    expect(err.message).toMatch(/^scanner exited 2:/);
    expect(err.message).toContain('ERROR: boom');
    expect(err.message).not.toContain('line 10 ');
    const slow = fakeExec(() => ({ code: null, signal: 'SIGKILL', timedOut: true }));
    await expect(runAnalysis(options({ branch: 'main' }), slow.exec)).rejects.toThrow(/^scanner timed out$/);
    const killed = fakeExec(() => ({ code: null, signal: 'SIGTERM' }));
    await expect(runAnalysis(options({ branch: 'main' }), killed.exec)).rejects.toThrow(/exited SIGTERM/);
  });
});

describe('reportedTask', () => {
  function report(text: string): void {
    mkdirSync(join(dir, '.scannerwork'), { recursive: true });
    writeFileSync(join(dir, REPORT_TASK), text);
  }
  const pr = { pullRequest: '4', branch: 'crew/x', base: 'main' };

  it('returns the task of the same project and scope', () => {
    writeReport();
    expect(reportedTask(dir, pr, 'crew_target')).toEqual({
      taskId: 'AZ-task',
      project: 'crew_target',
      dashboardUrl: 'https://sonar.example/dashboard?id=crew_target&pullRequest=4',
    });
    report('projectKey=crew_target\nceTaskId=AZ-main\ndashboardUrl=https://sonar.example/dashboard?id=crew_target\n');
    expect(reportedTask(dir, { branch: 'main' }, 'crew_target')?.taskId).toBe('AZ-main');
  });

  it('ignores a missing file, another project, another scope or no task', () => {
    expect(reportedTask(dir, pr, 'crew_target')).toBeUndefined();
    writeReport('someone_else');
    expect(reportedTask(dir, pr, 'crew_target')).toBeUndefined();
    writeReport();
    expect(reportedTask(dir, { ...pr, pullRequest: '5' }, 'crew_target')).toBeUndefined();
    expect(reportedTask(dir, { branch: 'main' }, 'crew_target')).toBeUndefined();
    report('projectKey=crew_target\nceTaskId=AZ-main\ndashboardUrl=https://sonar.example/dashboard?id=crew_target\n');
    expect(reportedTask(dir, pr, 'crew_target')).toBeUndefined();
    report('projectKey=crew_target\ndashboardUrl=https://sonar.example/dashboard?id=crew_target\n');
    expect(reportedTask(dir, { branch: 'main' }, 'crew_target')).toBeUndefined();
    report('projectKey=crew_target\nceTaskId=AZ-x\ndashboardUrl=not a url\n');
    expect(reportedTask(dir, { branch: 'main' }, 'crew_target')).toBeUndefined();
  });
});

describe('helpers', () => {
  it('parses name=value lines with = inside values', () => {
    const p = parseProperties('# c\na=b=c\r\n=x\nnoeq\n');
    expect(p.get('a')).toBe('b=c');
    expect(p.size).toBe(1);
  });

  it('resolves the crew scanner binary', () => {
    const bin = defaultScannerBin();
    expect(isAbsolute(bin)).toBe(true);
    expect(existsSync(bin)).toBe(true);
    expect(bin).toMatch(/@sonar[\\/]scan[\\/]bin[\\/]sonar-scanner\.js$/);
  });
});
