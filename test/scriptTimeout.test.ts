import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

const root = path.resolve(__dirname, '..');
const STARTS_SCRIPT = /'--import',\s*'tsx'/;
const SETS_TIMEOUT = 'vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });';

const testFiles = ['src', 'test'].flatMap((dir) =>
  readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.test\.tsx?$/.test(file))
    .map((file) => path.join(dir, file)),
);
const startsScript = (file: string): boolean => STARTS_SCRIPT.test(readFileSync(path.join(root, file), 'utf8'));

describe('test files that start a check script under tsx', () => {
  it('include every boundary check, and no file that only runs git', () => {
    const found = testFiles.filter(startsScript).map((file) => file.split(path.sep).join('/'));
    expect(found).toEqual(
      expect.arrayContaining([
        'test/css-vars.test.ts',
        'test/git-boundaries.test.ts',
        'test/network-boundaries.test.ts',
        'test/renderer-boundaries.test.ts',
      ]),
    );
    expect(found).not.toContain('test/run-git.test.ts');
  });

  it.each(testFiles.filter(startsScript))('%s raises the test timeout', (file) => {
    expect(readFileSync(path.join(root, file), 'utf8')).toContain(SETS_TIMEOUT);
  });

  it('applies the raised timeout to tests collected after the call', ({ task }) => {
    expect(task.timeout).toBe(SCRIPT_TEST_TIMEOUT_MS);
  });
});
