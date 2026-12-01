// `pnpm run lint:styles` checks every renderer stylesheet. Only the literal
// value rule skips tokens.css; the focus ring rule (ADR-0027 clause 1) runs on
// every file.

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import config from '../../stylelint.config.mjs';
import { ruleName as focusRuleName } from '../../tools/stylelint/focus-visible-ring.mjs';
import { ruleName } from '../../tools/stylelint/no-literal-style-values.mjs';
import { LINT_FIXTURE_DIR, TOKENS_FILE, rendererFiles } from './helpers/rendererFiles';

const warningsIn = async (file: string, code?: string): Promise<string[]> => {
  const { results } = await stylelint.lint({
    configFile: 'stylelint.config.mjs',
    ...(code === undefined ? { files: [file] } : { code, codeFilename: file }),
  });
  return results.flatMap(({ warnings }) => warnings.map(({ line, text }) => `${line}: ${text}`));
};

describe('stylelint config', () => {
  it('ignores no file', () => {
    expect(config).not.toHaveProperty('ignoreFiles');
  });

  it('turns off only the literal value rule, and only for tokens.css', () => {
    expect(config.rules).toEqual({ [ruleName]: true, [focusRuleName]: true });
    expect(config.overrides).toEqual([{ files: [TOKENS_FILE], rules: { [ruleName]: null } }]);
  });
});

describe('renderer stylesheets', () => {
  const files = rendererFiles(['.css']);

  it('includes tokens.css', () => {
    expect(files).toContain(TOKENS_FILE);
  });

  it('scans the renderer stylesheets', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s passes the repo stylelint config', async (file) => {
    expect(await warningsIn(file)).toEqual([]);
  });

  it('reports a literal value in a renderer stylesheet', async () => {
    const warnings = await warningsIn('src/renderer/example.css', '.a {\n  color: #fff;\n}\n');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(ruleName);
  });

  it('reports an outline removal in tokens.css but not its literal values', async () => {
    const warnings = await warningsIn(TOKENS_FILE, ':root {\n  --x: 4px;\n}\n.a {\n  outline: none;\n}\n');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(focusRuleName);
  });
});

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
