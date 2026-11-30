// The renderer files that break ADR-0017 clause 3 today, ignoring the
// pending list. stylelint.pending.json must equal this list.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import stylelint from 'stylelint';
import { ruleName } from '../../../tools/stylelint/no-literal-style-values.mjs';
import { findStyleLiterals } from './inlineStyleLiterals';
import { TOKENS_FILE, rendererFiles } from './rendererFiles';

/** The rule alone, without the config's ignore list. */
export const RULE_ONLY_CONFIG = {
  plugins: [path.resolve('tools/stylelint/no-literal-style-values.mjs')],
  rules: { [ruleName]: true },
};

export async function cssOffenders(files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const { results } = await stylelint.lint({ files: [...files], config: RULE_ONLY_CONFIG });
  return results
    .filter((result) => result.warnings.length > 0)
    .map((result) => path.relative(process.cwd(), result.source ?? '').split(path.sep).join('/'));
}

export function tsxOffenders(files: readonly string[]): string[] {
  return files.filter((file) => findStyleLiterals(file, readFileSync(file, 'utf8')).length > 0);
}

/** Every renderer `.css` and `.tsx` file, other than tokens.css, that holds a literal. */
export async function currentOffenders(): Promise<string[]> {
  const css = rendererFiles(['.css']).filter((file) => file !== TOKENS_FILE);
  const tsx = rendererFiles(['.tsx']);
  return [...(await cssOffenders(css)), ...tsxOffenders(tsx)].sort();
}
