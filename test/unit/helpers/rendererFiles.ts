import { readdirSync } from 'node:fs';
import path from 'node:path';

export const RENDERER_DIR = 'src/renderer';
export const TOKENS_FILE = 'src/renderer/styles/tokens.css';

/**
 * lintStyles.gate.test.ts writes a failing stylesheet in this folder, directly
 * under the scanned root, while it runs.
 */
export const LINT_FIXTURE_NAME = '__lint_fixture__';
export const LINT_FIXTURE_DIR = `${RENDERER_DIR}/${LINT_FIXTURE_NAME}`;

/**
 * Repo-relative, forward-slash paths of the files under `root` whose names end
 * in one of `extensions`, sorted. The walk never enters the gate test's fixture
 * folder: Vitest runs test files in parallel, so that folder can appear or
 * vanish mid-scan.
 */
export function rendererFiles(extensions: readonly string[], root = RENDERER_DIR): string[] {
  const fixtureDir = path.resolve(root, LINT_FIXTURE_NAME);
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (full !== fixtureDir) walk(full);
      } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
        found.push(path.relative(process.cwd(), full).split(path.sep).join('/'));
      }
    }
  };
  walk(path.resolve(root));
  return found.sort();
}
