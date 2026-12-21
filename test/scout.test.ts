import { describe, expect, it } from 'vitest';
import { createScout, type ScoutOptions } from '../src/agents/scout.js';
import type { Scope, SonarIssue } from '../src/sonar.js';
import { fakeIssue } from './crew-fakes.js';
import { testConfig } from './helpers.js';

function setup(issues: SonarIssue[], branches: string[] = []) {
  const cfg = testConfig();
  cfg.rules = { allow: ['r:A', 'r:B', 'r:C'], deny: ['r:C'] };
  cfg.target.sources = ['lib/'];
  const asked: Array<{ scope: Scope; rules: readonly string[] | undefined }> = [];
  const sonar: ScoutOptions['sonar'] = {
    openIssues: async (scope, opts) => {
      asked.push({ scope, rules: opts?.rules });
      return issues;
    },
    issue: async (key) => {
      const found = issues.find((i) => i.key === key);
      if (found === undefined) return undefined;
      return { issue: found, open: key !== 'closed', status: key === 'closed' ? 'CLOSED' : 'OPEN' };
    },
  };
  const github: ScoutOptions['github'] = {
    branchName: (key) => `crew/${key}`,
    crewBranches: async () => new Set(branches),
  };
  return { cfg, asked, scout: createScout({ config: cfg, sonar, github }) };
}

describe('scout', () => {
  it('keeps allowed open issues with a line inside the sources, ordered by rule, file and line', async () => {
    const issues = [
      fakeIssue('b-z5', { rule: 'r:B', file: 'lib/z.js', startLine: 5 }),
      fakeIssue('a-b9', { rule: 'r:A', file: 'lib/b.js', startLine: 9 }),
      fakeIssue('a-b2', { rule: 'r:A', file: 'lib/b.js', startLine: 2 }),
      fakeIssue('a-a7', { rule: 'r:A', file: 'lib/a.js', startLine: 7 }),
      fakeIssue('denied', { rule: 'r:C', file: 'lib/a.js' }),
      fakeIssue('unknown', { rule: 'r:D', file: 'lib/a.js' }),
      fakeIssue('no-line', { rule: 'r:A', file: 'lib/a.js', startLine: undefined, endLine: undefined }),
      fakeIssue('outside', { rule: 'r:A', file: 'other/lib/x.js' }),
      fakeIssue('prefix-only', { rule: 'r:A', file: 'library.js' }),
      fakeIssue('taken', { rule: 'r:A', file: 'lib/a.js' }),
    ];
    const { cfg, asked, scout } = setup(issues, ['crew/taken']);
    const keys = (await scout.scout()).map((i) => i.key);
    expect(keys).toEqual(['a-a7', 'a-b2', 'a-b9', 'b-z5']);
    expect(asked).toEqual([{ scope: { branch: cfg.target.baseBranch }, rules: ['r:A', 'r:B'] }]);
  });

  it('asks nothing when every allowed rule is denied', async () => {
    const cfg = testConfig();
    cfg.rules = { allow: ['r:A'], deny: ['r:A'] };
    const scout = createScout({
      config: cfg,
      sonar: { openIssues: async () => { throw new Error('must not ask'); }, issue: async () => undefined },
      github: { branchName: (k) => k, crewBranches: async () => new Set() },
    });
    expect(await scout.scout()).toEqual([]);
  });

  it('returns the current issue only while it is open', async () => {
    const open = fakeIssue('open', { rule: 'r:A', file: 'lib/a.js' });
    const { scout } = setup([open, fakeIssue('closed', { rule: 'r:A', file: 'lib/a.js' })]);
    expect(await scout.current('open')).toEqual(open);
    expect(await scout.current('closed')).toBeUndefined();
    expect(await scout.current('missing')).toBeUndefined();
  });
});
