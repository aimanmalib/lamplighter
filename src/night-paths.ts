import { mkdirSync, realpathSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { stateRoot, type LamplighterConfig } from './config.js';
import type { ReportLinks } from './facts.js';

/** A night name that is no allowed folder name. */
export class NightNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NightNameError';
  }
}

const NIGHT_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Tirion's home below the state root; no night may take its name. */
export const TIRION_FOLDER = 'tirion';

/** The night's folder `<stateRoot>/<name>`; throws `NightNameError` for a name that is no allowed folder. */
export function nightDir(config: LamplighterConfig, name: string): string {
  // `./workspace/` and `workspace` name the same folder.
  const workspaceFolder = normalize(config.paths.workspace)
    .split(/[/\\]/)
    .find((part) => part !== '' && part !== '.');
  if (!NIGHT_NAME.test(name)) throw new NightNameError('a night name is 1 to 64 of a-z, 0-9 and -, starting with a letter or digit');
  if (name === workspaceFolder || name === TIRION_FOLDER) throw new NightNameError(`the night name ${name} is reserved`);
  return join(stateRoot(config), name);
}

/**
 * Tirion's home `<stateRoot>/tirion`, made when missing, as its real path: Tirion's shell sandbox cannot start through
 * a symbolic link, so a linked folder is resolved here. Throws when the folder cannot be made or resolved.
 */
export function tirionHome(config: LamplighterConfig): string {
  const home = join(stateRoot(config), TIRION_FOLDER);
  mkdirSync(home, { recursive: true });
  return realpathSync(home);
}

export function reportLinks(config: LamplighterConfig): ReportLinks {
  return {
    repo: config.target.repo,
    baseBranch: config.target.baseBranch,
    sonarHost: config.sonar.host,
    sonarProject: config.target.sonarProject,
  };
}
