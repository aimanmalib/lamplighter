import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixer } from './agents/fixer.js';
import { createGatekeeper } from './agents/gatekeeper.js';
import { createPlanner } from './agents/planner.js';
import { createReporter } from './agents/reporter.js';
import { createScout } from './agents/scout.js';
import { createVerifier } from './agents/verifier.js';
import { CheckpointStore } from './checkpoint.js';
import { assertReadyForNight, inState, stateRoot, type LamplighterConfig } from './config.js';
import { claimCrew } from './crew-lock.js';
import { drillSchedule, importDrills } from './drill.js';
import { runCommand } from './exec.js';
import { GitHub } from './github.js';
import { Journal, type JournalEntry, type JsonObject } from './journal.js';
import { askAgent, type AskAgent } from './llm.js';
import { nightDir, reportLinks, TIRION_FOLDER } from './night-paths.js';
import { nightDeadline } from './night-state.js';
import { runNight } from './night.js';
import { REPORT_BASE, writeReport } from './report-files.js';
import { defaultScannerBin, runAnalysis, type AnalysisScope } from './scanner.js';
import { readSecret } from './secrets.js';
import { SonarClient, type SonarIssue } from './sonar.js';
import type { StepHandlers } from './steps.js';
import { TirionFixer } from './tirion.js';
import { Workspace } from './workspace.js';

/** What the crew works with; `buildCrew` makes the real ones, tests pass fakes. */
export interface Crew {
  /** Clones and installs the target once. */
  ensure(): Promise<void>;
  /** Open issues on the base branch now. */
  openIssues(): Promise<number>;
  baseSha(): Promise<string>;
  scout(): Promise<SonarIssue[]>;
  current(key: string): Promise<SonarIssue | undefined>;
  handlers: StepHandlers;
  checkpoints: CheckpointStore;
  /** The Reporter: counts the issues and journals the report's opening. */
  report(): Promise<void>;
}

