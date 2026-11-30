// `npm run lint:styles` fails on a renderer stylesheet outside the pending list.

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ruleName } from '../../tools/stylelint/no-literal-style-values.mjs';
import { LINT_FIXTURE_DIR } from './helpers/rendererFiles';

describe('npm run lint:styles', () => {
  it('exits non-zero on a literal colour in a new renderer stylesheet', () => {
    const dir = path.resolve(LINT_FIXTURE_DIR);
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(path.join(dir, 'bad.css'), '.bad {\n  color: #fff;\n}\n');
      const run = spawnSync('npm', ['run', 'lint:styles'], { encoding: 'utf8' });
      const output = `${run.stdout}${run.stderr}`;
      expect(run.error).toBeUndefined();
      expect(run.status).not.toBe(0);
      expect(output).toContain('__lint_fixture__/bad.css');
      expect(output).toContain(ruleName);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
