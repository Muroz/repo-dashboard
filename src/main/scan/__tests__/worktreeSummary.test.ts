// The per-worktree `git status` the scan runs after a repo's own details
// (ADR-0020 clauses 2, 3 and 5).

import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, type Fixture } from '../../../../test/main/scan/fixtures';
import type { ScanEvent } from '../../../shared/types';
import { validateGitArgs } from '../../git/allowlist';
import { GIT_NOT_FOUND_MESSAGE, runGit, type GitResult } from '../../git/runGit';
import { runScan, WORKTREE_GONE_MESSAGE } from '../orchestrator';
import { eventsOfType, fakeGit, type FakeGitOptions } from './fakeGit';

vi.mock('../../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../git/runGit')>()),
  runGit: vi.fn(),
  locateGit: () => '/usr/bin/git',
}));

const runGitMock = vi.mocked(runGit);

let fx: Fixture;

beforeEach(async () => {
  fx = await createFixture();
  runGitMock.mockReset();
});

afterEach(async () => {
  await fx.cleanup();
});

const STATUS = 'status --porcelain=v2 --branch';
const block = (p: string, extra = ''): string => `worktree ${p}\nHEAD 1234567890abcdef\nbranch refs/heads/main\n${extra}`;

/**
 * `fakeGit`, except `worktree list` in a main repo prints `worktrees`, each
 * with an optional extra line such as `prunable`.
 */
function gitWithWorktrees(lists: ReadonlyMap<string, readonly [string, string?][]>, options: FakeGitOptions = {}) {
  const base = fakeGit(options);
  return async (repoPath: string, args: readonly string[]): Promise<GitResult> => {
    const list = lists.get(repoPath);
    if (args[0] === 'worktree' && list !== undefined) {
      await base(repoPath, args);
      return { ok: true, stdout: [block(repoPath), ...list.map(([p, extra]) => block(p, extra))].join('\n') };
    }
    return base(repoPath, args);
  };
}

async function scan(roots: string[], concurrency?: number) {
  const events: ScanEvent[] = [];
  await runScan({ roots, skipList: [], ignorePatterns: [] }, (event) => events.push(event), {
    homeDir: '/nonexistent-home',
    ...(concurrency === undefined ? {} : { concurrency }),
  });
  return events;
}

