import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getHeadCommit } from '../src/main/git/commitInfo';
import { getRemote } from '../src/main/git/remote';
import { gitEnv } from '../src/main/git/runGit';
import { getWorktrees, isLinkedWorktree } from '../src/main/git/worktrees';

const TOKEN = 'ghp_SECRETtoken123';

let base: string;

// The test builds these repos itself, so it runs git directly; the code under
// test still goes through runGit.
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8' });
}

function scratchRepo(name: string, remotes: [string, string][] = [], commit = false): string {
  const dir = path.join(base, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [remote, url] of remotes) git(dir, 'remote', 'add', remote, url);
  if (commit) {
    writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    git(dir, 'add', '.');
    git(
      dir,
      '-c', 'user.name=Ada Lovelace',
      '-c', 'user.email=ada@example.com',
      '-c', 'commit.gpgsign=false',
      'commit', '-q', '-m', 'Add a.txt',
      '--date', '2026-11-25T09:00:00-03:00',
    );
  }
  return dir;
}

beforeAll(() => {
  // git prints real paths, and the temp folder can sit behind a symlink.
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-readers-')));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('getHeadCommit', () => {
  it('reads the subject, author and date of HEAD', async () => {
    const dir = scratchRepo('one-commit', [], true);
    expect(await getHeadCommit(dir)).toEqual({
      ok: true,
      commit: { subject: 'Add a.txt', authorName: 'Ada Lovelace', isoDate: '2026-11-25T09:00:00-03:00' },
    });
  });

  it('reports an empty repo as having no commits', async () => {
    const dir = scratchRepo('empty');
    expect(await getHeadCommit(dir)).toEqual({ ok: true, commit: { noCommits: true } });
  });

  it('returns an error outside a repo', async () => {
    const dir = path.join(base, 'not-a-repo');
    mkdirSync(dir);
    expect((await getHeadCommit(dir)).ok).toBe(false);
  });
});

describe('getRemote', () => {
  it('returns null when there are no remotes', async () => {
    expect(await getRemote(scratchRepo('no-remotes'))).toEqual({ ok: true, url: null });
  });

  it("prefers origin's fetch URL over other remotes", async () => {
    const dir = scratchRepo('with-origin', [
      ['alpha', 'https://example.com/alpha/x.git'],
      ['origin', `https://user:${TOKEN}@github.com/acme/x.git`],
      ['zeta', 'git@example.com:zeta/x.git'],
    ]);
    // A different push URL must not be picked.
    git(dir, 'remote', 'set-url', '--push', 'origin', 'https://push.example.com/acme/x.git');

    const result = await getRemote(dir);

    expect(result).toEqual({ ok: true, url: 'https://github.com/acme/x.git' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('falls back to the alphabetically first remote', async () => {
    const dir = scratchRepo('beta-alpha', [
      ['beta', 'https://example.com/beta/x.git'],
      ['alpha', `https://${TOKEN}@github.com/acme/alpha.git`],
    ]);

    const result = await getRemote(dir);

    expect(result).toEqual({ ok: true, url: 'https://github.com/acme/alpha.git' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('returns a null URL when the chosen URL cannot be parsed', async () => {
    const dir = scratchRepo('unparseable', [['origin', 'https://user:hunt/er2@github.com/acme/x']]);

    const result = await getRemote(dir);

    expect(result).toEqual({ ok: true, url: null });
    expect(JSON.stringify(result)).not.toContain('hunt');
  });

  it('keeps the URL out of an error', async () => {
    const dir = path.join(base, 'not-a-repo-remote');
    mkdirSync(dir);
    const result = await getRemote(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.stderr).toBe('');
  });
});

describe('worktrees on real repos', () => {
  let main: string;
  let linked: string;

  beforeAll(() => {
    main = scratchRepo('wt-main', [], true);
    linked = path.join(base, 'wt-linked');
    git(main, 'worktree', 'add', '-q', '-b', 'feature', linked);
  });

  it('lists the linked worktree without the main one', async () => {
    expect(await getWorktrees(main)).toEqual({
      ok: true,
      worktrees: [{ path: linked, branch: 'feature', detached: false, prunable: false, missing: false }],
    });
  });

  it('groups a linked worktree under its main repo', async () => {
    expect(await isLinkedWorktree(linked)).toEqual({ ok: true, linked: true, mainRepoPath: main });
    expect(await isLinkedWorktree(main)).toEqual({ ok: true, linked: false, mainRepoPath: null });
  });

  it('finds a bare main repo', async () => {
    const bare = path.join(base, 'wt-bare.git');
    git(base, 'clone', '-q', '--bare', main, bare);
    const checkout = path.join(base, 'wt-bare-checkout');
    git(bare, 'worktree', 'add', '-q', checkout, 'main');
    expect(await isLinkedWorktree(checkout)).toEqual({ ok: true, linked: true, mainRepoPath: bare });
  });
});
