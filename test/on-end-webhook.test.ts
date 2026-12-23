import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// docs/examples/on-end-webhook.sh against a real HTTP server on 127.0.0.1, or a stub curl on PATH for Discord hosts.
const script = resolve('docs/examples/on-end-webhook.sh');
const night = '2026-12-22-night-1';
const secret = 'xyzzy-hook-secret';
const title = 'Morning report: src/rules_block night';
const numbers = ['Merged: 38', 'Needs you: 3', 'Open issues, before and after: 274 to 235'];
const paragraph = 'Two pull requests failed the gate on new\\_maintainability\\_rating & <b>.\nFlaky suites ran again.';
const paragraphText = 'Two pull requests failed the gate on new_maintainability_rating & <b>. Flaky suites ran again.';
const failedLine = `Night ${night} failed. No fix is lost: merged work stays merged.`;

interface Hit {
  method: string;
  contentType: string;
  body: string;
}
interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}
interface Stubbed extends Result {
  args: string[];
  stdin: string;
  body: Record<string, unknown>;
}

let root: string;
let state: string;
let bin: string;
let server: Server;
let port: number;
let hits: Hit[];
let answer: number;

const hookUrl = (): string => `http://127.0.0.1:${port}/services/T000/${secret}`;
const reportPath = (): string => join(state, night, 'MORNING-REPORT.md');

function record(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    hits.push({ method: req.method ?? '', contentType: req.headers['content-type'] ?? '', body: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(answer, answer === 302 ? { location: hookUrl() } : {});
    res.end();
  });
}

function listen(s: Server): Promise<number> {
  return new Promise((done) => s.listen(0, '127.0.0.1', () => done((s.address() as AddressInfo).port)));
}

function close(s: Server): Promise<void> {
  s.closeAllConnections();
  return new Promise((done) => s.close(() => done()));
}

function writeReport(wentWrong: string | null = paragraph): string {
  const lines = ['# Morning report: src/rules\\_block night', '', 'The crew worked (Asia/Kuala\\_Lumpur).', '', '## The night in numbers', ''];
  lines.push('- Merged: 38', '- Confirmed closed by SonarQube: 38 of 38', '- Needs you: 3', '- Open issues, before and after: 274 to 235', '');
  if (wentWrong !== null) lines.push('## What went wrong', '', wentWrong, '');
  lines.push('## Merged', '', '- #12 fixed', '');
  mkdirSync(join(state, night), { recursive: true });
  writeFileSync(reportPath(), lines.join('\n'));
  return reportPath();
}

function expectNoSecret(r: Result): void {
  expect(r.stdout).not.toContain(secret);
  expect(r.stderr).not.toContain(secret);
}

// The environment is built from nothing: PATH, HOME and what the test adds.
function run(args: string[], env: Record<string, string> = {}, path: string = process.env.PATH ?? ''): Promise<Result> {
  const child = spawn('bash', [script, ...args], { env: { PATH: path, HOME: root, ...env } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  return new Promise((done) =>
    child.on('close', (status) => {
      const result = { status, stdout, stderr };
      expectNoSecret(result);
      done(result);
    }),
  );
}

const post = (args: string[] = ['finished', night], env: Record<string, string> = {}): Promise<Result> =>
  run(args, { LAMPLIGHTER_WEBHOOK_URL: hookUrl(), ...env });

function sent(): Record<string, unknown> {
  expect(hits).toHaveLength(1);
  return JSON.parse(hits[0]?.body ?? '') as Record<string, unknown>;
}

const sentText = (): string => String(sent().text);

// A stub curl first on PATH saves its arguments, its standard input and the body, and prints the status.
function stubCurl(): void {
  const file = join(bin, 'curl');
  writeFileSync(
    file,
    `#!/usr/bin/env bash
printf '%s\\n' "$@" >"$STUB_DIR/args"
cat >"$STUB_DIR/stdin"
for a in "$@"; do if [[ "$a" == @* ]]; then cp "\${a#@}" "$STUB_DIR/body"; fi; done
printf '%s' 204
`,
  );
  chmodSync(file, 0o755);
}

async function postStubbed(url: string, env: Record<string, string> = {}): Promise<Stubbed> {
  stubCurl();
  const path = `${bin}${delimiter}${process.env.PATH ?? ''}`;
  const r = await run(['finished', night], { LAMPLIGHTER_WEBHOOK_URL: url, STUB_DIR: root, ...env }, path);
  const args = readFileSync(join(root, 'args'), 'utf8').split('\n');
  expect(args.join(' ')).not.toContain(secret);
  const stdin = readFileSync(join(root, 'stdin'), 'utf8');
  const body = JSON.parse(readFileSync(join(root, 'body'), 'utf8')) as Record<string, unknown>;
  return { ...r, args, stdin, body };
}

function expectPosted(r: Result): void {
  expect(r.status).toBe(0);
  expect(r.stdout).toBe(`on-end-webhook: posted ${night}\n`);
  expect(r.stderr).toBe('');
}

function expectRefused(r: Result, code: number): void {
  expect(r.status).toBe(code);
  expect(r.stdout).toBe('');
  expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'on-end-webhook-'));
  state = join(root, '.local', 'state', 'lamplighter');
  bin = join(root, 'bin');
  mkdirSync(state, { recursive: true });
  mkdirSync(bin);
  hits = [];
  answer = 200;
  server = createServer(record);
  port = await listen(server);
});

