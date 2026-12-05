// The scan benchmark is slow and machine-dependent, so neither test script
// may run it (ADR-0051 clause 2). This file reads package.json only and never
// imports the benchmark.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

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
