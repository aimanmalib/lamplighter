import { describe, expect, it } from 'vitest';
import { SonarClient, SonarError, toIsoUtc, type Scope } from '../src/sonar.js';

const TOKEN = 'sq-token-123456';
const PROJECT = 'crew_target';
const SHA = '9dad'.padEnd(40, 'a');

type Reply = { status?: number; body?: unknown; text?: string } | 'network';

interface Call {
  url: URL;
  auth: string | undefined;
  at: number;
}

function harness(route: (url: URL, calls: Call[]) => Reply) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let clock = Date.parse('2026-12-21T19:16:00.000Z');
  const fetch = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, auth: (init?.headers as Record<string, string>).Authorization, at: clock });
    clock += 10;
    const reply = route(url, calls);
    if (reply === 'network') throw new TypeError('fetch failed');
    const text = reply.text ?? JSON.stringify(reply.body ?? {});
    return new Response(text, { status: reply.status ?? 200 });
  }) as typeof globalThis.fetch;
  const client = new SonarClient({
    host: 'https://sonar.example',
    project: PROJECT,
    token: TOKEN,
    fetch,
    now: () => new Date(clock),
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    requestTimeoutMs: 30_000,
    poll: { intervalSeconds: 3, timeoutSeconds: 30 },
  });
  return { client, calls, sleeps, advance: (ms: number) => (clock += ms) };
}

/** A client over a hand-written fetch, with a short request time limit and instant sleeps. */
function timedClient(fetch: (url: URL, signal: AbortSignal) => Promise<Response>) {
  const signals: AbortSignal[] = [];
  const sleeps: number[] = [];
  const client = new SonarClient({
    host: 'https://sonar.example',
    project: PROJECT,
    token: TOKEN,
    fetch: ((input: URL | string, init?: RequestInit) => {
      signals.push(init!.signal!);
      return fetch(new URL(String(input)), init!.signal!);
    }) as typeof globalThis.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    requestTimeoutMs: 20,
    poll: { intervalSeconds: 3, timeoutSeconds: 30 },
  });
  return { client, signals, sleeps };
}

/** Settles only when `signal` aborts, rejecting with its reason. */
function untilAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }));
}

/** A 200 response whose body never arrives; with `honour`, the body stream errors when `signal` aborts. */
function hangingBody(signal: AbortSignal, honour: boolean): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (honour) signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    },
  });
  return new Response(body, { status: 200 });
}

async function caught(p: Promise<unknown>): Promise<SonarError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(SonarError);
    expect((err as Error).message).not.toContain(TOKEN);
    expect((err as Error).message).not.toContain('?');
    return err as SonarError;
  }
  throw new Error('expected a SonarError');
}

function issue(n: number, file = 'src/a.ts', line?: number) {
  return {
    key: `K${String(n).padStart(4, '0')}`,
    rule: 'typescript:S1481',
    severity: 'MINOR',
    component: `${PROJECT}:${file}`,
    ...(line === undefined ? {} : { line, textRange: { startLine: line, endLine: line + 2 } }),
    message: 'm',
    status: 'OPEN',
  };
}

const gateBody = (status: string, conditions: unknown[] = []) => ({ projectStatus: { status, conditions } });

describe('gate', () => {
  it('sends basic auth and the scope, returns failed conditions', async () => {
    const { client, calls } = harness(() => ({
      body: gateBody('ERROR', [
        { status: 'OK', metricKey: 'a', comparator: 'GT', errorThreshold: '1', actualValue: '1' },
        { status: 'ERROR', metricKey: 'new_reliability_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' },
      ]),
    }));
    const gate = await client.gate({ pullRequest: '7' });
    expect(gate).toEqual({
      status: 'ERROR',
      failed: [{ status: 'ERROR', metricKey: 'new_reliability_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' }],
    });
    const call = calls[0]!;
    expect(call.url.pathname).toBe('/api/qualitygates/project_status');
    expect(Object.fromEntries(call.url.searchParams)).toEqual({ projectKey: PROJECT, pullRequest: '7' });
    expect(call.auth).toBe(`Basic ${Buffer.from(`${TOKEN}:`).toString('base64')}`);
    await client.gate({ branch: 'main' });
    expect(calls[1]!.url.searchParams.get('branch')).toBe('main');
  });

  it('throws on an unknown status or a malformed body', async () => {
    expect((await caught(harness(() => ({ body: gateBody('WARN') })).client.gate({ branch: 'm' }))).message).toMatch(/unknown gate status/);
    await caught(harness(() => ({ text: 'not json' })).client.gate({ branch: 'm' }));
    await caught(harness(() => ({ body: [] })).client.gate({ branch: 'm' }));
    await caught(harness(() => ({ body: { projectStatus: { status: 'OK', conditions: 'x' } } })).client.gate({ branch: 'm' }));
    await caught(harness(() => ({ body: gateBody('OK', [{ status: 'OK' }]) })).client.gate({ branch: 'm' }));
    expect((await harness(() => ({ body: { projectStatus: { status: 'NONE' } } })).client.gate({ branch: 'm' })).status).toBe('NONE');
  });
});

