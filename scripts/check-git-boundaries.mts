// Enforces ADR-0001: git runs only through src/main/git/runGit.ts.
// Fails when package.json lists a git library, or when any code file in the
// repo other than those in CHILD_PROCESS_ALLOWED imports child_process.

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// dugite ships its own git binary, so it also breaks "system git only".
const GIT_LIBRARY = /libgit2|nodegit|isomorphic-git|simple-git|dugite/i;

// Checking only for child_process calls that mention git would miss
// `execFile(binary, …)` with the name in a variable, so ban the import.
const CHILD_PROCESS_ALLOWED = new Set([
  'src/main/git/runGit.ts',
  // Starts VS Code and Terminal, never git. Its test asserts that.
  'src/main/openers.ts',
  'src/main/__tests__/openers.test.ts',
  // Builds a fixture repo with real git, which needs commands runGit refuses.
  'test/run-git.test.ts',
  'src/main/git/getStatus.integration.test.ts',
  'src/main/ipc/notesHandlers.integration.test.ts',
  'test/gitReaders.test.ts',
  // Builds hostile repos and serves them over git:// for the fetch tests.
  'test/integration/fetch.integration.test.ts',
  // Builds temp repos behind a local upstream for the fast-forward tests.
  'test/integration/fastForward.integration.test.ts',
  // Records the status parser fixtures from temp repos it builds.
  'scripts/record-status-fixtures.mts',
  // Records the worktree parser fixtures the same way.
  'scripts/record-worktree-fixtures.mts',
  // Builds the end-to-end test's scratch repos and reads their status.
  'e2e/fixtures/buildFixtures.ts',
  // Runs this script with node, not git.
  'test/git-boundaries.test.ts',
  // Runs `npm run lint:styles`, never git.
  'test/unit/lintStyles.gate.test.ts',
  // Runs scripts/check-css-vars.mts with node, never git.
  'test/css-vars.test.ts',
  // Runs scripts/check-renderer-boundaries.mts with node, never git.
  'test/renderer-boundaries.test.ts',
]);
const CHILD_PROCESS = /['"`](?:node:)?child_process['"`]/;

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'bundledDependencies',
];

const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// Code we don't write. Dependencies and git internals can sit at any depth,
// for example in a workspace package or a submodule. Build output is skipped
// only at the repo root, so a source folder such as `src/main/out` is still
// checked.
const SKIPPED_DIRS = new Set(['node_modules', '.git']);
const SKIPPED_ROOT_DIRS = new Set(['dist', 'out', 'coverage']);
const SELF = 'scripts/check-git-boundaries.mts';

export interface Source {
  /** Relative to the repo root, with `/` separators. */
  file: string;
  text: string;
}

/** Returns one message per violation. */
export function findGitBoundaryViolations(
  packageJson: Record<string, unknown>,
  sources: Source[],
): string[] {
  const problems: string[] = [];

  for (const field of DEPENDENCY_FIELDS) {
    const deps = packageJson[field];
    const names = Array.isArray(deps) ? deps : Object.keys(deps ?? {});
    for (const name of names) {
      if (GIT_LIBRARY.test(String(name))) problems.push(`package.json ${field}: ${name}`);
    }
  }

  for (const { file, text } of sources) {
    if (CHILD_PROCESS.test(text) && !CHILD_PROCESS_ALLOWED.has(file)) {
      problems.push(`${file}: imports child_process; run git through runGit instead`);
    }
  }

  return problems;
}

// Walks the tree by hand rather than with `readdir({ recursive: true })`: that
// would descend into node_modules, and its `Dirent.parentPath` needs Node
// 20.12 or later.
/** Reads every code file under `root`, with paths relative to it. */
export async function readSources(root: string): Promise<Source[]> {
  const sources: Source[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const file = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        const skipped =
          SKIPPED_DIRS.has(entry.name) || (dir === '' && SKIPPED_ROOT_DIRS.has(entry.name));
        if (!skipped) await walk(file);
      } else if (entry.isFile() && CODE_FILE.test(entry.name) && file !== SELF) {
        sources.push({ file, text: await readFile(path.join(root, file), 'utf8') });
      }
    }
  }
  await walk('');
  return sources;
}

async function main(): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packageJson = JSON.parse(
    await readFile(path.join(root, 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  const problems = findGitBoundaryViolations(packageJson, await readSources(root));
  if (problems.length > 0) {
    console.error('Git boundary violations found (see ADR-0001):');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log('lint:git: git runs only through src/main/git/runGit.ts.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
