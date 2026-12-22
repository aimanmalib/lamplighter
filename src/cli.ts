import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { EXIT_OK, EXIT_RESTART, EXIT_USAGE, resolveNight, UsageError, type CliDeps, type CliIo } from './cli-shared.js';
import { ConfigError, loadConfig } from './config.js';
import { crewAlive, CrewLockError } from './crew-lock.js';
import { runDrills } from './drill.js';
import { LOCALES, type Locale } from './i18n.js';
import { findAbsolutePath } from './journal.js';
import { ledgerCommand } from './ledger.js';
import { nightDir, NightNameError, reportLinks } from './night-paths.js';
import { plugCommand, PlugUsageError, realPlugDeps } from './plug.js';
import { writeReport } from './report-files.js';
import { SecretError } from './secrets.js';
import { nightStatus, statusLines } from './status.js';
import { safeMessage } from './steps.js';
import { verifyCommand } from './verify-command.js';

interface Command {
  run(args: readonly string[], io: CliIo, deps: CliDeps): Promise<number>;
}

const WITHHELD = '(line withheld: contains an absolute path)';
const NO_RESTART: ReadonlyArray<new (...args: never[]) => Error> = [UsageError, ConfigError, NightNameError, CrewLockError, SecretError, PlugUsageError];
const CLI_FILE = fileURLToPath(import.meta.url);

export const USAGE = [
  'usage: lamplighter <command> [arguments]',
  '',
  '  night <name>                     run night <name>, or the rest of it after a crash',
  "  drill <name>                     pull the crew's plug at the planned moments of night <name>",
  '  status [night]                   show how a night is going',
  '  report [night] [--locale en|ms]  render the morning report again from the journal',
  '  plug [--step 1..6] [--times n] [--keep]  pull the plug of a rehearsal night (offline) and check the resume',
  '  ledger                           count the lines of src/ that Tirion wrote, from git blame',
  '  verify <night> [--offline]       check a night against its files, SonarQube and GitHub',
  '  ready                            check that everything a night needs answers (exit 0 all pass, 1 not, 2 config)',
  '  help                             show this text',
  '',
  '[night] is a night name below the state folder or a folder with run.jsonl; left out, the night whose run.jsonl',
  'changed last. Exit codes of night: 0 complete, 2 usage or configuration error or another crew alive, 1 anything else.',
];

const DEFAULTS: CliDeps = {
  loadConfig: () => loadConfig(),
  // Only `night` needs the crew, and with it Omega: loaded when it runs, so the other commands start fast.
  runCrew: async (config, name) => {
    const { runCrew } = await import('./crew.js');
    return runCrew(config, name);
  },
  runDrills: (deps) => runDrills(deps),
  now: () => new Date(),
  sleep: (ms) => delay(ms).then(() => undefined),
  kill: (pid, signal) => {
    process.kill(pid, signal);
  },
  alive: (record) => crewAlive(record),
};

function oneName(args: readonly string[], command: string): string {
  const [name] = args;
  if (name === undefined || args.length !== 1) throw new UsageError(`${command} needs exactly one night name`);
  return name;
}

function atMostOne(args: readonly string[], command: string): string | undefined {
  if (args.length > 1) throw new UsageError(`${command} takes at most one night`);
  return args[0];
}

function parseReportArgs(args: readonly string[], fallback: Locale): { night?: string; locale: Locale } {
  const rest: string[] = [];
  let locale: string = fallback;
  const items = args[Symbol.iterator]();
  for (const arg of items) {
    if (arg === '--locale') {
      locale = items.next().value ?? '';
    } else if (arg.startsWith('--locale=')) {
      locale = arg.slice('--locale='.length);
    } else if (arg.startsWith('--')) {
      throw new UsageError(`unknown option ${arg}`);
    } else {
      rest.push(arg);
    }
  }
  if (!LOCALES.includes(locale as Locale)) throw new UsageError(`--locale must be one of ${LOCALES.join(', ')}`);
  return { night: atMostOne(rest, 'report'), locale: locale as Locale };
}

