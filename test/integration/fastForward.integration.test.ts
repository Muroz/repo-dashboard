// The Update path end to end: the `repo:fastForward` handler with the real
// runGit and real git, on temp repos that sit behind a local upstream
// (ADR-0009, ADR-0015). Rows that plant a program first run plain git on a
// twin clone, to prove the program really runs without the app's options.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FAST_FORWARD_ARGS } from '../../src/main/git/allowlist';
import { gitEnv, runGit } from '../../src/main/git/runGit';
import { FAST_FORWARD_MESSAGES, handleFastForward } from '../../src/main/ipc/fastForward';
import type { ScannedRepos } from '../../src/main/scannedRepos';

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const MISSING = [
  ...(process.platform === 'win32' ? ['a POSIX shell (this is Windows)'] : []),
  ...(hasGit() ? [] : ['git']),
];

// A skipped suite would pass CI without checking anything, so CI fails here.
it.runIf(Boolean(process.env.CI))('finds every tool the fast-forward integration tests need', () => {
  expect(MISSING, `missing: ${MISSING.join(', ')}`).toEqual([]);
});

// Each row builds its repos inside the test body with about 15 to 40 git processes.
// Under the full suite's load that takes past Vitest's 5-second default.
const ROW_TIMEOUT_MS = 30_000;

