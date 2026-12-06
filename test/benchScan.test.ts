// The scan benchmark is slow and machine-dependent, so neither test script
// may run it (ADR-0051 clause 2). This file reads package.json and the
// benchmark's source as text, and never imports the benchmark.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { MAX_POOL, MIN_POOL, parseBenchOptions } from '../scripts/benchScanOptions.mts';
import { DEFAULT_CONCURRENCY } from '../src/main/scan/pool';

const packageJson = JSON.parse(readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};

describe('the scan benchmark stays out of the test scripts', () => {
  it('is a package script of its own', () => {
    expect(packageJson.scripts['bench:scan']).toBe('tsx scripts/bench-scan.mts');
  });

  it.each(['test', 'test:e2e'])('the %s script names neither bench:scan nor bench-scan', (name) => {
    const script = packageJson.scripts[name];
    expect(script).toBeDefined();
    expect(script).not.toContain('bench:scan');
    expect(script).not.toContain('bench-scan');
  });
});

describe('the scan benchmark runs with default settings (ADR-0052 clause 3)', () => {
  it('imports src/main/persistence/defaultSettings.ts', () => {
    const scriptPath = path.resolve(__dirname, '../scripts/bench-scan.mts');
    const source = ts.createSourceFile(scriptPath, readFileSync(scriptPath, 'utf8'), ts.ScriptTarget.Latest);
    const resolved = source.statements
      .filter(ts.isImportDeclaration)
      .map((decl) => (decl.moduleSpecifier as ts.StringLiteral).text)
      .filter((specifier) => specifier.startsWith('.'))
      .map((specifier) => path.resolve(path.dirname(scriptPath), specifier));
    expect(resolved).toContain(path.resolve(__dirname, '../src/main/persistence/defaultSettings.ts'));
  });
});

describe('parseBenchOptions', () => {
  it('defaults the pool to DEFAULT_CONCURRENCY and drops the -- that pnpm passes on', () => {
    expect(parseBenchOptions(['--', '--load', '4'])).toEqual({ count: 100, runs: 5, load: 4, pool: DEFAULT_CONCURRENCY });
  });

  it.each([MIN_POOL, 6, MAX_POOL])('accepts --pool %i', (pool) => {
    expect(parseBenchOptions(['--pool', String(pool)]).pool).toBe(pool);
  });

  it.each(['3', '9', '0', '5.5', 'x', ''])('rejects --pool %j', (pool) => {
    expect(() => parseBenchOptions(['--pool', pool])).toThrow(/--pool must be a whole number from 4 to 8/);
  });

  it('still rejects a --count below 1', () => {
    expect(() => parseBenchOptions(['--count', '0'])).toThrow(/--count must be a whole number of at least 1/);
  });
});
