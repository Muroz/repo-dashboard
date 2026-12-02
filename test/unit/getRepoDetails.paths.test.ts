// A repo card and an expanded worktree row read their branch, file counts,
// upstream and last commit through the one `getRepoDetails` (ADR-0020
// clause 1). This drives the real scan, the scan state main keeps, and the
// worktree details handler, and spies on the shared function from each path.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRepoDetails } from '../../src/main/git/repoDetails';
import { runGit } from '../../src/main/git/runGit';
import { createWorktreeDetailsHandlers } from '../../src/main/ipc/worktreeDetails';
import { readRepoDetails, runScan } from '../../src/main/scan/orchestrator';
import { fakeGit } from '../../src/main/scan/__tests__/fakeGit';
import { createScanIndexes } from '../../src/main/scanIndexes';
import { createFixture, type Fixture } from '../main/scan/fixtures';

vi.mock('../../src/main/git/repoDetails', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/git/repoDetails')>();
  return { ...actual, getRepoDetails: vi.fn(actual.getRepoDetails) };
});
vi.mock('../../src/main/git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/git/runGit')>()),
  runGit: vi.fn(),
  locateGit: () => '/usr/bin/git',
}));

const spy = vi.mocked(getRepoDetails);
const runGitMock = vi.mocked(runGit);

let fx: Fixture;

beforeEach(async () => {
  fx = await createFixture();
  spy.mockClear();
  runGitMock.mockReset();
});

afterEach(async () => {
  await fx.cleanup();
});

describe('getRepoDetails', () => {
  it('serves the repo card, its reload after an update, and the worktree details call', async () => {
    const main = await fx.repo('root/app');
    const tree = await fx.dir('trees/feature');
    runGitMock.mockImplementation(fakeGit({ linked: new Map([[tree, main]]) }));
    const indexes = createScanIndexes();

    await runScan({ roots: [fx.abs('root')], skipList: [], ignorePatterns: [] }, indexes.onScanEvent);
    // The repo card's details come from it, with no signal.
    expect(spy.mock.calls).toEqual([[main]]);

    await readRepoDetails(main, []);
    expect(spy.mock.calls.slice(1)).toEqual([[main]]);

    const handlers = createWorktreeDetailsHandlers({ scannedRepos: indexes.scannedRepos });
    await expect(handlers.getDetails({ repoId: main, index: 0 })).resolves.toMatchObject({ ok: true });
    expect(spy.mock.calls.slice(2)).toEqual([[tree, expect.any(AbortSignal)]]);
  });
});
