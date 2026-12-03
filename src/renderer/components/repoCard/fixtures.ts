// RepoEntry fixtures for RepoCard tests, one per card state. Every repo path
// sits under `HOME` except `noTypes`. The `withWorktrees` fixture includes one
// worktree outside `HOME`.
import type { RepoDetails, RepoEntry } from '../../../shared/types';

export const HOME = '/Users/bob';
export const NOW = new Date('2026-11-29T12:00:00Z');

const baseDetails: RepoDetails = {
  head: { kind: 'branch', name: 'main' },
  changes: { staged: 0, modified: 0, untracked: 0 },
  upstream: { name: 'origin/main', ahead: 0, behind: 0 },
  lastCommit: { subject: 'Add the parser', author: 'Ada Lovelace', date: '2026-11-26T12:00:00Z' },
  remoteUrl: 'https://github.com/bob/app.git',
  webPageUrl: 'https://github.com/bob/app',
  normalizedRemoteUrl: 'github.com/bob/app',
  worktrees: [],
  projectTypes: ['node'],
};

function entry(name: string, details: Partial<RepoDetails>, path = `${HOME}/Coding/${name}`): RepoEntry {
  return {
    id: path,
    name,
    path,
    displayPath: path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path,
    status: 'loaded',
    details: { ...baseDetails, ...details },
  };
}

export const cleanWithUpstream = entry('clean', {
  upstream: { name: 'origin/main', ahead: 2, behind: 1 },
});

export const upToDate = entry('up-to-date', { upstream: { name: 'origin/main', ahead: 0, behind: 0 } });

export const aheadOnly = entry('ahead-only', { upstream: { name: 'origin/main', ahead: 2, behind: 0 } });

export const behindOnly = entry('behind-only', { upstream: { name: 'origin/main', ahead: 0, behind: 3 } });

export const diverged = entry('diverged', { upstream: { name: 'origin/main', ahead: 2, behind: 3 } });

export const fetchFailed = entry('fetch-failed', {
  upstream: { name: 'origin/main', ahead: 0, behind: 1 },
  fetchError: "git fetch failed: fatal: Authentication failed for 'https://github.com/bob/app.git/'",
});

export const fetchSshKey = entry('fetch-ssh-key', {
  remoteUrl: 'git@github.com:bob/app.git',
  webPageUrl: 'https://github.com/bob/app',
  fetchSshKeyFailure: {
    kind: 'SSH_KEY',
    stderrLines: ['git@github.com: Permission denied (publickey).', 'fatal: Could not read from remote repository.'],
  },
});

export const dirty =entry('dirty', { changes: { staged: 3, modified: 0, untracked: 5 } });

export const stagedOnly = entry('staged-only', { changes: { staged: 1, modified: 0, untracked: 0 } });

export const modifiedOnly = entry('modified-only', { changes: { staged: 0, modified: 2, untracked: 0 } });

export const untrackedOnly = entry('untracked-only', { changes: { staged: 0, modified: 0, untracked: 4 } });

export const detached = entry('detached', { head: { kind: 'detached', shortHash: 'abc1234' }, upstream: null });

export const noUpstream = entry('no-upstream', { upstream: null });

export const emptyRepo = entry('empty', { lastCommit: null, upstream: null });

export const noRemote = entry('no-remote', { remoteUrl: null, webPageUrl: null, normalizedRemoteUrl: null });

export const fileRemote = entry('file-remote', {
  remoteUrl: 'file:///srv/git/app.git',
  webPageUrl: null,
  normalizedRemoteUrl: 'file:///srv/git/app.git',
});

export const noTypes = entry('no-types', { projectTypes: [] }, '/srv/code/no-types');

export const severalTypes = entry('several-types', { projectTypes: ['node', 'rust', 'python', 'go'] });

export const dotnetAndKotlin = entry('dotnet-kotlin', { projectTypes: ['dotnet', 'kotlin'] });

/**
 * Two readable worktrees with their summaries from the scan, then a prunable
 * one that is also missing and a prunable one.
 */
export const withWorktrees: RepoEntry = {
  ...entry('with-worktrees', {
    worktrees: [
      { path: `${HOME}/Coding/with-worktrees-feature`, branch: 'feature', prunable: false, missing: false },
      { path: `${HOME}/Coding/with-worktrees-detached`, branch: null, prunable: false, missing: false },
      { path: `${HOME}/Coding/with-worktrees-gone`, branch: 'old', prunable: true, missing: true },
      { path: '/Volumes/ext/with-worktrees-ext', branch: 'ext', prunable: true, missing: false },
    ],
  }),
  worktreeSummaries: new Map([
    [
      `${HOME}/Coding/with-worktrees-feature`,
      {
        summary: {
          head: { kind: 'branch', name: 'feature' },
          changes: { staged: 1, modified: 2, untracked: 3 },
          upstream: { name: 'origin/feature', ahead: 0, behind: 3 },
        },
      },
    ],
    [
      `${HOME}/Coding/with-worktrees-detached`,
      {
        summary: {
          head: { kind: 'detached', shortHash: 'abc1234' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
        },
      },
    ],
  ]),
};

export const noWorktrees = entry('no-worktrees', { worktrees: [] });

function withoutDetails(name: string): Omit<RepoEntry, 'details' | 'status'> {
  const { details: _details, status: _status, ...rest } = entry(name, {});
  return rest;
}

export const loading: RepoEntry = { ...withoutDetails('loading'), status: 'loading' };

export const failed: RepoEntry = {
  ...withoutDetails('failed'),
  status: 'error',
  error: 'git status failed: exit 128',
};