export interface CrewContext {
  config: LamplighterConfig;
  /** The night's folder. */
  dir: string;
  journal: Journal;
  secrets: { modelKey: string; sonarToken: string };
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

export interface CrewDeps {
  build?: (ctx: CrewContext) => Crew | Promise<Crew>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Where the secrets come from; both are deleted from it once read. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

export interface CrewResult {
  reason: string;
  /** The report's file names in the night's folder. */
  report: [string, string];
}

const ACTOR = 'crew';
const HOUR_MS = 3_600_000;

/** Builds the real crew: workspace, GitHub, SonarQube, scanner, Tirion and the six agents. */
export function buildCrew(ctx: CrewContext): Crew {
  const { config, journal, secrets } = ctx;
  const { target, sonar: sonarConfig, github: githubConfig } = config;
  const root = stateRoot(config);
  const workspace = new Workspace({
    dir: join(root, config.paths.workspace),
    url: `https://github.com/${target.repo}.git`,
    baseBranch: target.baseBranch,
    install: target.install,
    commandTimeoutMs: target.commandTimeoutSeconds * 1000,
    gitTimeoutMs: githubConfig.timeoutSeconds * 1000,
    committer: githubConfig.committer,
    exec: runCommand,
  });
  const github = new GitHub({
    repo: target.repo,
    baseBranch: target.baseBranch,
    branchPrefix: githubConfig.branchPrefix,
    command: githubConfig.command,
    cwd: workspace.dir,
    timeoutMs: githubConfig.timeoutSeconds * 1000,
    exec: runCommand,
  });
  const sonar = new SonarClient({
    host: sonarConfig.host,
    project: target.sonarProject,
    token: secrets.sonarToken,
    requestTimeoutMs: sonarConfig.requestTimeoutSeconds * 1000,
    poll: sonarConfig.poll,
    now: ctx.now,
    sleep: ctx.sleep,
  });
  const analyse = (scope: AnalysisScope) =>
    runAnalysis({
      cwd: workspace.dir,
      host: sonarConfig.host,
      organization: sonarConfig.organization,
      project: target.sonarProject,
      token: secrets.sonarToken,
      scannerBin: defaultScannerBin(),
      timeoutMs: sonarConfig.scanTimeoutSeconds * 1000,
      scope,
    });
  const tirion = new TirionFixer({ config, tirionHome: join(root, TIRION_FOLDER), secrets, journal, now: ctx.now });
  const ask: AskAgent = (input) => askAgent({ ...input, apiKey: secrets.modelKey });
  const scout = createScout({ config, sonar, github });
  const fixer = createFixer({ config, workspace, tirion, journal });
  const verifier = createVerifier({ config, workspace, github, sonar, analyse });
  const gatekeeper = createGatekeeper({ config, github, sonar, journal, now: ctx.now });
  const planner = createPlanner({ config, workspace, ask, journal });
  const report = createReporter({ config, journal, sonar, ask, links: reportLinks(config) });
  return {
    ensure: () => workspace.ensure(),
    openIssues: async () => (await sonar.openIssues({ branch: target.baseBranch })).length,
    baseSha: () => workspace.fetchBase(),
    scout: () => scout.scout(),
    current: (key) => scout.current(key),
    handlers: { brief: planner, pin: fixer.pin, fix: fixer.fix, verify: verifier.verify, merge: gatekeeper.merge, record: verifier.record },
    checkpoints: new CheckpointStore(ctx.dir),
    report,
  };
}

function stopReasonOf(entries: readonly JournalEntry[]): string | undefined {
  const finished = entries.findLast((e) => e.event === 'night.finished');
  if (finished === undefined) return undefined;
  return typeof finished.data.reason === 'string' ? finished.data.reason : 'finished';
}

function reportOptions(config: LamplighterConfig): Parameters<typeof writeReport>[1] {
  return { links: reportLinks(config), locale: config.locale, defaultLocale: config.locale, timeZone: config.timeZone };
}

/** Reads both secrets, then deletes them from `env`, so no child process inherits them, also when one is missing. */
function takeSecrets(config: LamplighterConfig, env: Record<string, string | undefined>): CrewContext['secrets'] {
  const file = inState(config, config.paths.secretsFile);
  const keyEnv = config.models.tirion.keyEnv;
  const tokenEnv = config.sonar.tokenEnv;
  try {
    return { modelKey: readSecret(keyEnv, { env, file }), sonarToken: readSecret(tokenEnv, { env, file }) };
  } finally {
    Reflect.deleteProperty(env, keyEnv);
    Reflect.deleteProperty(env, tokenEnv);
  }
}

/** The extra fields of `night.started` for a new night, with the drill moments logged. */
async function planNight(config: LamplighterConfig, name: string, crew: Crew, journal: Journal, now: () => Date): Promise<JsonObject> {
  const openIssues = await crew.openIssues();
  const baseSha = await crew.baseSha();
  const start = now();
  // A night may end early once minHours have passed: the drills fall before that.
  const end = Math.min(nightDeadline(start, config.night).getTime(), start.getTime() + config.night.minHours * HOUR_MS);
  const drills = drillSchedule(config.drills, start, new Date(end)).map((d) => d.toISOString());
  for (const [i, at] of drills.entries()) journal.logLine(ACTOR, `drill ${i + 1} of ${drills.length} planned for ${at}`);
  return {
    night: name,
    openIssues,
    drills,
    drillSeed: config.drills.seed,
    target: { repo: config.target.repo, branch: config.target.baseBranch, baseSha },
  };
}

/**
 * One whole night, or the rest of it after a crash: claims the night, imports pulled drills, runs the night, asks the
 * Reporter and writes the morning report. Nothing is appended to the journal after the report is written.
 */
export async function runCrew(config: LamplighterConfig, name: string, deps: CrewDeps = {}): Promise<CrewResult> {
  assertReadyForNight(config);
  const dir = nightDir(config, name);
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => delay(ms).then(() => undefined));
  claimCrew(dir, { now });
  const journal = Journal.open(dir, { timeZone: config.timeZone, now });
  const entries = journal.entries();
  const done = stopReasonOf(entries);
  if (done !== undefined && entries.some((e) => e.event === 'report.narrative')) {
    const names: [string, string] = [`${REPORT_BASE}.md`, `${REPORT_BASE}.html`];
    const missing = names.some((file) => !existsSync(join(dir, file)));
    return { reason: done, report: missing ? writeReport(dir, reportOptions(config)) : names };
  }
  const secrets = takeSecrets(config, deps.env ?? process.env);
  const crew = await (deps.build ?? buildCrew)({ config, dir, journal, secrets, now, sleep });
  await crew.ensure();
  await importDrills(dir, journal, { sleep, now });
  const isNew = !journal.entries().some((e) => e.event === 'night.started');
  const header = isNew ? await planNight(config, name, crew, journal, now) : undefined;
  const stopFile = inState(config, config.stopFile);
  const { reason } = await runNight({
    config,
    journal,
    checkpoints: crew.checkpoints,
    handlers: crew.handlers,
    scout: () => crew.scout(),
    current: (key) => crew.current(key),
    baseSha: () => crew.baseSha(),
    stopRequested: () => existsSync(stopFile),
    header,
    now,
    sleep,
  });
  await crew.report();
  return { reason, report: writeReport(dir, reportOptions(config)) };
}
