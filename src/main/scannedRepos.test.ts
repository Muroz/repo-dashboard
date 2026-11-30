import { describe, expect, it } from 'vitest';
import type { RepoDetails, ScanEvent } from '../shared/types';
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

const details = (id: string, remoteUrl: string | null): ScanEvent => ({
  type: 'repoDetails',
  id,
  details: {
    head: { kind: 'branch', name: 'main' },
    changes: { staged: 0, modified: 0, untracked: 0 },
    upstream: null,
    lastCommit: null,
    remoteUrl,
    worktrees: [],
    projectTypes: [],
  } satisfies RepoDetails,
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
    expect(repos.get('/real/app')).toEqual({ path: '/link/app', remoteUrl: 'https://github.com/acme/app.git' });
    expect(repos.get('/link/app')).toBeUndefined();
  });

  it('reports the remote as unknown until details arrive', () => {
    const repos = scanned({ type: 'scanStarted', roots: ['/code'] }, found('/code/app'));
    expect(repos.get('/code/app')).toEqual({ path: '/code/app', remoteUrl: undefined });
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
    expect(repos.get('/code/app')).toEqual({ path: '/code/moved-link', remoteUrl: null });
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

  it('returns a copy, so a caller cannot change what it stores', () => {
    const repos = scanned({ type: 'scanStarted', roots: ['/code'] }, found('/code/app'), { type: 'scanFinished' });
    repos.get('/code/app')!.path = '/elsewhere';
    expect(repos.get('/code/app')!.path).toBe('/code/app');
  });
});