describe('retries', () => {
  it('retries a 5xx and a network error, then succeeds', async () => {
    const h = harness((_u, calls) => {
      if (calls.length === 1) return { status: 503 };
      if (calls.length === 2) return 'network';
      return { body: gateBody('OK') };
    });
    expect((await h.client.gate({ branch: 'm' })).status).toBe('OK');
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps).toHaveLength(2);
  });

  it('does not retry a 401 and gives up after three attempts on 429', async () => {
    const unauthorized = harness(() => ({ status: 401 }));
    const err = await caught(unauthorized.client.gate({ branch: 'm' }));
    expect(err.message).toBe('GET api/qualitygates/project_status failed: HTTP 401');
    expect(err.status).toBe(401);
    expect(unauthorized.calls).toHaveLength(1);
    const busy = harness(() => ({ status: 429 }));
    await caught(busy.client.gate({ branch: 'm' }));
    expect(busy.calls).toHaveLength(3);
    const down = harness(() => 'network');
    expect((await caught(down.client.gate({ branch: 'm' }))).message).toMatch(/network error/);
    expect(down.calls).toHaveLength(3);
  });
});

describe('request time limit', () => {
  it('aborts a request that never answers and retries it like a network error', async () => {
    const { client, signals, sleeps } = timedClient((_url, signal) => untilAbort(signal));
    const err = await caught(client.gate({ branch: 'm' }));
    expect(err.message).toBe('GET api/qualitygates/project_status failed: timed out after 20 ms');
    expect(err.status).toBeUndefined();
    expect(signals).toHaveLength(3);
    expect(new Set(signals).size).toBe(3);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('succeeds when a retry answers in time', async () => {
    let n = 0;
    const { client, signals } = timedClient((_url, signal) => {
      n += 1;
      return n === 1 ? untilAbort(signal) : Promise.resolve(Response.json(gateBody('OK')));
    });
    expect((await client.gate({ branch: 'm' })).status).toBe('OK');
    expect(signals).toHaveLength(2);
  });

  it('turns a body read that hangs into a retried timeout, not a malformed response', async () => {
    for (const honour of [true, false]) {
      const { client, signals } = timedClient(async (_url, signal) => hangingBody(signal, honour));
      const err = await caught(client.gate({ branch: 'm' }));
      expect(err.message).toBe('GET api/qualitygates/project_status failed: timed out after 20 ms');
      expect(signals).toHaveLength(3);
    }
  });

  it('still reports a body that is not JSON as malformed, without a retry', async () => {
    const { client, signals } = timedClient(async () => new Response('not json', { status: 200 }));
    expect((await caught(client.gate({ branch: 'm' }))).message).toBe('GET api/qualitygates/project_status: malformed response');
    expect(signals).toHaveLength(1);
  });
});

describe('openIssues', () => {
  it('reads two pages and sorts by file, line and key', async () => {
    const first = Array.from({ length: 500 }, (_v, i) => issue(1000 - i, i % 2 ? 'src/b.ts' : 'src/a.ts', (i % 7) + 1));
    const second = [issue(1, 'src/a.ts'), issue(2, 'README.md', 5)];
    const { client, calls } = harness((url) => ({
      body: { paging: { pageIndex: 1, pageSize: 500, total: 502 }, issues: url.searchParams.get('p') === '1' ? first : second },
    }));
    const scope: Scope = { pullRequest: '4' };
    const list = await client.openIssues(scope, { rules: ['typescript:S1481', 'typescript:S1128'] });
    expect(list).toHaveLength(502);
    expect(calls.map((c) => c.url.searchParams.get('p'))).toEqual(['1', '2']);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      componentKeys: PROJECT,
      resolved: 'false',
      ps: '500',
      p: '1',
      rules: 'typescript:S1481,typescript:S1128',
      pullRequest: '4',
    });
    expect(list[0]).toEqual({ key: 'K0002', rule: 'typescript:S1481', severity: 'MINOR', file: 'README.md', startLine: 5, endLine: 7, message: 'm' });
    expect(list[1]).toMatchObject({ key: 'K0001', file: 'src/a.ts', startLine: undefined, endLine: undefined });
    for (let i = 2; i < list.length; i++) {
      const [a, b] = [list[i - 1]!, list[i]!];
      const order = a.file < b.file || (a.file === b.file && ((a.startLine ?? 0) < (b.startLine ?? 0) || ((a.startLine ?? 0) === (b.startLine ?? 0) && a.key < b.key)));
      expect(order).toBe(true);
    }
  });

  it('throws above 10 000 results and on malformed pages', async () => {
    const big = harness(() => ({ body: { paging: { total: 10_001 }, issues: [] } }));
    expect((await caught(big.client.openIssues({ branch: 'm' }))).message).toMatch(/more than the API can list/);
    await caught(harness(() => ({ body: { issues: [] } })).client.openIssues({ branch: 'm' }));
    await caught(harness(() => ({ body: { paging: { total: 1 }, issues: [{ key: 'x' }] } })).client.openIssues({ branch: 'm' }));
    const none = harness(() => ({ body: { paging: { total: 0 }, issues: [] } }));
    expect(await none.client.openIssues({ branch: 'm' })).toEqual([]);
  });

  it('throws instead of returning a part when a page comes back empty too early', async () => {
    const first = Array.from({ length: 500 }, (_v, i) => issue(i + 1));
    const short = harness((url) => ({
      body: { paging: { total: 501 }, issues: url.searchParams.get('p') === '1' ? first : [] },
    }));
    const err = await caught(short.client.openIssues({ branch: 'm' }));
    expect(err.message).toBe('GET api/issues/search: page 2 is empty after 500 of 501 issues');
    expect(short.calls).toHaveLength(2);
    const empty = harness(() => ({ body: { paging: { total: 3 }, issues: [] } }));
    await caught(empty.client.openIssues({ branch: 'm' }));
  });
});

