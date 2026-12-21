import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareCodeUnits } from './journal.js';

export type Locale = 'en' | 'ms';
export type Messages = { [key: string]: string | Messages };
export type Vars = Record<string, string | number>;

export const LOCALES: readonly Locale[] = ['en', 'ms'];

/** `locales/` at the package root; this module lives in `src/` or `dist/`, one level below it. */
export const DEFAULT_LOCALES_DIR = fileURLToPath(new URL('../locales/', import.meta.url));

export class Translator {
  constructor(
    readonly locale: Locale,
    readonly messages: Messages,
  ) {}

  /** Looks up a dotted key and replaces `{name}` placeholders. Missing keys and variables throw. */
  t(key: string, vars: Vars = {}): string {
    let node: string | Messages | undefined = this.messages;
    for (const part of key.split('.')) {
      node = typeof node === 'object' && Object.hasOwn(node, part) ? node[part] : undefined;
    }
    if (typeof node !== 'string') throw new Error(`missing message "${key}" in locale ${this.locale}`);
    return node.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
      if (!Object.hasOwn(vars, name)) throw new Error(`missing variable "${name}" for message "${key}"`);
      return String(vars[name]);
    });
  }
}

let current: Translator | undefined;

/** Reads `<dir>/<locale>.json` and makes it the locale used by `t`. */
export function loadLocale(locale: Locale, dir: string = DEFAULT_LOCALES_DIR): Translator {
  if (!LOCALES.includes(locale)) throw new Error(`unsupported locale ${JSON.stringify(locale)}`);
  const messages = JSON.parse(readFileSync(join(dir, `${locale}.json`), 'utf8')) as Messages;
  current = new Translator(locale, messages);
  return current;
}

/** Translates with the locale last loaded by `loadLocale`. */
export function t(key: string, vars?: Vars): string {
  if (!current) throw new Error('no locale loaded; call loadLocale first');
  return current.t(key, vars);
}

/** Sorted dotted keys of every leaf in a message tree. */
export function localeKeys(obj: Messages, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix === '' ? k : `${prefix}.${k}`;
    if (v !== null && typeof v === 'object') keys.push(...localeKeys(v, full));
    else keys.push(full);
  }
  // Code-unit order, so the key list is the same on every machine whatever its locale.
  return prefix === '' ? keys.sort(compareCodeUnits) : keys;
}
