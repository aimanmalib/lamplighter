/** Line hits per repository-relative file, read from an lcov tracefile. */
export type Lcov = Map<string, Map<number, number>>;

export interface LineRange {
  /** First line, 1-based. */
  start: number;
  /** Last line, inclusive. */
  end: number;
}

export interface RangeCoverage {
  /** At least one measured line in the range, and none with 0 hits. */
  covered: boolean;
  /** Measured lines in the range. */
  measured: number;
  /** Measured lines in the range with 0 hits, in order. */
  missed: number[];
}

/** `\` becomes `/` and a leading `./` is dropped. */
export function normalizeLcovPath(file: string): string {
  let out = file.trim().replaceAll('\\', '/');
  while (out.startsWith('./')) out = out.slice(2);
  return out;
}

function addHits(lines: Map<number, number>, value: string): void {
  const [lineText, hitsText] = value.split(',');
  const line = Number(lineText);
  const hits = Number(hitsText);
  if (!Number.isInteger(line) || line < 1 || !Number.isFinite(hits) || hits < 0) return;
  lines.set(line, (lines.get(line) ?? 0) + hits);
}

/** Reads `SF`, `DA` and `end_of_record`; a file listed twice adds its hits. */
export function parseLcov(text: string): Lcov {
  const out: Lcov = new Map();
  let current: Map<number, number> | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const file = normalizeLcovPath(line.slice(3));
      current = out.get(file);
      if (current === undefined) {
        current = new Map();
        out.set(file, current);
      }
    } else if (line === 'end_of_record') {
      current = undefined;
    } else if (line.startsWith('DA:') && current !== undefined) {
      addHits(current, line.slice(3));
    }
  }
  return out;
}

/** How the lines `range.start..range.end` of `file` are covered. */
export function coversRange(lcov: Lcov, file: string, range: LineRange): RangeCoverage {
  const lines = lcov.get(normalizeLcovPath(file));
  let measured = 0;
  const missed: number[] = [];
  if (lines !== undefined) {
    for (let line = range.start; line <= range.end; line++) {
      const hits = lines.get(line);
      if (hits === undefined) continue;
      measured += 1;
      if (hits === 0) missed.push(line);
    }
  }
  return { covered: measured > 0 && missed.length === 0, measured, missed };
}