afterEach(async () => {
  await close(server);
  rmSync(root, { recursive: true, force: true });
});

describe('on-end-webhook.sh, a finished night', () => {
  it('posts once: the title, the three numbers, the paragraph and the link', async () => {
    writeReport();
    expectPosted(await post(undefined, { LAMPLIGHTER_REPORT_URL: 'https://example.test/report' }));
    expect(hits[0]?.method).toBe('POST');
    expect(hits[0]?.contentType).toBe('application/json');
    const escaped = paragraphText.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;');
    expect(sentText()).toBe([title, ...numbers, '', 'What went wrong', escaped, '', 'Report: https://example.test/report'].join('\n'));
  });

  it('links the path of the report when LAMPLIGHTER_REPORT_URL is unset or empty', async () => {
    writeReport();
    expectPosted(await post(undefined, { LAMPLIGHTER_REPORT_URL: '' }));
    expect(sentText().endsWith(`\n\nReport: ${reportPath()}`)).toBe(true);
  });

  it('escapes &, < and > for Slack and removes the backslashes of Markdown', async () => {
    writeReport();
    expectPosted(await post());
    const text = sentText();
    expect(text).toContain('new_maintainability_rating &amp; &lt;b&gt;.');
    expect(text).toContain('src/rules_block');
    expect(text).not.toContain('\\');
    expect(text).not.toContain('<');
  });

  it('leaves out a missing What went wrong and still sends the rest', async () => {
    writeReport(null);
    expectPosted(await post());
    expect(sentText()).toBe([title, ...numbers, '', `Report: ${reportPath()}`].join('\n'));
  });

  it('says so when the night has no report', async () => {
    expectPosted(await post());
    expect(sentText()).toBe(`Night ${night} finished, but there is no morning report.`);
  });
});

describe('on-end-webhook.sh, a failed night', () => {
  it('sends the reason of FAILED and the link of the report', async () => {
    writeReport();
    writeFileSync(join(state, night, 'FAILED'), `night: ${night}\nreason: the crew ended with exit code 2\n`);
    expectPosted(await post(['failed', night]));
    expect(sentText()).toBe([failedLine, 'reason: the crew ended with exit code 2', `Report: ${reportPath()}`].join('\n'));
  });

  it('sends the short message without a folder, and the link only when LAMPLIGHTER_REPORT_URL is set', async () => {
    expectPosted(await post(['failed', night]));
    expect(sentText()).toBe(failedLine);
    hits = [];
    expectPosted(await post(['failed', night], { LAMPLIGHTER_REPORT_URL: 'https://example.test/r' }));
    expect(sentText()).toBe(`${failedLine}\nReport: https://example.test/r`);
  });
});

