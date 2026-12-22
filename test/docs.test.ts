import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { USAGE } from '../src/cli.js';

type Json = Record<string, unknown>;

const readJson = (file: string): Json => JSON.parse(readFileSync(file, 'utf8')) as Json;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `[path, value]` of every field that holds a value and not a group. */
function leaves(node: Json, path: readonly string[] = []): Array<[string, unknown]> {
  return Object.entries(node).flatMap(([key, value]): Array<[string, unknown]> => {
    if (key === '$schema') return [];
    const here = [...path, key];
    return isObject(value) ? leaves(value, here) : [[here.join('.'), value]];
  });
}

/** Long lists are not repeated in the table; it gives their length. */
const shown = (value: unknown): string =>
  Array.isArray(value) && value.length > 3 ? `${value.length} entries, see the file` : `\`${JSON.stringify(value)}\``.replaceAll('","', '", "');

describe('docs/configuration.md', () => {
  const lines = readFileSync('docs/configuration.md', 'utf8').split('\n');

  it.each(leaves(readJson('lamplighter.config.json')))('has a row with the shipped value of %s', (field, value) => {
    expect(lines.filter((line) => line.startsWith(`| \`${field}\` | ${shown(value)} | `))).toHaveLength(1);
  });

  it('has no row for a field that does not exist', () => {
    const rows = lines.filter((line) => line.startsWith('| `'));
    expect(rows).toHaveLength(leaves(readJson('lamplighter.config.json')).length);
  });
});

describe('README.md and the community files', () => {
  const files = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', 'docs/configuration.md'];

  it.each(files)('%s links only to files that exist', (file) => {
    const text = readFileSync(file, 'utf8');
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)].map((match) => match[1] ?? match[2] ?? '');
    const local = targets.filter((target) => !/^(?:https?:|#)/.test(target)).map((target) => target.replace(/#.*$/, ''));
    expect(local.filter((target) => !existsSync(join(dirname(file), target)))).toEqual([]);
  });

  it.each(files)('%s names only npm scripts that exist', (file) => {
    const scripts = Object.keys(readJson('package.json').scripts as Json);
    const named = [...readFileSync(file, 'utf8').matchAll(/npm run (?:-s )?([a-z]+)/g)].map((match) => match[1] ?? '');
    expect(named.filter((name) => !scripts.includes(name))).toEqual([]);
  });

  it('README.md explains every command of the program', () => {
    const readme = readFileSync('README.md', 'utf8');
    const commands = USAGE.flatMap((line) => /^ {2}([a-z]+) /.exec(line)?.[1] ?? []).filter((name) => name !== 'help');
    expect(commands.length).toBeGreaterThan(5);
    expect(commands.filter((name) => !readme.includes(`npm run ${name}`))).toEqual([]);
  });
});