describe('issue', () => {
  it('reports open, resolved and missing issues', async () => {
    let answer: unknown[] = [];
    const { client, calls } = harness(() => ({ body: { issues: answer } }));
    answer = [issue(1, 'src/a.ts', 3)];
    expect(await client.issue('K0001', { pullRequest: '2' })).toMatchObject({ open: true, status: 'OPEN', issue: { file: 'src/a.ts' } });
    expect(calls[0]!.url.searchParams.has('resolved')).toBe(false);
    expect(calls[0]!.url.searchParams.get('issues')).toBe('K0001');
    answer = [{ ...issue(1), status: 'CLOSED' }];
    expect((await client.issue('K0001', { branch: 'm' }))?.open).toBe(false);
    answer = [{ ...issue(1), status: 'OPEN', resolution: 'FIXED' }];
    expect(await client.issue('K0001', { branch: 'm' })).toMatchObject({ open: false, resolution: 'FIXED' });
    answer = [issue(2)];
    expect(await client.issue('K0001', { branch: 'm' })).toBeUndefined();
    await caught(harness(() => ({ body: {} })).client.issue('K', { branch: 'm' }));
  });
});

describe('tasks', () => {
  const task = (status: string) => ({ task: { id: 'T1', status, analysisId: 'A1', submittedAt: 's', executedAt: '2026-12-21T19:15:58+0000' } });

  it('polls until SUCCESS', async () => {
    const statuses = ['PENDING', 'IN_PROGRESS', 'SUCCESS'];
    const h = harness(() => ({ body: task(statuses.shift()!) }));
    expect((await h.client.waitForTask('T1')).analysisId).toBe('A1');
    expect(h.sleeps).toEqual([3000, 3000]);
    expect(h.calls[0]!.url.searchParams.get('id')).toBe('T1');
  });

  it('throws on FAILED, CANCELED and a malformed task', async () => {
    expect((await caught(harness(() => ({ body: task('FAILED') })).client.waitForTask('T1'))).message).toMatch(/FAILED/);
    await caught(harness(() => ({ body: task('CANCELED') })).client.waitForTask('T1'));
    await caught(harness(() => ({ body: { task: { id: 'T1' } } })).client.task('T1'));
  });

  it('times out with a fake clock', async () => {
    const h = harness(() => ({ body: task('PENDING') }));
    expect((await caught(h.client.waitForTask('T1'))).message).toMatch(/still PENDING after 30 s/);
    expect(h.sleeps.length).toBeGreaterThanOrEqual(9);
    expect(h.sleeps.length).toBeLessThanOrEqual(11);
  });
});

