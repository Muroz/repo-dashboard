import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

const root = path.resolve(__dirname, '..');
const STARTS_TSX = /['"]--import['"],\s*['"]tsx['"]/;
const RAISES_TIMEOUT = 'vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });';

function testFilesStartingTsx(): string[] {
  return ['src', 'test']
    .flatMap((dir) => readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' }).map((f) => path.join(dir, f)))
    .filter((file) => /\.test\.tsx?$/.test(file) && STARTS_TSX.test(readFileSync(path.join(root, file), 'utf8')))
    .map((file) => file.split(path.sep).join('/'))
    .sort();
}

describe('test files that start a check script through tsx', () => {
  it('finds the known ones and no file that only runs git, so the check below is not empty', () => {
    const found = testFilesStartingTsx();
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

  it.each(testFilesStartingTsx())('%s raises its test timeout', (file) => {
    expect(readFileSync(path.join(root, file), 'utf8').includes(RAISES_TIMEOUT)).toBe(true);
  });

  it('applies the raised timeout to tests collected after the call', ({ task }) => {
    expect(task.timeout).toBe(SCRIPT_TEST_TIMEOUT_MS);
  });
});
