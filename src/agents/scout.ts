import type { LamplighterConfig } from '../config.js';
import type { GitHub } from '../github.js';
import { compareCodeUnits } from '../journal.js';
import type { SonarClient, SonarIssue } from '../sonar.js';

export interface ScoutOptions {
  config: Pick<LamplighterConfig, 'target' | 'rules'>;
  sonar: Pick<SonarClient, 'openIssues' | 'issue'>;
  github: Pick<GitHub, 'branchName' | 'crewBranches'>;
}

export interface Scout {
  /** The allowed open issues on the base branch, in the order they should be worked on. */
  scout(): Promise<SonarIssue[]>;
  /** The issue on the base branch now; `undefined` unless it is open. */
  current(key: string): Promise<SonarIssue | undefined>;
}

/** `file` lies below the repository-relative prefix `prefix`. */
export function isUnderPrefix(file: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return file.startsWith(prefix);
  return file === prefix || file.startsWith(`${prefix}/`);
}

export function createScout({ config, sonar, github }: ScoutOptions): Scout {
  const base = { branch: config.target.baseBranch };
  const deny = new Set(config.rules.deny);
  const order = new Map<string, number>();
  for (const [index, rule] of config.rules.allow.entries()) {
    if (!deny.has(rule) && !order.has(rule)) order.set(rule, index);
  }
  const inSources = (file: string): boolean => config.target.sources.some((prefix) => isUnderPrefix(file, prefix));
  const compare = (a: SonarIssue, b: SonarIssue): number => {
    const byRule = (order.get(a.rule) ?? 0) - (order.get(b.rule) ?? 0);
    if (byRule !== 0) return byRule;
    const byFile = compareCodeUnits(a.file, b.file);
    if (byFile !== 0) return byFile;
    const byLine = (a.startLine ?? 0) - (b.startLine ?? 0);
    return byLine === 0 ? compareCodeUnits(a.key, b.key) : byLine;
  };

  return {
    async scout() {
      if (order.size === 0) return [];
      const issues = await sonar.openIssues(base, { rules: [...order.keys()] });
      const taken = await github.crewBranches();
      const wanted = issues.filter(
        (issue) =>
          order.has(issue.rule) &&
          issue.startLine !== undefined &&
          inSources(issue.file) &&
          !taken.has(github.branchName(issue.key)),
      );
      return wanted.sort(compare);
    },
    async current(key) {
      const state = await sonar.issue(key, base);
      return state?.open === true ? state.issue : undefined;
    },
  };
}
