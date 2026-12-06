import { describe, expect, it } from 'vitest';
import type { ProjectType, RepoDetails, ScanEvent, WorktreeInfo } from '../shared/types';
import { createScannedRepos } from './scannedRepos';

const found = (realpath: string, p = realpath): ScanEvent => ({
  type: 'repoFound',
  id: realpath,
  name: 'app',
  path: p,
  realpath,
  displayPath: p,
  maybeWorktree: false,
});

const details = (id: string, remoteUrl: string | null, worktrees: WorktreeInfo[] = []): ScanEvent => ({
  type: 'repoDetails',
  scanId: 1,
  id,
  details: {
    head: { kind: 'branch', name: 'main' },
    changes: { staged: 0, modified: 0, untracked: 0 },
    upstream: null,
    lastCommit: null,
    remoteUrl,
    webPageUrl: null,
    normalizedRemoteUrl: null,
    worktrees,
    projectTypes: [],
  } satisfies RepoDetails,
});

const worktree = (p: string, flags: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
  path: p,
  branch: 'feature',
  prunable: false,
  missing: false,
  ...flags,
});

function scanned(...events: ScanEvent[]) {
  const repos = createScannedRepos();
  for (const event of events) repos.observe(event);
  return repos;
}

describe('scannedRepos', () => {
  it('knows a found repo by realpath, with the path the scan sent and its remote', () => {
    const repos = scanned(
      { type: 'scanStarted', roots: ['/link'] },
      found('/real/app', '/link/app'),
      details('/real/app', 'https://github.com/acme/app.git'),
      { type: 'scanFinished' },
    );
    expect(repos.get('/real/app')).toEqual({
      path: '/link/app',
      remoteUrl: 'https://github.com/acme/app.git',
      worktrees: [],
      projectTypes: [],
    });
    expect(repos.get('/link/app')).toBeUndefined();
  });

  it('reports the remote as unknown until details arrive', () => {
    const repos = scanned({ type: 'scanStarted', roots: ['/code'] }, found('/code/app'));
    expect(repos.get('/code/app')).toEqual({ path: '/code/app', remoteUrl: undefined, worktrees: undefined });
  });

  it('stores the worktree list with its flags, and takes a rescan list once it arrives', () => {
    const first = [worktree('/code/wt-a'), worktree('/code/wt-b', { prunable: true, missing: true })];
    const repos = scanned(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/app'),
      details('/code/app', null, first),
      { type: 'scanFinished' },
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/app'),
    );
    expect(repos.get('/code/app')!.worktrees).toEqual(first);
    repos.observe(details('/code/app', null, [worktree('/code/wt-c')]));
    expect(repos.get('/code/app')!.worktrees).toEqual([worktree('/code/wt-c')]);
  });

  it('uses the last scan remote while a rescan has not sent details yet', () => {
    const repos = scanned(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/app'),
      details('/code/app', null),
      { type: 'scanFinished' },
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/app', '/code/moved-link'),
    );
    expect(repos.get('/code/app')).toEqual({
      path: '/code/moved-link',
      remoteUrl: null,
      worktrees: [],
      projectTypes: [],
    });
  });

  it('stores the detected project types, and takes a rescan list once it arrives', () => {
    const withTypes = (id: string, projectTypes: ProjectType[]): ScanEvent => {
      const event = details(id, null) as Extract<ScanEvent, { type: 'repoDetails' }>;
      return { ...event, details: { ...event.details, projectTypes } };
    };
    const repos = scanned(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/app'),
      withTypes('/code/app', ['kotlin']),
      { type: 'scanFinished' },
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/app'),
    );
    expect(repos.get('/code/app')!.projectTypes).toEqual(['kotlin']);
    repos.observe(withTypes('/code/app', ['java', 'kotlin']));
    expect(repos.get('/code/app')!.projectTypes).toEqual(['java', 'kotlin']);
  });

  it('keeps the last scan repos until the next scan finishes, then forgets missing ones', () => {
    const repos = scanned(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/app'),
      { type: 'scanFinished' },
      { type: 'scanStarted', roots: ['/code'] },
    );
    expect(repos.get('/code/app')).toBeDefined();
    repos.observe({ type: 'scanFinished' });
    expect(repos.get('/code/app')).toBeUndefined();
  });

  it('drops a repo the scan grouped into its main repo, and ignores details for an unknown id', () => {
    const repos = scanned(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/wt'),
      { type: 'repoGrouped', id: '/code/wt', mainId: '/code/app' },
      details('/code/other', null),
      { type: 'scanFinished' },
    );
    expect(repos.get('/code/wt')).toBeUndefined();
    expect(repos.get('/code/other')).toBeUndefined();
  });

  it('returns undefined for a value that is not a string', () => {
    const repos = scanned({ type: 'scanStarted', roots: ['/code'] }, found('/code/app'));
    expect(repos.get(undefined)).toBeUndefined();
    expect(repos.get({ toString: () => '/code/app' })).toBeUndefined();
  });

  describe('getLatestRemote', () => {
    const scanOf = (...repos: [string, string | null][]): ScanEvent[] => [
      { type: 'scanStarted', roots: ['/code'] },
      ...repos.flatMap(([realpath, remote]) => [found(realpath), details(realpath, remote)]),
      { type: 'scanFinished' },
    ];

    it('gives each repo the remote its scan read, and undefined for a realpath no scan found', () => {
      const repos = scanned(...scanOf(['/code/app', 'git@github.com:o/r.git'], ['/code/bare', null]));
      expect(repos.getLatestRemote('/code/app')).toBe('git@github.com:o/r.git');
      expect(repos.getLatestRemote('/code/bare')).toBeNull();
      expect(repos.getLatestRemote('/code/other')).toBeUndefined();
      expect(repos.getLatestRemote(undefined)).toBeUndefined();
    });

    it("replaces the last scan's remotes when the next scan ends", () => {
      const repos = scanned(
        ...scanOf(['/code/app', 'git@github.com:o/r.git'], ['/code/gone', 'git@github.com:o/gone.git']),
      );
      for (const event of scanOf(['/code/app', 'git@github.com:o/moved.git'])) repos.observe(event);
      expect(repos.getLatestRemote('/code/app')).toBe('git@github.com:o/moved.git');
      expect(repos.getLatestRemote('/code/gone')).toBeUndefined();
    });

    it("keeps the last scan's remotes while a newer scan runs, until its details arrive", () => {
      const repos = scanned(
        ...scanOf(['/code/app', 'git@github.com:o/a.git'], ['/code/other', 'git@github.com:o/other.git']),
        { type: 'scanStarted', roots: ['/code'] },
        found('/code/app'),
      );
      expect(repos.getLatestRemote('/code/app')).toBe('git@github.com:o/a.git');
      expect(repos.getLatestRemote('/code/other')).toBe('git@github.com:o/other.git');

      repos.observe(details('/code/app', 'git@github.com:o/b.git'));
      expect(repos.getLatestRemote('/code/app')).toBe('git@github.com:o/b.git');
      expect(repos.getLatestRemote('/code/other')).toBe('git@github.com:o/other.git');

      repos.observe({ type: 'scanFinished' });
      expect(repos.getLatestRemote('/code/app')).toBe('git@github.com:o/b.git');
      expect(repos.getLatestRemote('/code/other')).toBeUndefined();
    });

    it('has no remote for a repo whose details failed in the latest scan', () => {
      const repos = scanned(
        ...scanOf(['/code/app', 'git@github.com:o/r.git']),
        { type: 'scanStarted', roots: ['/code'] },
        found('/code/app'),
        { type: 'repoError', id: '/code/app', message: 'git failed' },
        { type: 'scanFinished' },
      );
      expect(repos.getLatestRemote('/code/app')).toBeUndefined();
    });
  });

  it('returns a copy, so a caller cannot change what it stores', () => {
    const repos = scanned({ type: 'scanStarted', roots: ['/code'] }, found('/code/app'), { type: 'scanFinished' });
    repos.get('/code/app')!.path = '/elsewhere';
    expect(repos.get('/code/app')!.path).toBe('/code/app');
  });
});