const COMMANDS: ReadonlyMap<string, Command> = new Map<string, Command>([
  [
    'night',
    {
      async run(args, io, deps) {
        const name = oneName(args, 'night');
        const { reason, report } = await deps.runCrew(deps.loadConfig(), name);
        io.out(`night ${name} complete: ${reason}`);
        io.out(`report: ${name}/${report[0]}, ${name}/${report[1]}`);
        return EXIT_OK;
      },
    },
  ],
  [
    'drill',
    {
      async run(args, io, deps) {
        const name = oneName(args, 'drill');
        const config = deps.loadConfig();
        const dir = nightDir(config, name);
        const { now, sleep, kill, alive } = deps;
        const result = await deps.runDrills({ dir, config, now, sleep, kill, alive, log: (line) => io.out(line) });
        const end = result.finished ? ', night finished' : '';
        io.out(`drills done: pulled ${result.pulled.length}, failed ${result.failed.length}${end}`);
        return EXIT_OK;
      },
    },
  ],
  [
    'status',
    {
      // Synchronous: a throw here reaches the `try` in `main` like a rejection would.
      run(args, io, deps) {
        const config = deps.loadConfig();
        const dir = resolveNight(config, atMostOne(args, 'status'));
        for (const line of statusLines(nightStatus(dir, config, deps.now(), { alive: deps.alive }))) io.out(line);
        return Promise.resolve(EXIT_OK);
      },
    },
  ],
  [
    'report',
    {
      run(args, io, deps) {
        const config = deps.loadConfig();
        const { night, locale } = parseReportArgs(args, config.locale);
        const dir = resolveNight(config, night);
        const names = writeReport(dir, { links: reportLinks(config), locale, defaultLocale: config.locale, timeZone: config.timeZone });
        const folder = basename(dir);
        io.out(`report written: ${folder}/${names[0]}, ${folder}/${names[1]}`);
        return Promise.resolve(EXIT_OK);
      },
    },
  ],
  [
    'plug',
    {
      run: (args, io, deps) => plugCommand(args, { config: deps.loadConfig(), out: (line) => io.out(line), deps: realPlugDeps(CLI_FILE) }),
    },
  ],
  [
    'ledger',
    {
      async run(args, io, deps) {
        if (args.length > 0) throw new UsageError('ledger takes no arguments');
        return ledgerCommand({ cwd: process.cwd(), config: deps.loadConfig(), out: (line) => io.out(line) });
      },
    },
  ],
  [
    // Hidden: the rehearsal crew process that `plug` starts; not in the usage.
    'plug-crew',
    {
      async run(args) {
        const dir = oneName(args, 'plug-crew');
        const { runPlugCrew } = await import('./plug-crew.js');
        await runPlugCrew(dir);
        return EXIT_OK;
      },
    },
  ],
  ['verify', { run: (args, io, deps) => verifyCommand(args, io, deps) }],
  [
    'ready',
    {
      async run(args, io, deps) {
        if (args.length > 0) throw new UsageError('ready takes no arguments');
        const config = deps.loadConfig();
        // Tirion's checks load Omega: loaded when `ready` runs, so the other commands start fast.
        const { runReady } = await import('./ready.js');
        return runReady({ config, out: (line) => io.out(line) });
      },
    },
  ],
]);

/** Output that never shows an absolute path. */
function guarded(io: CliIo): CliIo {
  const clean = (line: string): string => (findAbsolutePath(line) === undefined ? line : WITHHELD);
  return { out: (line) => io.out(clean(line)), err: (line) => io.err(clean(line)) };
}

/** `<json pointer>: <message>`: the pointer starts with `/` but is no host path, so only the message is checked. */
function problemLine(problem: string): string {
  const at = problem.indexOf(': ');
  if (!problem.startsWith('/') || at < 0) return safeMessage(problem);
  return `${problem.slice(0, at)}: ${safeMessage(problem.slice(at + 2))}`;
}

/** The error as lines; a configuration error keeps one line per problem. */
function errorLines(error: unknown): string[] {
  if (!(error instanceof ConfigError)) return safeMessage(error).split('\n');
  const title = error.message.split('\n')[0] ?? '';
  return [safeMessage(title), ...error.problems.map((problem) => problemLine(problem))];
}

export function exitCodeOf(error: unknown): number {
  return NO_RESTART.some((type) => error instanceof type) ? EXIT_USAGE : EXIT_RESTART;
}

/** Runs one command; returns the exit code. Errors are printed as one message, never as a stack trace. */
export async function main(argv: readonly string[], io: CliIo, deps: Partial<CliDeps> = {}): Promise<number> {
  const safe = guarded(io);
  const [command, ...args] = argv;
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    for (const line of USAGE) safe.out(line);
    return EXIT_OK;
  }
  const entry = COMMANDS.get(command);
  if (entry === undefined) {
    safe.err(`unknown command: ${command}`);
    for (const line of USAGE) safe.err(line);
    return EXIT_USAGE;
  }
  try {
    return await entry.run(args, safe, { ...DEFAULTS, ...deps });
  } catch (error) {
    for (const line of errorLines(error)) safe.err(`error: ${line}`);
    if (error instanceof UsageError) safe.err(`run "help" for the usage`);
    return exitCodeOf(error);
  }
}

function isProgram(): boolean {
  const invoked = process.argv[1];
  if (invoked === undefined) return false;
  try {
    return realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

/** The part of a writable stream that `lineWriter` uses. */
export interface LineStream {
  write(text: string): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

/**
 * Writes lines to `stream`. A closed pipe (`EPIPE`: the reader went away, as in `help | head -1`) is ignored and
 * later lines are dropped, so the command goes on and keeps its exit code; every other stream error is thrown.
 */
export function lineWriter(stream: LineStream): (line: string) => void {
  let closed = false;
  stream.on('error', (error) => {
    if (!('code' in error) || error.code !== 'EPIPE') throw error;
    closed = true;
  });
  return (line) => {
    if (!closed) stream.write(`${line}\n`);
  };
}

if (isProgram()) {
  process.exitCode = await main(process.argv.slice(2), { out: lineWriter(process.stdout), err: lineWriter(process.stderr) });
}
