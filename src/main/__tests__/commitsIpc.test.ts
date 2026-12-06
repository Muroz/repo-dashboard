import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent } from '../../shared/types';
import { handleCommitsBetween, registerCommitsIpc } from '../commitsIpc';
import { COMMIT_LOG_FORMAT } from '../git/allowlist';
import type { CommitsBetweenResult } from '../git/commitsBetween';
import { runGit } from '../git/runGit';
import { createKnownPaths } from '../knownPaths';

// Every git call goes through runGit (ADR-0001 clause 1), so a runGit that
// was never called means no git ran.
vi.mock('../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git/runGit')>()),
  runGit: vi.fn(),
}));
const runGitMock = vi.mocked(runGit);

const REPO = '/code/app';
const WORKTREE = '/code/app-feature';

function knownPaths() {
  const known = createKnownPaths();
  const events: ScanEvent[] = [
    { type: 'scanStarted', roots: ['/code'] },
    { type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: REPO, maybeWorktree: false },
    {
      type: 'repoDetails',
      scanId: 1,
      id: REPO,
      details: {
        head: { kind: 'branch', name: 'main' },
        changes: { staged: 0, modified: 0, untracked: 0 },
        upstream: { name: 'origin/main', ahead: 1, behind: 2 },
        lastCommit: null,
        remoteUrl: null,
        webPageUrl: null,
        normalizedRemoteUrl: null,
        worktrees: [{ path: WORKTREE, branch: 'feature', prunable: false, missing: false }],
        projectTypes: [],
      },
    },
    { type: 'scanFinished' },
  ];
  for (const event of events) known.observe(event);
  return known;
}

function register(getCommitsBetween?: (repoPath: string, side: 'ahead' | 'behind') => Promise<CommitsBetweenResult>) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  registerCommitsIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    knownPaths: knownPaths(),
    ...(getCommitsBetween === undefined ? {} : { getCommitsBetween }),
  });
  const handler = handlers.get(IPC_CHANNELS.gitCommitsBetween);
  if (handler === undefined) throw new Error('git:commitsBetween is not registered');
  return (request: unknown) => handler({}, request) as Promise<unknown>;
}

const noGitRan = () => expect(runGitMock).not.toHaveBeenCalled();

beforeEach(() => {
  runGitMock.mockReset();
});

describe('git:commitsBetween', () => {
  it.each([
    ['a path the scan never reported', { path: '/etc', side: 'ahead' }],
    ['a relative path', { path: 'code/app', side: 'ahead' }],
    ['a path that resolves outside the repo', { path: '/code/app/../other', side: 'behind' }],
    ['a missing path', { side: 'ahead' }],
    ['a path that is not a string', { path: 42, side: 'ahead' }],
    ['no request', undefined],
  ])('answers UNKNOWN_PATH and runs no git for %s', async (_name, request) => {
    const invoke = register();
    await expect(invoke(request)).resolves.toEqual({ ok: false, code: 'UNKNOWN_PATH' });
    noGitRan();
  });

  it.each([['sideways'], [undefined], ['AHEAD']])('answers FAILED and runs no git for the side %s', async (side) => {
    const invoke = register();
    await expect(invoke({ path: REPO, side })).resolves.toMatchObject({ ok: false, code: 'FAILED' });
    noGitRan();
  });

  it.each([
    [REPO, 'ahead'],
    [WORKTREE, 'behind'],
    [`${REPO}/`, 'ahead'],
  ] as const)('lists the commits for the known path %s', async (repoPath, side) => {
    const commits = [{ shortHash: 'abc1234', subject: 'Fix', author: 'Ada', date: '2026-11-01T00:00:00Z' }];
    const getCommitsBetween = vi.fn(async (): Promise<CommitsBetweenResult> => ({ ok: true, commits }));
    const invoke = register(getCommitsBetween);
    await expect(invoke({ path: repoPath, side })).resolves.toEqual({ ok: true, commits });
    expect(getCommitsBetween.mock.calls).toEqual([[repoPath.replace(/\/$/, ''), side]]);
  });

  it.each([
    ['git stderr', 'fatal: no upstream configured for branch main\n', 'fatal: no upstream configured for branch main'],
    ['the error message when stderr is empty', '', 'git exited with code 128'],
  ])('answers FAILED with %s when git fails', async (_name, stderr, message) => {
    const invoke = register(async () => ({
      ok: false,
      error: { kind: 'exit', message: 'git exited with code 128', args: [], stderr, exitCode: 128 },
    }));
    await expect(invoke({ path: REPO, side: 'ahead' })).resolves.toEqual({ ok: false, code: 'FAILED', message });
  });

  it('runs the real reader through runGit for a known path', async () => {
    runGitMock.mockResolvedValue({ ok: true, stdout: 'abc1234\0Fix\0Ada\x002026-11-01T00:00:00Z\0\n' });
    const invoke = register();
    await expect(invoke({ path: WORKTREE, side: 'behind' })).resolves.toEqual({
      ok: true,
      commits: [{ shortHash: 'abc1234', subject: 'Fix', author: 'Ada', date: '2026-11-01T00:00:00Z' }],
    });
    expect(runGitMock.mock.calls).toEqual([
      [WORKTREE, ['log', '--no-show-signature', `--format=${COMMIT_LOG_FORMAT}`, '--max-count=100', 'HEAD..@{upstream}']],
    ]);
  });

  it('checks the path with the deps it is given', async () => {
    const asked: unknown[] = [];
    const isKnownPath = (p: unknown): p is string => {
      asked.push(p);
      return false;
    };
    await expect(handleCommitsBetween({ knownPaths: { isKnownPath } }, { path: REPO, side: 'ahead' })).resolves.toEqual({
      ok: false,
      code: 'UNKNOWN_PATH',
    });
    expect(asked).toEqual([REPO]);
    noGitRan();
  });
});
