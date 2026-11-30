// The renderer scans every other test uses must not enter the folder that
// lintStyles.gate.test.ts creates and deletes while they run.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LINT_FIXTURE_NAME, rendererFiles } from './helpers/rendererFiles';

describe('rendererFiles', () => {
  let root = '';
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const write = (relative: string) => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '');
  };
  const repoPath = (relative: string) => path.relative(process.cwd(), path.join(root, relative)).split(path.sep).join('/');

  it('lists matching files and skips the gate fixture folder under the root', () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'renderer-files-'));
    write('a.css');
    write('nested/b.tsx');
    write('nested/c.ts');
    write(`${LINT_FIXTURE_NAME}/bad.css`);
    write(`${LINT_FIXTURE_NAME}/deeper/bad.tsx`);
    write(`nested/${LINT_FIXTURE_NAME}/kept.css`);

    expect(rendererFiles(['.css', '.tsx'], root)).toEqual(
      [repoPath('a.css'), repoPath('nested/b.tsx'), repoPath(`nested/${LINT_FIXTURE_NAME}/kept.css`)].sort(),
    );
  });
});
