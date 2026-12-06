// Parses the options of `scripts/bench-scan.mts`. It lives in its own module
// so tests can check it without importing the benchmark, which no vitest file
// may do (ADR-0051 clause 2).

import { parseArgs } from 'node:util';
import { DEFAULT_CONCURRENCY } from '../src/main/scan/pool.ts';

export interface BenchOptions {
  count: number;
  runs: number;
  load: number;
  /** The git detail pool size passed to `runScan` as `deps.concurrency`. */
  pool: number;
}

/** The pool sizes ADR-0054 clause 2 allows. */
export const MIN_POOL = 4;
export const MAX_POOL = 8;

/** Throws with a message that names the bad option. */
export function parseBenchOptions(argv: readonly string[]): BenchOptions {
  // `pnpm run bench:scan -- --load 4` passes the `--` on.
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  const { values } = parseArgs({
    args,
    options: {
      count: { type: 'string', default: '100' },
      runs: { type: 'string', default: '5' },
      load: { type: 'string', default: '0' },
      pool: { type: 'string', default: String(DEFAULT_CONCURRENCY) },
    },
  });
  const int = (name: string, text: string, min: number, max = Number.MAX_SAFE_INTEGER): number => {
    if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > max) {
      const range = max === Number.MAX_SAFE_INTEGER ? `of at least ${min}` : `from ${min} to ${max}`;
      throw new Error(`--${name} must be a whole number ${range}, got ${JSON.stringify(text)}`);
    }
    return Number(text);
  };
  return {
    count: int('count', values.count, 1),
    runs: int('runs', values.runs, 1),
    load: int('load', values.load, 0),
    pool: int('pool', values.pool, MIN_POOL, MAX_POOL),
  };
}