const sortBy = <T,>(items: readonly T[], key: (item: T) => string | number): T[] =>
  [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

const calls = () => runGitMock.mock.calls.map(([cwd, args]) => ({ cwd, command: args.join(' ') }));

describe('worktree summaries', () => {
  it('runs one status per worktree after the repo job, with the checked path as cwd, and emits worktreeSummary', async () => {
    const main = await fx.repo('root/app');
    // Outside the root, so the walk does not find them as entries.
    const one = await fx.dir('trees/one');
    const two = await fx.dir('trees/two');
    runGitMock.mockImplementation(gitWithWorktrees(new Map([[main, [[one], [two]]]])));

    const events = await scan([fx.abs('root')]);

    const log = calls();
    const listedAt = log.findIndex(({ cwd, command }) => cwd === main && command === 'worktree list --porcelain');
    const worktreeCalls = log.filter(({ cwd }) => cwd !== main);
    // Jobs start in queue order, but each awaits a realpath before git runs,
    // so the two calls and their events may finish in either order.
    expect(sortBy(worktreeCalls, ({ cwd }) => cwd)).toEqual([
      { cwd: one, command: STATUS },
      { cwd: two, command: STATUS },
    ]);
    for (const call of worktreeCalls) expect(log.indexOf(call)).toBeGreaterThan(listedAt);
    // Every argv is one the allowlist already accepts.
    for (const [, args] of runGitMock.mock.calls) expect(validateGitArgs(args)).toEqual({ ok: true });

    const summary = {
      head: { kind: 'branch', name: 'main' },
      changes: { staged: 0, modified: 0, untracked: 1 },
      upstream: null,
    };
    expect(sortBy(eventsOfType(events, 'worktreeSummary'), ({ index }) => index)).toEqual([
      { type: 'worktreeSummary', repoId: main, index: 0, summary },
      { type: 'worktreeSummary', repoId: main, index: 1, summary },
    ]);
    const detailsAt = events.findIndex((event) => event.type === 'repoDetails');
    const summariesAt = events.flatMap((event, i) => (event.type === 'worktreeSummary' ? [i] : []));
    for (const i of summariesAt) expect(i).toBeGreaterThan(detailsAt);
    expect(Math.max(...summariesAt)).toBeLessThan(events.findIndex((event) => event.type === 'scanFinished'));
  });

  it('reports the upstream state and a detached HEAD from the status', async () => {
    const main = await fx.repo('root/app');
    const one = await fx.dir('trees/one');
    const base = gitWithWorktrees(new Map([[main, [[one]]]]));
    runGitMock.mockImplementation(async (cwd, args) =>
      cwd === one
        ? { ok: true, stdout: '# branch.oid abcdef1234567\n# branch.head (detached)\n1 M. N... 100644 100644 100644 a a f\n' }
        : base(cwd, args),
    );
    const events = await scan([fx.abs('root')]);
    expect(eventsOfType(events, 'worktreeSummary')).toEqual([
      {
        type: 'worktreeSummary',
        repoId: main,
        index: 0,
        summary: {
          head: { kind: 'detached', shortHash: 'abcdef1' },
          changes: { staged: 1, modified: 0, untracked: 0 },
          upstream: null,
        },
      },
    ]);

    runGitMock.mockReset();
    runGitMock.mockImplementation(gitWithWorktrees(new Map([[main, [[one]]]]), { upstream: { ahead: 2, behind: 3 } }));
    const again = await scan([fx.abs('root')]);
    expect(eventsOfType(again, 'worktreeSummary')[0]).toMatchObject({
      summary: { upstream: { name: 'origin/main', ahead: 2, behind: 3 } },
    });
  });

  it('runs no git for a prunable or missing worktree, and keeps their state and index in the scan data', async () => {
    const main = await fx.repo('root/app');
    const stale = await fx.dir('trees/stale');
    const live = await fx.dir('trees/live');
    const gone = fx.abs('trees/gone');
    await fx.dir('trees/real');
    const linked = await fx.link('trees/link', fx.abs('trees/real'));
    runGitMock.mockImplementation(
      gitWithWorktrees(new Map([[main, [[stale, 'prunable gitdir file points to non-existent location\n'], [gone], [linked], [live]]]])),
    );

    const events = await scan([fx.abs('root')]);

    expect(eventsOfType(events, 'repoDetails')[0]!.details.worktrees).toEqual([
      { path: stale, branch: 'main', prunable: true, missing: false },
      { path: gone, branch: 'main', prunable: false, missing: true },
      { path: linked, branch: 'main', prunable: false, missing: true },
      { path: live, branch: 'main', prunable: false, missing: false },
    ]);
    expect(calls().filter(({ cwd }) => cwd !== main)).toEqual([{ cwd: live, command: STATUS }]);
    expect(eventsOfType(events, 'worktreeSummary').map(({ index }) => index)).toEqual([3]);
  });

  it('keeps every git process within the pool of 8, with worktree jobs in the same pool', async () => {
    const lists = new Map<string, [string][]>();
    for (const name of ['a', 'b', 'c', 'd']) {
      const main = await fx.repo(`root/${name}`);
      const trees: [string][] = [];
      for (let i = 0; i < 6; i++) trees.push([await fx.dir(`trees/${name}-${i}`)]);
      lists.set(main, trees);
    }
    let running = 0;
    let peak = 0;
    runGitMock.mockImplementation(
      gitWithWorktrees(lists, {
        delayMs: 2,
        onCall: () => {
          running++;
          peak = Math.max(peak, running);
        },
        onSettle: () => {
          running--;
        },
      }),
    );

    const events = await scan([fx.abs('root')]);

    expect(eventsOfType(events, 'worktreeSummary')).toHaveLength(24);
    expect(calls().filter(({ cwd }) => !lists.has(cwd))).toHaveLength(24);
    expect(peak).toBeLessThanOrEqual(8);
    // The 24 summaries do fill the pool, so the cap is what holds them back.
    expect(peak).toBe(8);
  });

  it('honours a smaller pool for the worktree jobs too', async () => {
    const main = await fx.repo('root/app');
    const trees: [string][] = [];
    for (let i = 0; i < 5; i++) trees.push([await fx.dir(`trees/t${i}`)]);
    let running = 0;
    let peak = 0;
    runGitMock.mockImplementation(
      gitWithWorktrees(new Map([[main, trees]]), {
        delayMs: 2,
        onCall: () => (peak = Math.max(peak, ++running)),
        onSettle: () => running--,
      }),
    );
    await scan([fx.abs('root')], 2);
    expect(peak).toBe(2);
  });

  it('emits a summary error when the worktree status fails', async () => {
    const main = await fx.repo('root/app');
    const one = await fx.dir('trees/one');
    runGitMock.mockImplementation(gitWithWorktrees(new Map([[main, [[one]]]]), { failStatus: new Set([one]) }));
    const events = await scan([fx.abs('root')]);
    expect(eventsOfType(events, 'worktreeSummary')).toEqual([
      { type: 'worktreeSummary', repoId: main, index: 0, error: 'git status failed: git exited with code 128' },
    ]);
    expect(events.at(-1)).toEqual({ type: 'scanFinished' });
  });

  it('runs no git and emits an error for a worktree whose folder goes away after worktree list', async () => {
    const main = await fx.repo('root/app');
    const one = await fx.dir('trees/one');
    runGitMock.mockImplementation(gitWithWorktrees(new Map([[main, [[one]]]])));
    const events: ScanEvent[] = [];
    await runScan({ roots: [fx.abs('root')], skipList: [], ignorePatterns: [] }, (event) => {
      events.push(event);
      if (event.type === 'repoDetails') rmSync(one, { recursive: true });
    });
    expect(calls().filter(({ cwd }) => cwd === one)).toEqual([]);
    expect(eventsOfType(events, 'worktreeSummary')).toEqual([
      { type: 'worktreeSummary', repoId: main, index: 0, error: WORKTREE_GONE_MESSAGE },
    ]);
  });

  it('reports a git that went missing once, as a scanError, and no summary', async () => {
    const main = await fx.repo('root/app');
    const one = await fx.dir('trees/one');
    const base = gitWithWorktrees(new Map([[main, [[one]]]]));
    runGitMock.mockImplementation(async (cwd, args) =>
      cwd === one
        ? { ok: false, error: { kind: 'not_found', message: GIT_NOT_FOUND_MESSAGE, args, stderr: '', exitCode: null } }
        : base(cwd, args),
    );
    const events = await scan([fx.abs('root')]);
    expect(eventsOfType(events, 'scanError')).toEqual([
      { type: 'scanError', code: 'GIT_NOT_FOUND', message: GIT_NOT_FOUND_MESSAGE },
    ]);
    expect(eventsOfType(events, 'worktreeSummary')).toEqual([]);
  });
});
