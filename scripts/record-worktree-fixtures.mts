// Records the worktree fixtures in src/main/git/__fixtures__/worktree from
// real git output. For each scenario it builds repos in a temp folder, runs
// `git worktree list --porcelain` in the main repo and writes the output to
// `<name>.txt`, with the temp folder replaced by `@ROOT@`. Run it again with
// `pnpm exec tsx scripts/record-worktree-fixtures.mts`.
//
// Commit dates, identities and the locale are fixed, and git ignores the
// user's global and system config, so a recording is the same on every
// machine with the same git version.
// test/record-worktree-fixtures.test.ts checks that the committed fixtures
// parse the same as a fresh recording, so other git versions pass too.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitEnv } from '../src/main/git/runGit.ts';

export const ROOT = '@ROOT@';
const FIXED_DATE = '2026-01-01T00:00:00Z';

const ENV: NodeJS.ProcessEnv = {
  ...gitEnv(),
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_AUTHOR_DATE: FIXED_DATE,
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_DATE: FIXED_DATE,
};

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}:\n${result.stderr}`);
  }
  return result.stdout;
}

/** Builds a repo with one commit at `<root>/main` and returns its path. */
function mainRepo(root: string): string {
  const dir = path.join(root, 'main');
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main', '--object-format=sha1');
  writeFileSync(path.join(dir, 'a.txt'), 'base\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
}

/** Each scenario builds its repos under `root` and returns the main repo. */
export const SCENARIOS: Record<string, (root: string) => string> = {
  'main-only'(root) {
    return mainRepo(root);
  },
  branch(root) {
    const main = mainRepo(root);
    git(main, 'worktree', 'add', '-q', '-b', 'feature/login', path.join(root, 'login'));
    return main;
  },
  detached(root) {
    const main = mainRepo(root);
    git(main, 'worktree', 'add', '-q', '--detach', path.join(root, 'detached'));
    return main;
  },
  // git marks a worktree prunable once its folder is gone and it is not locked.
  prunable(root) {
    const main = mainRepo(root);
    git(main, 'worktree', 'add', '-q', '-b', 'old', path.join(root, 'old'));
    rmSync(path.join(root, 'old'), { recursive: true, force: true });
    return main;
  },
  // A lock keeps git from calling the worktree prunable, so only the missing
  // folder shows it is gone.
  missing(root) {
    const main = mainRepo(root);
    const worktree = path.join(root, 'usb');
    git(main, 'worktree', 'add', '-q', '-b', 'usb', worktree);
    git(main, 'worktree', 'lock', '--reason', 'on a USB drive', worktree);
    rmSync(worktree, { recursive: true, force: true });
    return main;
  },
  bare(root) {
    const source = mainRepo(root);
    const bare = path.join(root, 'bare.git');
    git(root, 'clone', '-q', '--bare', source, bare);
    rmSync(source, { recursive: true, force: true });
    git(bare, 'worktree', 'add', '-q', path.join(root, 'checkout'), 'main');
    return bare;
  },
};

/** Writes one `<name>.txt` per scenario into `outDir`. */
export function recordWorktreeFixtures(outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  for (const [name, build] of Object.entries(SCENARIOS)) {
    // git prints real paths, and the temp folder can sit behind a symlink.
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), `worktree-fixture-${name}-`)));
    try {
      const repo = build(root);
      const stdout = git(repo, 'worktree', 'list', '--porcelain');
      writeFileSync(path.join(outDir, `${name}.txt`), stdout.split(root).join(ROOT));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

export const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/main/git/__fixtures__/worktree',
);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  recordWorktreeFixtures(FIXTURE_DIR);
  console.log(`Recorded ${Object.keys(SCENARIOS).length} fixtures in ${FIXTURE_DIR}`);
}
