import { resolve } from 'node:path';
import { build, type Metafile } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';

const ENTRY = 'src/cli.ts';
const OMEGA = '@future-agi/omega-core';
/** Modules that load Omega, directly or through others; only `night`, `plug-crew` and `ready` may load them, when they run. */
const HEAVY = ['src/crew.ts', 'src/night.ts', 'src/workflow.ts', 'src/llm.ts', 'src/tirion.ts', 'src/plug-crew.ts', 'src/ready.ts'];
const LIMIT_MS = 60_000;

type Inputs = Metafile['inputs'];

/** The inputs reached from `from` through the edges `follow` accepts, `from` included. */
function reachable(inputs: Inputs, from: readonly string[], follow: (kind: string) => boolean): Set<string> {
  const seen = new Set<string>();
  const queue = [...from];
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (seen.has(path)) continue;
    seen.add(path);
    for (const edge of inputs[path]?.imports ?? []) {
      if (edge.external !== true && follow(edge.kind)) queue.push(edge.path);
    }
  }
  return seen;
}

const isStatic = (kind: string): boolean => kind !== 'dynamic-import';

function importsOmega(inputs: Inputs, path: string): boolean {
  return (inputs[path]?.imports ?? []).some((edge) => edge.path === OMEGA && isStatic(edge.kind));
}

let inputs: Inputs = {};

beforeAll(async () => {
  const result = await build({
    absWorkingDir: resolve('.'),
    entryPoints: [ENTRY],
    bundle: true,
    platform: 'node',
    format: 'esm',
    splitting: true,
    outdir: 'light-start-out',
    write: false,
    metafile: true,
    packages: 'external',
    logLevel: 'error',
  });
  inputs = result.metafile.inputs;
}, LIMIT_MS);

describe('light start of the cli', () => {
  it('bundles the cli with its dynamic imports', () => {
    expect(Object.keys(inputs)).toContain(ENTRY);
    const dynamic = (inputs[ENTRY]?.imports ?? []).filter((edge) => edge.kind === 'dynamic-import').map((edge) => edge.path);
    expect(dynamic.sort()).toEqual(['src/crew.ts', 'src/plug-crew.ts', 'src/ready.ts']);
  });

  it('reaches no input that imports Omega through static imports', () => {
    const light = reachable(inputs, [ENTRY], isStatic);
    expect([...light].filter((path) => importsOmega(inputs, path))).toEqual([]);
    expect([...light].filter((path) => HEAVY.includes(path) || path.startsWith('src/agents/'))).toEqual([]);
  });

  it('loads Omega through the dynamic imports of night, plug-crew and ready', () => {
    const light = reachable(inputs, [ENTRY], isStatic);
    for (const start of ['src/crew.ts', 'src/plug-crew.ts', 'src/ready.ts']) {
      const heavy = [...reachable(inputs, [start], isStatic)].filter((path) => !light.has(path));
      expect(heavy.some((path) => importsOmega(inputs, path)), start).toBe(true);
    }
  });
});
