import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadLocale, localeKeys, t, type Locale, type Messages } from '../src/i18n.js';

function read(locale: string): Messages {
  return JSON.parse(readFileSync(join('locales', `${locale}.json`), 'utf8')) as Messages;
}

describe('locales', () => {
  it('en and ms have identical key sets', () => {
    const en = localeKeys(read('en'));
    expect(en).toContain('report.drill.line');
    expect(en).toContain('config.error.notReady');
    expect(localeKeys(read('ms'))).toEqual(en);
  });

  it('localeKeys returns sorted dotted leaf keys', () => {
    expect(localeKeys({ b: 'x', a: { d: 'y', c: 'z' } })).toEqual(['a.c', 'a.d', 'b']);
  });
});

describe('t', () => {
  it('substitutes placeholders', () => {
    const en = loadLocale('en');
    expect(en.t('report.rootHash', { hash: 'abc' })).toBe('Journal root hash: abc');
    expect(t('report.drill.line', { n: 1, time: '03:12', step: 4, repeated: 0 })).toBe(
      'Drill 1: plug pulled at 03:12, resumed from step 4 of 6, 0 repeated',
    );
    loadLocale('ms');
    expect(t('report.title', { night: '2026-12-22' })).toBe('Laporan pagi — 2026-12-22');
  });

  it('throws on a missing key, a non-leaf key or a missing variable', () => {
    loadLocale('en');
    expect(() => t('report.nope')).toThrow(/missing message/);
    expect(() => t('report.sections')).toThrow(/missing message/);
    expect(() => t('report.title')).toThrow(/missing variable/);
  });

  it('reads from another folder and rejects unknown locales', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lamplighter-i18n-'));
    try {
      writeFileSync(join(dir, 'en.json'), JSON.stringify({ hello: 'Hi {who}' }));
      expect(loadLocale('en', dir).t('hello', { who: 'crew' })).toBe('Hi crew');
      expect(() => loadLocale('fr' as Locale, dir)).toThrow(/unsupported locale/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
