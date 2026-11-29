import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIXTURE_DIR,
  SCENARIOS,
  recordStatusFixtures,
} from '../scripts/record-status-fixtures.mts';

// The parser tests trust the fixtures to be real git output. Recording them
// again must give the same bytes, so an edited or hand-written fixture fails.
describe('status fixtures', () => {
  let outDir: string;

  beforeAll(() => {
    outDir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-fixtures-'));
    recordStatusFixtures(outDir);
  });

  afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
  });

  it('has one recorded scenario per committed fixture', () => {
    expect(readdirSync(FIXTURE_DIR).sort()).toEqual(
      Object.keys(SCENARIOS).map((name) => `${name}.txt`).sort(),
    );
  });

  it.each(Object.keys(SCENARIOS))('%s.txt matches a fresh recording', (name) => {
    const read = (dir: string) => readFileSync(path.join(dir, `${name}.txt`), 'utf8');
    expect(read(FIXTURE_DIR)).toBe(read(outDir));
  });
});
