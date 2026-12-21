import { readFileSync } from 'node:fs';

/** A secret could not be found. The message names the variable only, never a value or a path. */
export class SecretError extends Error {
  readonly variable: string;

  constructor(variable: string, message: string) {
    super(message);
    this.name = 'SecretError';
    this.variable = variable;
  }
}

export interface ReadSecretOptions {
  env?: Record<string, string | undefined>;
  /** Env file with `NAME=value` lines. It is parsed, never executed. */
  file?: string;
}

const NAME = /^[A-Za-z_]\w*$/;
const LINE = /^(?:export\s+)?([A-Za-z_]\w*)\s*=(.*)$/;

function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    if ((first === '"' || first === "'") && value.at(-1) === first) return value.slice(1, -1);
  }
  return value;
}

function readFileText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** The value of the last `NAME=value` line in `text`, or `undefined`. */
export function lastAssignment(text: string, name: string): string | undefined {
  let found: string | undefined;
  for (const rawLine of text.split('\n')) {
    const match = LINE.exec(rawLine.replaceAll('\r', '').trim());
    if (match?.[1] === name) found = unquote(match[2] ?? '');
  }
  return found;
}

/**
 * Reads a secret: the variable from `env` when non-empty, else the last `NAME=value` line of `file`
 * (optional `export `, optional matching quotes). Throws `SecretError` when neither has a value.
 */
export function readSecret(name: string, { env = process.env, file }: ReadSecretOptions = {}): string {
  if (!NAME.test(name)) throw new SecretError(name, 'secret name is not a valid environment variable name');
  const fromEnv = env[name];
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const text = file === undefined ? undefined : readFileText(file);
  const fromFile = text === undefined ? undefined : lastAssignment(text, name);
  if (fromFile !== undefined && fromFile !== '') return fromFile;
  throw new SecretError(name, `secret ${name} is not set in the environment or in the secrets file`);
}

/** Replaces every non-empty secret in `text` with `***`, longest first. */
export function redact(text: string, secrets: readonly (string | undefined)[] = []): string {
  const list = secrets.filter((s): s is string => typeof s === 'string' && s !== '');
  list.sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of list) out = out.replaceAll(secret, '***');
  return out;
}