describe('on-end-webhook.sh, the URL', () => {
  it('reads the first line of <state>/webhook-url when the variable is unset', async () => {
    writeReport();
    writeFileSync(join(state, 'webhook-url'), `${hookUrl()}\nsecond line\n`);
    expectPosted(await run(['finished', night]));
    expect(sentText()).toContain(title);
  });

  it('prefers the variable to the file', async () => {
    writeReport();
    writeFileSync(join(state, 'webhook-url'), 'http://127.0.0.1:1/wrong\n');
    expectPosted(await post());
    expect(hits).toHaveLength(1);
  });

  it('refuses with exit 2 and no request when there is no URL', async () => {
    writeReport();
    const r = await run(['finished', night], { LAMPLIGHTER_WEBHOOK_URL: '' });
    expectRefused(r, 2);
    expect(r.stderr).toContain('LAMPLIGHTER_WEBHOOK_URL');
    expect(r.stderr).toContain(join(state, 'webhook-url'));
    expect(hits).toHaveLength(0);
  });

  it('refuses a malformed URL without printing it', async () => {
    writeReport();
    const base = `http://127.0.0.1:${port}/${secret}`;
    for (const url of [`ftp://127.0.0.1/${secret}`, `${base} x`, `${base}"x`, `${base}\\x`, `127.0.0.1/${secret}`]) {
      expectRefused(await run(['finished', night], { LAMPLIGHTER_WEBHOOK_URL: url }), 2);
    }
    expect(hits).toHaveLength(0);
  });
});

describe('on-end-webhook.sh, arguments and failures', () => {
  it('refuses bad arguments with usage and exit 2', async () => {
    const cases = [[], ['finished'], ['done', night], ['finished', '../x'], ['finished', '.x'], ['failed', 'a b'], ['finished', night, 'x']];
    for (const args of cases) {
      const r = await post(args);
      expectRefused(r, 2);
      expect(r.stderr).toContain('usage');
    }
    expect(hits).toHaveLength(0);
  });

  it('ends with exit 1 after one request on status 500 and on 302', async () => {
    writeReport();
    for (const status of [500, 302]) {
      hits = [];
      answer = status;
      const r = await post();
      expectRefused(r, 1);
      expect(r.stderr).toContain(String(status));
      expect(hits).toHaveLength(1);
    }
  });

  it('ends with exit 1 and the exit code of curl on a closed port', async () => {
    writeReport();
    await close(server);
    server = createServer(record);
    const closed = await listen(server);
    await close(server);
    const r = await run(['finished', night], { LAMPLIGHTER_WEBHOOK_URL: `http://127.0.0.1:${closed}/${secret}` });
    expectRefused(r, 1);
    expect(r.stderr).toContain('exit code 7');
    server = createServer(record);
    port = await listen(server);
  });
});

describe('on-end-webhook.sh, Discord (stub curl, no request leaves the machine)', () => {
  it('sends content without mentions to discord.com and its subdomains, the URL on standard input only', async () => {
    writeReport();
    for (const host of ['discord.com', 'ptb.discordapp.com', 'Discord.com:443']) {
      const r = await postStubbed(`https://${host}/api/webhooks/1/${secret}`);
      expectPosted(r);
      expect(r.args[0]).toBe('--disable');
      expect(r.stdin).toBe(`url = "https://${host}/api/webhooks/1/${secret}"\n`);
      expect(r.body.allowed_mentions).toEqual({ parse: [] });
      expect(r.body.text).toBeUndefined();
      expect(String(r.body.content)).toContain('new_maintainability_rating & <b>.');
    }
  });

  it('sends text to a host that only looks like Discord or to a path that names it', async () => {
    writeReport();
    for (const url of [`https://discord.com.example.test/${secret}`, `https://hooks.example.test/discord.com/${secret}`]) {
      const r = await postStubbed(url);
      expectPosted(r);
      expect(r.body.content).toBeUndefined();
      expect(String(r.body.text)).toContain(title);
    }
  });

  it('shortens a 3000-character paragraph to keep the content within 2000, the link whole', async () => {
    writeReport('word '.repeat(600).trimEnd());
    const link = `https://example.test/reports/${night}/MORNING-REPORT.html`;
    const r = await postStubbed(`https://discord.com/api/webhooks/1/${secret}`, { LAMPLIGHTER_REPORT_URL: link });
    expectPosted(r);
    const content = String(r.body.content);
    expect(content.length).toBeLessThanOrEqual(2000);
    expect(content.startsWith([title, ...numbers, '', 'What went wrong', 'word'].join('\n'))).toBe(true);
    expect(content.endsWith(`...\n\nReport: ${link}`)).toBe(true);
  });
});