describe('pullRequest and receipt', () => {
  const prList = (gate: string, sha = SHA) => ({
    pullRequests: [
      { key: '1', base: 'main' },
      { key: '2', base: 'main', status: { qualityGateStatus: gate }, analysisDate: '2026-12-21T19:15:50+0000', commit: { sha } },
    ],
  });

  function receiptHarness(gate: string, listGate: string, sha = SHA) {
    return harness((url) => {
      if (url.pathname === '/api/ce/task') {
        return { body: { task: { id: 'T1', status: 'SUCCESS', analysisId: 'AX', executedAt: '2026-12-21T19:15:58+0000' } } };
      }
      if (url.pathname === '/api/qualitygates/project_status') return { body: gateBody(gate) };
      return { body: prList(listGate, sha) };
    });
  }

  it('finds a pull request entry', async () => {
    const { client } = harness(() => ({ body: prList('OK') }));
    expect(await client.pullRequest('2')).toEqual({ key: '2', base: 'main', qualityGateStatus: 'OK', analysisDate: '2026-12-21T19:15:50+0000', commitSha: SHA });
    expect(await client.pullRequest('1')).toEqual({ key: '1', base: 'main' });
    expect(await client.pullRequest('9')).toBeUndefined();
    await caught(harness(() => ({ body: {} })).client.pullRequest('1'));
  });

  it('returns a receipt with fetchedAt taken before the gate request', async () => {
    const h = receiptHarness('OK', 'OK');
    const r = await h.client.receipt('2', 'T1');
    expect(r).toMatchObject({ pullRequest: '2', analysisKey: 'AX', revision: SHA, status: 'OK', executedAt: '2026-12-21T19:15:58.000Z' });
    const gateCall = h.calls.find((c) => c.url.pathname === '/api/qualitygates/project_status')!;
    expect(Date.parse(r.fetchedAt)).toBeLessThanOrEqual(gateCall.at);
    expect(r.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('returns ERROR as ERROR', async () => {
    expect((await receiptHarness('ERROR', 'ERROR').client.receipt('2', 'T1')).status).toBe('ERROR');
  });

  it('throws when the two gate values disagree, the entry is missing or the sha is bad', async () => {
    expect((await caught(receiptHarness('OK', 'ERROR').client.receipt('2', 'T1'))).message).toMatch(/disagrees/);
    await caught(receiptHarness('OK', 'OK').client.receipt('3', 'T1'));
    await caught(receiptHarness('OK', 'OK', 'nope').client.receipt('2', 'T1'));
    const noAnalysis = harness(() => ({ body: { task: { id: 'T1', status: 'SUCCESS' } } }));
    await caught(noAnalysis.client.receipt('2', 'T1'));
  });

  it('converts SonarQube dates', () => {
    expect(toIsoUtc('2026-12-21T19:15:58+0800', 'x')).toBe('2026-12-21T11:15:58.000Z');
    expect(() => toIsoUtc('yesterday', 'x')).toThrow(SonarError);
  });
});

describe('token', () => {
  it('sends no Authorization header with an empty token, and Basic auth with one', async () => {
    const headers: unknown[] = [];
    const fetch = (async (_input: URL | string, init?: RequestInit) => {
      headers.push(init?.headers);
      return new Response(JSON.stringify({ pullRequests: [] }), { status: 200 });
    }) as typeof globalThis.fetch;
    const poll = { intervalSeconds: 3, timeoutSeconds: 30 };
    const anonymous = new SonarClient({ host: 'https://sonar.example', project: PROJECT, token: '', fetch, requestTimeoutMs: 1000, poll });
    expect(await anonymous.pullRequest('1')).toBeUndefined();
    expect(headers).toEqual([{ Accept: 'application/json' }]);
    const named = harness(() => ({ body: { pullRequests: [] } }));
    await named.client.pullRequest('1');
    expect(named.calls[0]!.auth).toBe('Basic '.concat(Buffer.from(TOKEN.concat(':'), 'utf8').toString('base64')));
  });
});
