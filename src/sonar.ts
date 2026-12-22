import { setTimeout as delay } from 'node:timers/promises';
import { compareCodeUnits } from './journal.js';
import { integerField, isRecord, recordField, SHA40, stringField, type JsonRecord } from './json.js';

export type Scope = { branch: string } | { pullRequest: string };

/** A SonarQube Web API problem. The message names the method and path, never the query or the token. */
export class SonarError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'SonarError';
    this.status = status;
  }
}

export type GateStatus = 'OK' | 'ERROR' | 'NONE';

export interface Condition {
  status: string;
  metricKey: string;
  comparator?: string;
  errorThreshold?: string;
  actualValue?: string;
}

export interface Gate {
  status: GateStatus;
  failed: Condition[];
}

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  file: string;
  startLine: number | undefined;
  endLine: number | undefined;
  message: string;
}

export interface IssueState {
  issue: SonarIssue;
  open: boolean;
  status: string;
  resolution?: string;
}

export interface CeTask {
  id: string;
  status: string;
  analysisId?: string;
  submittedAt?: string;
  executedAt?: string;
}

export interface PullRequestAnalysis {
  key: string;
  base?: string;
  qualityGateStatus?: string;
  analysisDate?: string;
  commitSha?: string;
}

export interface GateReceipt {
  pullRequest: string;
  analysisKey: string;
  revision: string;
  status: GateStatus;
  fetchedAt: string;
  executedAt: string;
}

export interface SonarClientOptions {
  host: string;
  project: string;
  token: string;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Time limit of one attempt, response body included. */
  requestTimeoutMs: number;
  poll: { intervalSeconds: number; timeoutSeconds: number };
}

type Params = Record<string, string | undefined>;

const MAX_ATTEMPTS = 3;
const PAGE_SIZE = 500;
const MAX_RESULTS = 10_000;
const GATE_STATUSES: ReadonlySet<string> = new Set(['OK', 'ERROR', 'NONE']);
const DONE_STATUSES: ReadonlySet<string> = new Set(['CLOSED', 'RESOLVED']);

/** One attempt's outcome; a failure says whether another attempt may help. */
type Attempt = { ok: true; body: JsonRecord } | { ok: false; error: SonarError; retry: boolean };

function scopeParams(scope: Scope): Params {
  return 'branch' in scope ? { branch: scope.branch } : { pullRequest: scope.pullRequest };
}

/** SonarQube dates look like `2026-12-21T19:15:58+0000`; returns ISO-8601 UTC with milliseconds. */
export function toIsoUtc(value: string, what: string): string {
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) throw new SonarError(`${what} is not a date`);
  return new Date(ms).toISOString();
}

function retryable(status: number): boolean {
  return status === 429 || status >= 500;
}

