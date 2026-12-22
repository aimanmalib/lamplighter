import { existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tirionHome } from '../src/night-paths.js';
import { tempDirs } from './crew-fakes.js';
import { testConfig } from './helpers.js';

const temp = tempDirs('lamplighter-night-paths-');
let root = '';

beforeEach(() => {
  root = realpathSync(temp.make());
  vi.stubEnv('LAMPLIGHTER_STATE', root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  temp.cleanup();
});

describe('tirionHome', () => {
  it('makes a missing tirion folder below the state root and returns it', () => {
    const home = tirionHome(testConfig());
    expect(home).toBe(join(root, 'tirion'));
    expect(lstatSync(home).isDirectory()).toBe(true);
  });

  it('makes missing parents of the tirion folder', () => {
    const nested = join(root, 'a', 'b');
    vi.stubEnv('LAMPLIGHTER_STATE', nested);
    expect(tirionHome(testConfig())).toBe(join(nested, 'tirion'));
    expect(existsSync(join(nested, 'tirion'))).toBe(true);
  });

  it('returns the real path of a tirion folder that is a link to a folder', () => {
    const target = join(realpathSync(temp.make()), 'real-home');
    mkdirSync(target);
    symlinkSync(target, join(root, 'tirion'));
    expect(tirionHome(testConfig())).toBe(target);
    expect(lstatSync(join(root, 'tirion')).isSymbolicLink()).toBe(true);
  });

  it('throws when the tirion folder is a file', () => {
    writeFileSync(join(root, 'tirion'), 'no folder\n');
    expect(() => tirionHome(testConfig())).toThrow();
  });
});