describe.skipIf(MISSING.length > 0)('the fast-forward on real repos', { timeout: ROW_TIMEOUT_MS }, () => {
  it('gives every row the raised timeout', ({ task }) => {
    expect(task.timeout).toBe(ROW_TIMEOUT_MS);
  });

  let root = '';
  let home = '';
  let markers = '';
  const savedEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };

  // An empty HOME, so the user's own git config can't change the result.
  // runGit builds its environment from process.env on each call.
  const hermetic = (): NodeJS.ProcessEnv => ({ ...gitEnv(), HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') });

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env: hermetic(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (cwd: string, message: string) =>
    git(cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', message);
  const head = (repo: string) => git(repo, 'rev-parse', 'HEAD').trim();
  const upstreamHead = (repo: string) => git(repo, 'rev-parse', '@{upstream}').trim();
  const status = (repo: string) => git(repo, 'status', '--porcelain');

  /** Plain git, as the user would run it. It may fail, as with the gpg row; the marker or HEAD is what counts. */
  const plainMerge = (repo: string) => {
    try {
      git(repo, ...FAST_FORWARD_ARGS);
    } catch {
      // The marker or HEAD shows what happened.
    }
  };

  /** A script that records that it ran under `name`, then fails. */
  const plant = (name: string): string => {
    const script = path.join(root, 'scripts', name);
    writeFileSync(script, `#!/bin/sh\ntouch '${path.join(markers, name)}'\ncat >/dev/null\nexit 1\n`, { mode: 0o755 });
    return script;
  };
  const ran = (name: string) => existsSync(path.join(markers, name));

  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-ff-')));
    home = path.join(root, 'home');
    markers = path.join(root, 'markers');
    for (const dir of [home, markers, path.join(root, 'scripts')]) mkdirSync(dir);
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (root) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Builds an upstream repo with one commit and two clones of it, `clone`
   * and `twin`. Then `advance` adds commits upstream, and both clones fetch
   * them, so each is behind its local upstream by what `advance` added.
   */
  function behindUpstream(name: string, advance: (origin: string) => void) {
    const dir = path.join(root, name);
    const origin = path.join(dir, 'origin');
    mkdirSync(origin, { recursive: true });
    git(origin, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(origin, 'a.txt'), 'one\n');
    git(origin, 'add', '.');
    commit(origin, 'first');
    const [clone, twin] = ['clone', 'twin'].map((c) => {
      git(dir, 'clone', '-q', origin, c);
      return path.join(dir, c);
    }) as [string, string];
    advance(origin);
    for (const repo of [clone, twin]) git(repo, 'fetch', '-q', 'origin');
    return { origin, clone, twin };
  }

  const twoCommits = (origin: string) => {
    writeFileSync(path.join(origin, 'a.txt'), 'two\n');
    git(origin, 'add', '.');
    commit(origin, 'second');
    writeFileSync(path.join(origin, 'b.txt'), 'three\n');
    git(origin, 'add', '.');
    commit(origin, 'third');
  };

  const deps = (repo: string) => ({
    scannedRepos: {
      get: (p: unknown) => (p === repo ? { path: repo, remoteUrl: null } : undefined),
      isListedWorktree: () => false,
    } satisfies Pick<ScannedRepos, 'get' | 'isListedWorktree'>,
    getSettings: () => ({ allowFastForward: true }),
  });

  it('moves a branch 2 behind to its upstream without running its post-merge hook', async () => {
    const { clone, twin } = behindUpstream('hook', twoCommits);
    for (const repo of [clone, twin]) {
      writeFileSync(path.join(repo, '.git', 'hooks', 'post-merge'), `#!/bin/sh\ntouch '${path.join(markers, 'post-merge')}'\n`, {
        mode: 0o755,
      });
    }
    expect(git(clone, 'rev-list', '--count', 'HEAD..@{upstream}').trim()).toBe('2');
    plainMerge(twin);
    expect(ran('post-merge'), 'plain git runs the hook').toBe(true);
    rmSync(path.join(markers, 'post-merge'));

    const result = await handleFastForward(deps(clone), { realpath: clone });

    expect(result.ok).toBe(true);
    expect(head(clone)).toBe(upstreamHead(clone));
    expect(status(clone)).toBe('');
    expect(ran('post-merge')).toBe(false);
    expect(readFileSync(path.join(clone, 'b.txt'), 'utf8')).toBe('three\n');
    // The reloaded details are what the card shows: Up to date.
    expect(result.ok && result.details.upstream).toEqual({ name: 'origin/main', ahead: 0, behind: 0 });
    expect(result.ok && result.details.changes).toEqual({ staged: 0, modified: 0, untracked: 0 });
  });

  it("refuses when an untracked file would be overwritten, with git's message, and leaves the repo alone", async () => {
    const { clone } = behindUpstream('untracked', (origin) => {
      writeFileSync(path.join(origin, 'new.txt'), 'upstream\n');
      git(origin, 'add', '.');
      commit(origin, 'add new.txt');
    });
    writeFileSync(path.join(clone, 'new.txt'), 'mine\n');
    const before = head(clone);

    const result = await handleFastForward(deps(clone), { realpath: clone });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.code).toBe('FAILED');
    expect(!result.ok && result.message).toMatch(/untracked working tree files would be overwritten by merge/);
    expect(!result.ok && result.message).toMatch(/new\.txt/);
    expect(head(clone)).toBe(before);
    expect(readFileSync(path.join(clone, 'new.txt'), 'utf8')).toBe('mine\n');
    expect(status(clone)).toBe('?? new.txt\n');
  });

  it('refuses a repo that defines its own filter driver and changes nothing', async () => {
    const { clone } = behindUpstream('filter', twoCommits);
    git(clone, 'config', 'filter.mine.smudge', plant('smudge'));
    const before = head(clone);

    const result = await handleFastForward(deps(clone), { realpath: clone });

    expect(result).toEqual({ ok: false, code: 'FILTERS', message: FAST_FORWARD_MESSAGES.FILTERS });
    expect(head(clone)).toBe(before);
    expect(ran('smudge')).toBe(false);
  });

  it('does not run a hook from the core.hooksPath the repo names', async () => {
    const { clone, twin } = behindUpstream('hooks-path', twoCommits);
    const hooks = path.join(root, 'hooks-path', 'hooks');
    mkdirSync(hooks);
    for (const hook of ['post-merge', 'post-checkout', 'reference-transaction']) {
      writeFileSync(path.join(hooks, hook), `#!/bin/sh\ntouch '${path.join(markers, 'hooks-path')}'\n`, { mode: 0o755 });
    }
    for (const repo of [clone, twin]) git(repo, 'config', 'core.hooksPath', hooks);
    plainMerge(twin);
    expect(ran('hooks-path'), 'plain git runs the hook').toBe(true);
    rmSync(path.join(markers, 'hooks-path'));

    const result = await handleFastForward(deps(clone), { realpath: clone });

    expect(result.ok).toBe(true);
    expect(ran('hooks-path')).toBe(false);
  });

  it('does not run the gpg.program the repo names through merge.verifySignatures (ADR-0015)', async () => {
    const { clone, twin } = behindUpstream('verify-signatures', (origin) => {
      // A commit with a signature header, so git has something to verify.
      const parent = head(origin);
      const tree = git(origin, 'rev-parse', 'HEAD^{tree}').trim();
      const body = [
        `tree ${tree}`,
        `parent ${parent}`,
        'author T <t@example.com> 0 +0000',
        'committer T <t@example.com> 0 +0000',
        'gpgsig -----BEGIN PGP SIGNATURE-----',
        ' ',
        ' AAAA',
        ' -----END PGP SIGNATURE-----',
        '',
        'signed',
        '',
      ].join('\n');
      const signed = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
        cwd: origin,
        env: hermetic(),
        input: body,
        encoding: 'utf8',
      }).trim();
      git(origin, 'update-ref', 'refs/heads/main', signed);
    });
    const gpg = plant('gpg');
    for (const repo of [clone, twin]) {
      git(repo, 'config', 'merge.verifySignatures', 'true');
      git(repo, 'config', 'gpg.program', gpg);
    }
    plainMerge(twin);
    expect(ran('gpg'), 'plain git runs gpg.program').toBe(true);
    rmSync(path.join(markers, 'gpg'));

    const result = await handleFastForward(deps(clone), { realpath: clone });

    expect(result.ok).toBe(true);
    expect(ran('gpg')).toBe(false);
    expect(head(clone)).toBe(upstreamHead(clone));
  });

  it("leaves a submodule's work tree alone, even with submodule.recurse on (ADR-0015)", async () => {
    const sub = path.join(root, 'submodule', 'sub');
    mkdirSync(sub, { recursive: true });
    git(sub, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(sub, 's.txt'), 'one\n');
    git(sub, 'add', '.');
    commit(sub, 's1');
    const s1 = head(sub);
    const withFile = (repo: string, ...args: string[]) => git(repo, '-c', 'protocol.file.allow=always', ...args);
    const { origin, clone, twin } = behindUpstream('submodule', (upstream) => {
      withFile(upstream, 'submodule', 'add', '-q', sub, 'sub');
      commit(upstream, 'add sub');
    });
    for (const repo of [clone, twin]) {
      git(repo, 'merge', '-q', '--ff-only', '@{upstream}');
      withFile(repo, 'submodule', 'update', '-q', '--init');
    }
    // Upstream now records a newer submodule commit, which each clone's
    // submodule already has, so checking it out needs no fetch.
    writeFileSync(path.join(sub, 's.txt'), 'two\n');
    git(sub, 'add', '.');
    commit(sub, 's2');
    git(path.join(origin, 'sub'), 'fetch', '-q', 'origin');
    git(path.join(origin, 'sub'), 'checkout', '-q', 'origin/main');
    git(origin, 'add', 'sub');
    commit(origin, 'bump sub');
    const s2 = head(path.join(origin, 'sub'));
    for (const repo of [clone, twin]) {
      git(repo, 'fetch', '-q', 'origin');
      git(path.join(repo, 'sub'), 'fetch', '-q', 'origin');
      git(repo, 'config', 'submodule.recurse', 'true');
    }
    expect(s2).not.toBe(s1);
    // git 2.39's merge leaves submodules alone too. The app's
    // `submodule.recurse=false` keeps it so if a later git honours the key.
    plainMerge(twin);
    expect(head(twin)).toBe(upstreamHead(twin));

    const result = await handleFastForward(deps(clone), { realpath: clone });

    expect(result.ok).toBe(true);
    expect(head(clone)).toBe(upstreamHead(clone));
    expect(head(path.join(clone, 'sub'))).toBe(s1);
  });

  it("refuses a repo whose config names a git-lfs transfer agent, which a filter from the user's own config would run (ADR-0016)", async () => {
    // git-lfs isn't installed here, so a stand-in plays its smudge filter: it
    // reads the two keys from the repo's config and runs the agent, as git-lfs
    // does for a file it has to download.
    const standIn = path.join(root, 'scripts', 'lfs-stand-in');
    writeFileSync(
      standIn,
      '#!/bin/sh\nagent=$(git config lfs.standalonetransferagent)\n' +
        'if [ -n "$agent" ]; then "$(git config "lfs.customtransfer.$agent.path")" </dev/null; fi\ncat\n',
      { mode: 0o755 },
    );
    const { clone, twin } = behindUpstream('lfs', (origin) => {
      writeFileSync(path.join(origin, '.gitattributes'), '*.bin filter=lfs\n');
      writeFileSync(path.join(origin, 'big.bin'), 'pointer\n');
      git(origin, 'add', '.');
      commit(origin, 'add big.bin');
    });
    const agent = plant('lfs-agent');
    for (const repo of [clone, twin]) {
      git(repo, 'config', 'lfs.standalonetransferagent', 'x');
      git(repo, 'config', 'lfs.customtransfer.x.path', agent);
    }
    const globalConfig = path.join(home, '.gitconfig');
    writeFileSync(globalConfig, `[filter "lfs"]\n\tsmudge = '${standIn}'\n`);
    try {
      plainMerge(twin);
      expect(ran('lfs-agent'), 'plain git runs the agent through the global filter').toBe(true);
      rmSync(path.join(markers, 'lfs-agent'));
      const before = head(clone);

      const result = await handleFastForward(deps(clone), { realpath: clone });

      expect(result).toEqual({
        ok: false,
        code: 'CONFIG_KEY',
        message: `${FAST_FORWARD_MESSAGES.CONFIG_KEY} lfs.standalonetransferagent`,
      });
      expect(ran('lfs-agent')).toBe(false);
      expect(head(clone)).toBe(before);
      expect(existsSync(path.join(clone, 'big.bin'))).toBe(false);
    } finally {
      rmSync(globalConfig);
    }
  });

  it.each([
    { name: 'a subfolder of the scanned folder', tree: (repo: string) => path.join(repo, 'sub') },
    { name: 'the parent folder', tree: (repo: string) => path.dirname(repo) },
    { name: 'an unrelated folder', tree: (repo: string) => path.join(path.dirname(repo), 'elsewhere') },
  ])('refuses a repo whose core.worktree names $name, and writes nothing there (ADR-0032)', async ({ name, tree }) => {
    // The clone and its twin each get their own layout, so no folder the
    // twin's plain merge writes into is one the clone's row checks.
    const slug = name.replaceAll(' ', '-');
    const { clone } = behindUpstream(`worktree-${slug}`, twoCommits);
    const { clone: twin } = behindUpstream(`worktree-${slug}-twin`, twoCommits);
    const [cloneTree, twinTree] = [clone, twin].map((repo) => {
      // A copy of the checked-out file, so plain git reads the repo as clean.
      const dir = tree(repo);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'a.txt'), 'one\n');
      git(repo, 'config', 'core.worktree', dir);
      return dir;
    }) as [string, string];
    plainMerge(twin);
    expect(readFileSync(path.join(twinTree, 'b.txt'), 'utf8'), 'plain git writes into the named folder').toBe('three\n');
    const before = git(clone, 'rev-parse', 'refs/heads/main').trim();

    const result = await handleFastForward(deps(clone), { realpath: clone });

    const folder = realpathSync(cloneTree);
    expect(result).toEqual({
      ok: false,
      code: 'WORK_TREE',
      message: `${FAST_FORWARD_MESSAGES.WORK_TREE} ${folder}`,
      folder,
    });
    expect(git(clone, 'rev-parse', 'refs/heads/main').trim()).toBe(before);
    expect(existsSync(path.join(cloneTree, 'b.txt'))).toBe(false);
    expect(readFileSync(path.join(cloneTree, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('never stashes the work tree, even with merge.autoStash on (ADR-0015)', async () => {
    const { clone, twin } = behindUpstream('autostash', twoCommits);
    for (const repo of [clone, twin]) {
      git(repo, 'config', 'merge.autoStash', 'true');
      writeFileSync(path.join(repo, 'a.txt'), 'mine\n');
    }
    const before = head(clone);
    plainMerge(twin);
    expect(head(twin), 'plain git stashes and moves the branch').toBe(upstreamHead(twin));

    // Straight through runGit: the handler would refuse this modified repo
    // before it got this far.
    const result = await runGit(clone, FAST_FORWARD_ARGS);

    expect(result.ok).toBe(false);
    expect(head(clone)).toBe(before);
    expect(readFileSync(path.join(clone, 'a.txt'), 'utf8')).toBe('mine\n');
    expect(() => git(clone, 'rev-parse', '-q', '--verify', 'refs/stash')).toThrow();
  });
});
