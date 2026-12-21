/** Small helpers for checking JSON answers from other programs and servers. */

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Parses JSON text; `undefined` when it does not parse. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function stringField(obj: JsonRecord, key: string): string | undefined {
  const value = obj[key];
  return typeof value === 'string' ? value : undefined;
}

export function integerField(obj: JsonRecord, key: string): number | undefined {
  const value = obj[key];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

export function recordField(obj: JsonRecord, key: string): JsonRecord | undefined {
  const value = obj[key];
  return isRecord(value) ? value : undefined;
}

export const SHA40 = /^[0-9a-f]{40}$/;
