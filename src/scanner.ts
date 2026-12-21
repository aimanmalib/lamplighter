import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { baseEnv, lastLines, runCommand, type Exec } from './exec.js';
import { isRecord } from './json.js';
import { redact } from './secrets.js';
import { SonarError } from './sonar.js';

export type AnalysisScope = { branch: string } | { pullRequest: string; branch: string; base: string };

export interface AnalysisOptions {
  cwd: string;
  host: string;
  organization: string;
  project: string;
  token: string;
  scannerBin: string;
  timeoutMs: number;
  scope: AnalysisScope;
}

export interface AnalysisResult {
  taskId: string;
  project: string;
  dashboardUrl: string;
}

export const REPORT_TASK = join('.scannerwork', 'report-task.txt');

/** Parses `name=value` lines; a value may itself contain `=`. */
export function parseProperties(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split('\n')) {
    const line = raw.replaceAll('\r', '');
    const at = line.indexOf('=');
    if (at <= 0 || line.trimStart().startsWith('#')) continue;
    out.set(line.slice(0, at).trim(), line.slice(at + 1));
  }
  return out;
}

export function scannerArgs(opts: AnalysisOptions): string[] {
  const args = [
    opts.scannerBin,
    `-Dsonar.host.url=${opts.host}`,
    `-Dsonar.organization=${opts.organization}`,
    `-Dsonar.projectKey=${opts.project}`,
  ];
  if ('pullRequest' in opts.scope) {
    args.push(
      `-Dsonar.pullrequest.key=${opts.scope.pullRequest}`,
      `-Dsonar.pullrequest.branch=${opts.scope.branch}`,
      `-Dsonar.pullrequest.base=${opts.scope.base}`,
    );
  }
  return args;
}

function readReport(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    throw new SonarError('the scanner wrote no report-task.txt');
  }
}

/**
 * Runs the npm scanner from the host (ADR 0004) and returns the background task it queued. A stale
 * `report-task.txt` is deleted first, so it can never be read as this analysis.
 */
export async function runAnalysis(opts: AnalysisOptions, exec: Exec = runCommand): Promise<AnalysisResult> {
  const reportFile = join(opts.cwd, REPORT_TASK);
  rmSync(reportFile, { force: true });
  const result = await exec(process.execPath, scannerArgs(opts), {
    cwd: opts.cwd,
    env: { ...baseEnv(), SONAR_TOKEN: opts.token },
    timeoutMs: opts.timeoutMs,
    secrets: [opts.token],
  });
  if (result.timedOut || result.code !== 0) {
    const tail = redact(lastLines(`${result.stdout}\n${result.stderr}`, 20), [opts.token]);
    const what = result.timedOut ? 'timed out' : `exited ${result.code ?? result.signal ?? 'unknown'}`;
    const detail = tail === '' ? '' : `:\n${tail}`;
    throw new SonarError(`scanner ${what}${detail}`);
  }
  const props = parseProperties(readReport(reportFile));
  const taskId = props.get('ceTaskId');
  const project = props.get('projectKey');
  const dashboardUrl = props.get('dashboardUrl') ?? '';
  if (taskId === undefined || taskId === '') throw new SonarError('report-task.txt has no ceTaskId');
  if (project !== opts.project) {
    throw new SonarError(`report-task.txt names project ${JSON.stringify(project ?? '')}, expected ${JSON.stringify(opts.project)}`);
  }
  return { taskId, project, dashboardUrl };
}

function inScope(dashboardUrl: string, scope: AnalysisScope): boolean {
  let params: URLSearchParams;
  try {
    params = new URL(dashboardUrl).searchParams;
  } catch {
    return false;
  }
  const pullRequests = params.getAll('pullRequest');
  if ('pullRequest' in scope) return pullRequests.length === 1 && pullRequests[0] === scope.pullRequest;
  return pullRequests.length === 0;
}

/**
 * The analysis an earlier scanner run left in `report-task.txt`, only when it names `project` and its dashboard
 * URL belongs to `scope`; `undefined` when the file is missing, incomplete or foreign.
 */
export function reportedTask(cwd: string, scope: AnalysisScope, project: string): AnalysisResult | undefined {
  let text: string;
  try {
    text = readFileSync(join(cwd, REPORT_TASK), 'utf8');
  } catch {
    return undefined;
  }
  const props = parseProperties(text);
  const taskId = props.get('ceTaskId');
  const dashboardUrl = props.get('dashboardUrl');
  if (taskId === undefined || taskId === '' || props.get('projectKey') !== project) return undefined;
  if (dashboardUrl === undefined || !inScope(dashboardUrl, scope)) return undefined;
  return { taskId, project, dashboardUrl };
}

/** Absolute path of the crew's own `@sonar/scan` binary. */
export function defaultScannerBin(): string {
  const require = createRequire(import.meta.url);
  const pkgFile = require.resolve('@sonar/scan/package.json');
  const pkg: unknown = JSON.parse(readFileSync(pkgFile, 'utf8'));
  const bin = isRecord(pkg) ? pkg.bin : undefined;
  let rel: unknown = bin;
  if (isRecord(bin)) rel = bin['sonar-scanner-npm'] ?? Object.values(bin)[0];
  if (typeof rel !== 'string' || rel === '') throw new SonarError('@sonar/scan has no bin entry');
  return join(dirname(pkgFile), rel);
}