/** `work`, unless `signal` aborts first; then it rejects with the abort reason. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  return Promise.race([work, aborted]);
}

export class SonarClient {
  private readonly host: string;
  private readonly project: string;
  /** `undefined` for an empty token: no `Authorization` header, as for a public project. */
  private readonly auth: string | undefined;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly requestTimeoutMs: number;
  private readonly poll: { intervalSeconds: number; timeoutSeconds: number };

  constructor(opts: SonarClientOptions) {
    this.host = opts.host.endsWith('/') ? opts.host : `${opts.host}/`;
    this.project = opts.project;
    const credentials = Buffer.from(`${opts.token}:`, 'utf8').toString('base64');
    this.auth = opts.token === '' ? undefined : `Basic ${credentials}`;
    this.requestTimeoutMs = opts.requestTimeoutMs;
    this.fetchFn = opts.fetch ?? globalThis.fetch;
    this.now = opts.now ?? (() => new Date());
    this.sleep = opts.sleep ?? ((ms) => delay(ms).then(() => undefined));
    this.poll = opts.poll;
  }

  /**
   * One GET with up to two retries on a network error, a timeout, 429 or 5xx. Returns the parsed JSON
   * object.
   */
  private async get(path: string, params: Params): Promise<JsonRecord> {
    const url = new URL(path, this.host);
    for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, value);
    const what = `GET ${path}`;
    for (let attempt = 1; ; attempt++) {
      const result = await this.attempt(url, what);
      if (result.ok) return result.body;
      if (!result.retry || attempt >= MAX_ATTEMPTS) throw result.error;
      await this.sleep(1000 * attempt);
    }
  }

  /** One request, body included, limited to `requestTimeoutMs`. */
  private async attempt(url: URL, what: string): Promise<Attempt> {
    const signal = AbortSignal.timeout(this.requestTimeoutMs);
    const lost = (): Attempt => {
      const limit = `${this.requestTimeoutMs} ms`;
      const reason = signal.aborted ? `timed out after ${limit}` : 'network error';
      return { ok: false, error: new SonarError(`${what} failed: ${reason}`), retry: true };
    };
    let response: Response;
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (this.auth !== undefined) headers.Authorization = this.auth;
      response = await untilAborted(this.fetchFn(url, { method: 'GET', headers, signal }), signal);
    } catch {
      return lost();
    }
    if (!response.ok) {
      const error = new SonarError(`${what} failed: HTTP ${response.status}`, response.status);
      return { ok: false, error, retry: retryable(response.status) };
    }
    let parsed: unknown;
    try {
      parsed = await untilAborted(response.json(), signal);
    } catch {
      if (signal.aborted) return lost();
      parsed = undefined;
    }
    if (!isRecord(parsed)) return { ok: false, error: new SonarError(`${what}: malformed response`, response.status), retry: false };
    return { ok: true, body: parsed };
  }

  async gate(scope: Scope): Promise<Gate> {
    const path = 'api/qualitygates/project_status';
    const body = await this.get(path, { projectKey: this.project, ...scopeParams(scope) });
    const projectStatus = recordField(body, 'projectStatus');
    const status = projectStatus === undefined ? undefined : stringField(projectStatus, 'status');
    if (status === undefined) throw new SonarError(`GET ${path}: malformed response`);
    if (!GATE_STATUSES.has(status)) throw new SonarError(`GET ${path}: unknown gate status ${JSON.stringify(status)}`);
    const conditions = projectStatus?.conditions ?? [];
    if (!Array.isArray(conditions)) throw new SonarError(`GET ${path}: malformed response`);
    const failed: Condition[] = [];
    for (const raw of conditions) {
      const condition = this.condition(raw, path);
      if (condition.status !== 'OK') failed.push(condition);
    }
    return { status: status as GateStatus, failed };
  }

  private condition(raw: unknown, path: string): Condition {
    const status = isRecord(raw) ? stringField(raw, 'status') : undefined;
    const metricKey = isRecord(raw) ? stringField(raw, 'metricKey') : undefined;
    if (!isRecord(raw) || status === undefined || metricKey === undefined) {
      throw new SonarError(`GET ${path}: malformed response`);
    }
    const out: Condition = { status, metricKey };
    for (const key of ['comparator', 'errorThreshold', 'actualValue'] as const) {
      const value = stringField(raw, key);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  private issueFrom(raw: unknown, path: string): { issue: SonarIssue; status: string; resolution?: string } {
    if (!isRecord(raw)) throw new SonarError(`GET ${path}: malformed response`);
    const fields = ['key', 'rule', 'severity', 'component', 'message', 'status'].map((k) => stringField(raw, k));
    const [key, rule, severity, component, message, status] = fields;
    if (fields.includes(undefined)) throw new SonarError(`GET ${path}: malformed response`);
    const prefix = `${this.project}:`;
    const file = component!.startsWith(prefix) ? component!.slice(prefix.length) : component!;
    const range = recordField(raw, 'textRange');
    const startLine = (range && integerField(range, 'startLine')) ?? integerField(raw, 'line');
    const endLine = (range && integerField(range, 'endLine')) ?? startLine;
    const issue: SonarIssue = { key: key!, rule: rule!, severity: severity!, file, startLine, endLine, message: message! };
    const resolution = stringField(raw, 'resolution');
    return resolution === undefined ? { issue, status: status! } : { issue, status: status!, resolution };
  }

  /** Every open issue of the scope, all pages read; more than 10 000 throws instead of returning a part. */
  async openIssues(scope: Scope, { rules }: { rules?: readonly string[] } = {}): Promise<SonarIssue[]> {
    const path = 'api/issues/search';
    const issues: SonarIssue[] = [];
    for (let page = 1; ; page++) {
      const { total, issues: list } = await this.issuePage(path, scope, page, rules);
      if (total > MAX_RESULTS) throw new SonarError(`GET ${path}: ${total} issues is more than the API can list`);
      for (const raw of list) issues.push(this.issueFrom(raw, path).issue);
      if (issues.length >= total) break;
      if (list.length === 0) throw new SonarError(`GET ${path}: page ${page} is empty after ${issues.length} of ${total} issues`);
    }
    return issues.sort(compareIssues);
  }

  /** One page of open issues, its `paging.total` checked; the issues stay raw for `issueFrom`. */
  private async issuePage(
    path: string,
    scope: Scope,
    page: number,
    rules: readonly string[] | undefined,
  ): Promise<{ total: number; issues: unknown[] }> {
    const body = await this.get(path, {
      componentKeys: this.project,
      resolved: 'false',
      ps: String(PAGE_SIZE),
      p: String(page),
      rules: rules && rules.length > 0 ? rules.join(',') : undefined,
      ...scopeParams(scope),
    });
    const paging = recordField(body, 'paging');
    const total = paging === undefined ? undefined : integerField(paging, 'total');
    const list = body.issues;
    if (total === undefined || !Array.isArray(list)) throw new SonarError(`GET ${path}: malformed response`);
    return { total, issues: list };
  }

  /** One issue by key, open or not; `undefined` when the scope does not have it. */
  async issue(key: string, scope: Scope): Promise<IssueState | undefined> {
    const path = 'api/issues/search';
    const body = await this.get(path, { issues: key, componentKeys: this.project, ...scopeParams(scope) });
    const list = body.issues;
    if (!Array.isArray(list)) throw new SonarError(`GET ${path}: malformed response`);
    for (const raw of list) {
      const found = this.issueFrom(raw, path);
      if (found.issue.key !== key) continue;
      const open = found.resolution === undefined && !DONE_STATUSES.has(found.status);
      return { ...found, open };
    }
    return undefined;
  }

  async task(id: string): Promise<CeTask> {
    const path = 'api/ce/task';
    const task = recordField(await this.get(path, { id }), 'task');
    const taskId = task === undefined ? undefined : stringField(task, 'id');
    const status = task === undefined ? undefined : stringField(task, 'status');
    if (task === undefined || taskId === undefined || status === undefined) {
      throw new SonarError(`GET ${path}: malformed response`);
    }
    const out: CeTask = { id: taskId, status };
    for (const key of ['analysisId', 'submittedAt', 'executedAt'] as const) {
      const value = stringField(task, key);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  /** Polls a background task until `SUCCESS`; `FAILED`, `CANCELED` or the poll timeout throws. */
  async waitForTask(id: string): Promise<CeTask> {
    const started = this.now().getTime();
    for (;;) {
      const task = await this.task(id);
      if (task.status === 'SUCCESS') return task;
      if (task.status !== 'PENDING' && task.status !== 'IN_PROGRESS') {
        throw new SonarError(`analysis task ended ${task.status}`);
      }
      if (this.now().getTime() - started >= this.poll.timeoutSeconds * 1000) {
        throw new SonarError(`analysis task still ${task.status} after ${this.poll.timeoutSeconds} s`);
      }
      await this.sleep(this.poll.intervalSeconds * 1000);
    }
  }

  async pullRequest(key: string): Promise<PullRequestAnalysis | undefined> {
    const path = 'api/project_pull_requests/list';
    const list = (await this.get(path, { project: this.project })).pullRequests;
    if (!Array.isArray(list)) throw new SonarError(`GET ${path}: malformed response`);
    const raw: unknown = list.find((entry) => isRecord(entry) && entry.key === key);
    if (!isRecord(raw)) return undefined;
    const out: PullRequestAnalysis = { key };
    const base = stringField(raw, 'base');
    const status = recordField(raw, 'status');
    const qualityGateStatus = status === undefined ? undefined : stringField(status, 'qualityGateStatus');
    const analysisDate = stringField(raw, 'analysisDate');
    const commit = recordField(raw, 'commit');
    const commitSha = commit === undefined ? undefined : stringField(commit, 'sha');
    if (base !== undefined) out.base = base;
    if (qualityGateStatus !== undefined) out.qualityGateStatus = qualityGateStatus;
    if (analysisDate !== undefined) out.analysisDate = analysisDate;
    if (commitSha !== undefined) out.commitSha = commitSha;
    return out;
  }

  /**
   * Waits for the analysis task, then reads the pull request gate from two endpoints. Throws when they
   * disagree. Non-OK receipts are returned too.
   */
  async receipt(pullRequest: string, taskId: string): Promise<GateReceipt> {
    const task = await this.waitForTask(taskId);
    if (task.analysisId === undefined || task.executedAt === undefined) {
      throw new SonarError('analysis task has no analysisId or executedAt');
    }
    const fetchedAt = this.now().toISOString();
    const gate = await this.gate({ pullRequest });
    const entry = await this.pullRequest(pullRequest);
    if (entry === undefined) throw new SonarError(`pull request ${pullRequest} is not listed by SonarQube`);
    if (entry.qualityGateStatus !== gate.status) {
      throw new SonarError(
        `gate of pull request ${pullRequest} disagrees: project_status ${gate.status}, pull request list ${entry.qualityGateStatus ?? 'none'}`,
      );
    }
    if (entry.commitSha === undefined || !SHA40.test(entry.commitSha)) {
      throw new SonarError(`pull request ${pullRequest} has no analysed commit`);
    }
    return {
      pullRequest,
      analysisKey: task.analysisId,
      revision: entry.commitSha,
      status: gate.status,
      fetchedAt,
      executedAt: toIsoUtc(task.executedAt, 'executedAt'),
    };
  }
}

function compareIssues(a: SonarIssue, b: SonarIssue): number {
  const byFile = compareCodeUnits(a.file, b.file);
  if (byFile !== 0) return byFile;
  const lineA = a.startLine ?? 0;
  const lineB = b.startLine ?? 0;
  if (lineA !== lineB) return lineA - lineB;
  return compareCodeUnits(a.key, b.key);
}
