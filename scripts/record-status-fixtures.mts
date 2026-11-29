// Records the parser fixtures in src/main/git/__fixtures__/status from real
// git output. For each scenario it builds a temp repo, runs
// `git status --porcelain=v2 --branch` in it and writes the output to
// `<name>.txt`. Run it again with `pnpm exec tsx scripts/record-status-fixtures.mts`.
//
// The output is the same on every machine: commit dates and identities are
// fixed, and git ignores the user's global and system config, so commit ids
// don't change. test/record-status-fixtures.test.ts relies on this to check
// that the committed fixtures match a fresh recording.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitEnv } from '../src/main/git/runGit.ts';

const FIXED_DATE = '2026-01-01T00:00:00Z';

const ENV: NodeJS.ProcessEnv = {
  ...gitEnv(),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_AUTHOR_DATE: FIXED_DATE,
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_DATE: FIXED_DATE,
};

interface Repo {
  git(...args: string[]): string;
  write(file: string, text: string): void;
}

function makeRepo(dir: string): Repo {
  const repo: Repo = {
    git(...args) {
      const result = spawnSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8' });
      // A merge that stops on a conflict exits with 1; the unmerged scenario
      // wants exactly that.
      const conflict = args[0] === 'merge' && result.status === 1;
      if (result.status !== 0 && !conflict) {
        throw new Error(`git ${args.join(' ')} failed in ${dir}:\n${result.stderr}`);
      }
      return result.stdout;
    },
    write(file, text) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    },
  };
  repo.git('init', '-q', '-b', 'main', '--object-format=sha1');
  return repo;
}

function commit(repo: Repo, message: string): void {
  repo.git('add', '-A');
  repo.git('commit', '-q', '-m', message);
}

// Points `branch` at `origin/<remoteBranch>` without a fetch, because the
// remote URL never resolves. With `oid`, this writes the tracking ref by hand.
// Without it, the ref is missing, so git reports the upstream as gone.
function trackOrigin(repo: Repo, branch: string, remoteBranch: string, oid?: string): void {
  repo.git('remote', 'add', 'origin', 'https://example.invalid/repo.git');
  repo.git('config', `branch.${branch}.remote`, 'origin');
  repo.git('config', `branch.${branch}.merge`, `refs/heads/${remoteBranch}`);
  if (oid) repo.git('update-ref', `refs/remotes/origin/${remoteBranch}`, oid);
}

const head = (repo: Repo): string => repo.git('rev-parse', 'HEAD').trim();

export const SCENARIOS: Record<string, (repo: Repo) => void> = {
  'ahead-behind'(repo) {
    repo.write('a.txt', 'base\n');
    commit(repo, 'base');
    const base = head(repo);
    repo.write('a.txt', 'remote\n');
    commit(repo, 'remote only');
    const remote = head(repo);
    repo.git('reset', '-q', '--hard', base);
    repo.write('b.txt', 'one\n');
    commit(repo, 'local one');
    repo.write('b.txt', 'two\n');
    commit(repo, 'local two');
    trackOrigin(repo, 'main', 'main', remote);
  },
  clean(repo) {
    repo.write('a.txt', 'base\n');
    commit(repo, 'base');
    trackOrigin(repo, 'main', 'main', head(repo));
  },
  detached(repo) {
    repo.write('a.txt', 'base\n');
    commit(repo, 'base');
    repo.git('checkout', '-q', '--detach');
  },
  initial() {},
  'no-upstream'(repo) {
    repo.write('a.txt', 'base\n');
    commit(repo, 'base');
    repo.git('checkout', '-q', '-b', 'feature/login');
  },
  renamed(repo) {
    repo.write('docs/old name.md', 'rename me\n');
    commit(repo, 'base');
    repo.git('mv', 'docs/old name.md', 'docs/new name.md');
  },
  'staged-and-modified'(repo) {
    repo.write('a.txt', 'one\n');
    commit(repo, 'base');
    repo.write('a.txt', 'two\n');
    repo.git('add', 'a.txt');
    repo.write('a.txt', 'three\n');
  },
  unmerged(repo) {
    repo.write('a.txt', 'base\n');
    commit(repo, 'base');
    repo.git('checkout', '-q', '-b', 'side');
    repo.write('a.txt', 'side\n');
    commit(repo, 'side');
    repo.git('checkout', '-q', 'main');
    repo.write('a.txt', 'main\n');
    commit(repo, 'main');
    repo.git('merge', '-q', 'side');
  },
  untracked(repo) {
    repo.write('a.txt', 'base\n');
    commit(repo, 'base');
    repo.write('notes.txt', 'note\n');
    repo.write('scratch/draft.txt', 'draft\n');
  },
  'upstream-gone'(repo) {
    repo.write('a.txt', 'base\n');
    commit(repo, 'base');
    trackOrigin(repo, 'main', 'gone');
  },
};

/** Writes one `<name>.txt` per scenario into `outDir`. */
export function recordStatusFixtures(outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  for (const [name, build] of Object.entries(SCENARIOS)) {
    const dir = mkdtempSync(path.join(os.tmpdir(), `status-fixture-${name}-`));
    try {
      const repo = makeRepo(dir);
      build(repo);
      writeFileSync(path.join(outDir, `${name}.txt`), repo.git('status', '--porcelain=v2', '--branch'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

export const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/main/git/__fixtures__/status',
);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  recordStatusFixtures(FIXTURE_DIR);
  console.log(`Recorded ${Object.keys(SCENARIOS).length} fixtures in ${FIXTURE_DIR}`);
}
