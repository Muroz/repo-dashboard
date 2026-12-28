import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, type Fixture } from '../../../../test/main/scan/fixtures';
import type {
  HostCountsMessage,
  HostCountsResult,
  PluginCardResult,
  PluginDescribe,
  PluginRecord,
  PluginRunResult,
  PluginStatus,
  ScanEvent,
} from '../../../shared/types';
import { FETCH_TIMEOUT_MESSAGE, GIT_NOT_FOUND_MESSAGE, runGit, type GitResult } from '../../git/runGit';
import { parseWorktreePorcelain } from '../../git/parseWorktreePorcelain';
import { defaultSettings } from '../../persistence/defaultSettings';
import { createJobPool, JOB_CALL_LIMIT, type JobCallContext } from '../../plugins/jobPool';
import { JobPoller } from '../../plugins/jobPoller';
import { createJobStore, type JobRecord, type JobState } from '../../persistence/jobStore';
import { getNotesStore } from '../../persistence/stores';
import { createNotesStore } from '../../persistence/notesStore';
import { registerScanIpc, type ScanEventTarget } from '../ipc';
import {
  readRepoDetails,
  refreshCardViews,
  runCardViewsForPlugin,
  runScan,
  toDisplayPath,
  type GetHostCounts,
  type ScanPlugins,
  type ScanRequest,
} from '../orchestrator';
import { createPool, DEFAULT_CONCURRENCY } from '../pool';
import { eventsOfType, fakeGit, poolProbe } from './fakeGit';

// The real locateGit would make these tests depend on the machine's git.
vi.mock('../../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../git/runGit')>()),
  runGit: vi.fn(),
  locateGit: () => '/usr/bin/git',
}));
vi.mock('../../persistence/stores', () => ({ getNotesStore: vi.fn(), getSettingsStore: vi.fn() }));
vi.mock('../../persistence/notesStore', () => ({ createNotesStore: vi.fn() }));

const runGitMock = vi.mocked(runGit);

let fx: Fixture;

beforeEach(async () => {
  fx = await createFixture();
  runGitMock.mockReset();
  runGitMock.mockImplementation(fakeGit());
});

afterEach(async () => {
  await fx.cleanup();
});

const request = (roots: string[]): ScanRequest => ({ roots, skipList: [], ignorePatterns: [] });

async function scan(roots: string[], concurrency?: number) {
  const events: ScanEvent[] = [];
  const result = await runScan(request(roots), (event) => events.push(event), {
    homeDir: '/nonexistent-home',
    ...(concurrency === undefined ? {} : { concurrency }),
  });
  return { events, result };
}

describe('runScan', () => {
  it('emits repoFound for a repo before any git command runs for it', async () => {
    await fx.repo('a');
    await fx.repo('b/c');
    await fx.repo('b/c/nested');
    const log: string[] = [];
    runGitMock.mockImplementation(fakeGit({ onCall: (repoPath) => log.push(`git ${repoPath}`) }));

    await runScan(request([fx.base]), (event) => {
      if (event.type === 'repoFound') log.push(`found ${event.path}`);
    });

    for (const rel of ['a', 'b/c', 'b/c/nested']) {
      const found = log.indexOf(`found ${fx.abs(rel)}`);
      const firstGit = log.indexOf(`git ${fx.abs(rel)}`);
      expect(found).toBeGreaterThanOrEqual(0);
      expect(firstGit).toBeGreaterThan(found);
    }
  });

  it('runs every reader through runGit and reports the details', async () => {
    await fx.repo('app');
    const { events } = await scan([fx.base]);

    const commands = runGitMock.mock.calls.map(([, args]) => args.join(' '));
    expect(commands).toEqual([
      'status --porcelain=v2 --branch',
      'log -1 --format=%s%x00%an%x00%aI',
      'remote -v',
      'worktree list --porcelain',
    ]);
    expect(eventsOfType(events, 'repoDetails')).toEqual([
      {
        type: 'repoDetails',
        scanId: expect.any(Number),
        id: fx.abs('app'),
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 1 },
          upstream: null,
          lastCommit: { subject: 'Initial', author: 'Tester', date: '2026-01-01T00:00:00+00:00' },
          remoteUrl: 'https://example.com/r.git',
          webPageUrl: 'https://example.com/r',
          normalizedRemoteUrl: 'example.com/r',
          worktrees: [],
          projectTypes: [],
        },
      },
    ]);
  });

  it('gives each entry its normalized remote and web page, or null when there is none (ADR-0042, ADR-0043)', async () => {
    const github = await fx.repo('github');
    const none = await fx.repo('none');
    const local = await fx.repo('local');
    runGitMock.mockImplementation(
      fakeGit({
        remotes: new Map([
          [github, 'git@github.com:o/r.git'],
          [local, 'file:///x'],
        ]),
        noRemote: new Set([none]),
      }),
    );

    const { events } = await scan([fx.base]);

    const pages = Object.fromEntries(
      eventsOfType(events, 'repoDetails').map(({ id, details }) => [
        id,
        [details.remoteUrl, details.webPageUrl, details.normalizedRemoteUrl],
      ]),
    );
    expect(pages).toEqual({
      [github]: ['git@github.com:o/r.git', 'https://github.com/o/r', 'github.com/o/r'],
      [none]: [null, null, null],
      [local]: ['file:///x', null, 'file:///x'],
    });
  });

  it("reports the project types whose markers the walk found in each repo's top folder", async () => {
    const app = await fx.repo('app');
    await writeFile(`${app}/build.gradle.kts`, '');
    await writeFile(`${app}/Gemfile`, '');
    await fx.dir('app/web');
    await writeFile(`${app}/web/package.json`, '');
    // A `.git` file takes the path that first asks git whether it is a worktree.
    const sub = await fx.repo('sub', 'file');
    await writeFile(`${sub}/Service.csproj`, '');

    const { events } = await scan([fx.base]);

    const types = new Map(eventsOfType(events, 'repoDetails').map((event) => [event.id, event.details.projectTypes]));
    expect(types).toEqual(
      new Map([
        [app, ['kotlin', 'ruby']],
        [sub, ['dotnet']],
      ]),
    );
  });

  it('lists 3 worktrees with the one worktree list call, and runs no git call per worktree', async () => {
    await fx.repo('app');
    const main = fx.abs('app');
    // The worktrees sit outside the root, so the walk finds only the main repo.
    const linked = new Map(['one', 'two', 'three'].map((name) => [`/elsewhere/app-${name}`, main]));
    runGitMock.mockImplementation(fakeGit({ linked }));

    const { events } = await scan([fx.base]);

    expect(runGitMock.mock.calls.map(([cwd, args]) => [cwd, args.join(' ')])).toEqual([
      [main, 'status --porcelain=v2 --branch'],
      [main, 'log -1 --format=%s%x00%an%x00%aI'],
      [main, 'remote -v'],
      [main, 'worktree list --porcelain'],
    ]);
    expect(eventsOfType(events, 'repoDetails')[0]!.details.worktrees).toEqual(
      [...linked.keys()].map((p) => ({ path: p, branch: 'main', prunable: false, missing: true })),
    );
  });

  it('never runs the ranged commit log, even for a repo that is ahead and behind (ADR-0010 clause 3)', async () => {
    await fx.repo('diverged');
    await fx.repo('other');
    runGitMock.mockImplementation(fakeGit({ upstream: { ahead: 2, behind: 150 } }));

    const { events } = await scan([fx.base]);

    expect(eventsOfType(events, 'repoDetails').map((event) => event.details.upstream)).toEqual([
      { name: 'origin/main', ahead: 2, behind: 150 },
      { name: 'origin/main', ahead: 2, behind: 150 },
    ]);
    const calls = runGitMock.mock.calls.map(([, args]) => args);
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) {
      expect(args).not.toContain('--no-show-signature');
      expect(args.some((arg) => arg.includes('@{upstream}'))).toBe(false);
      expect(args.some((arg) => arg.startsWith('--max-count'))).toBe(false);
    }
    expect(calls.filter((args) => args[0] === 'log')).toEqual([
      ['log', '-1', '--format=%s%x00%an%x00%aI'],
      ['log', '-1', '--format=%s%x00%an%x00%aI'],
    ]);
  });

  describe('git calls per repo under default settings (ADR-0053)', () => {
    const STATUS = 'status --porcelain=v2 --branch';
    const LOG = 'log -1 --format=%s%x00%an%x00%aI';
    const REMOTE = 'remote -v';
    const WORKTREE_LIST = 'worktree list --porcelain';
    const GIT_DIRS = 'rev-parse --path-format=absolute --git-common-dir --git-dir';
    /** A plain repo with commits: no allowlisted shape returns two of these fields together. */
    const EXPECTED_PLAIN_CALLS = 4;
    const EXPECTED_WORKTREE_FILE_CALLS = 5;

    /** Scans with the settings a new install starts with, pointed at the fixture. */
    const defaultScan = async (roots: string[]) => {
      const { skipList, ignorePatterns, fetchOnRefresh } = defaultSettings('/nonexistent-home');
      const events: ScanEvent[] = [];
      await runScan({ roots, skipList, ignorePatterns, fetchOnRefresh }, (event) => events.push(event), {
        homeDir: '/nonexistent-home',
      });
      return events;
    };

    /** Each command shape run in `repoPath`, with how many times it ran. */
    const shapeCounts = (calls: readonly (readonly [string, readonly string[], ...unknown[]])[], repoPath: string) => {
      const counts: Record<string, number> = {};
      for (const [cwd, args] of calls) {
        if (cwd !== repoPath) continue;
        const shape = args.join(' ');
        counts[shape] = (counts[shape] ?? 0) + 1;
      }
      return counts;
    };
    const callsIn = (repoPath: string) => runGitMock.mock.calls.filter(([cwd]) => cwd === repoPath);

    it('runs only status, remote -v and worktree list for a branch with no commit, and reports no last commit', async () => {
      const empty = await fx.repo('empty');
      runGitMock.mockImplementation(fakeGit({ initial: new Set([empty]) }));

      const events = await defaultScan([fx.base]);

      expect(shapeCounts(runGitMock.mock.calls, empty)).toEqual({ [STATUS]: 1, [REMOTE]: 1, [WORKTREE_LIST]: 1 });
      expect(callsIn(empty)).toHaveLength(3);
      expect(eventsOfType(events, 'repoError')).toEqual([]);
      const [details] = eventsOfType(events, 'repoDetails');
      expect(details!.details).toMatchObject({ head: { kind: 'branch', name: 'main' }, lastCommit: null });
    });

    it(`runs exactly ${EXPECTED_PLAIN_CALLS} calls for a plain repo with commits, and no rev-parse`, async () => {
      const app = await fx.repo('app');

      await defaultScan([fx.base]);

      expect(shapeCounts(runGitMock.mock.calls, app)).toEqual({ [STATUS]: 1, [LOG]: 1, [REMOTE]: 1, [WORKTREE_LIST]: 1 });
      expect(callsIn(app)).toHaveLength(EXPECTED_PLAIN_CALLS);
      expect(callsIn(app).some(([, args]) => args[0] === 'rev-parse')).toBe(false);
    });

    it(`reuses the grouping step's worktree list for a .git-file repo whose main repo is outside the roots`, async () => {
      const main = await fx.repo('elsewhere/main');
      const worktree = await fx.repo('root/wt', 'file');
      runGitMock.mockImplementation(fakeGit({ linked: new Map([[worktree, main]]) }));

      const events = await defaultScan([fx.abs('root')]);

      expect(shapeCounts(runGitMock.mock.calls, worktree)).toEqual({
        [GIT_DIRS]: 1,
        [WORKTREE_LIST]: 1,
        [STATUS]: 1,
        [LOG]: 1,
        [REMOTE]: 1,
      });
      expect(callsIn(worktree)).toHaveLength(EXPECTED_WORKTREE_FILE_CALLS);
      const listIndex = runGitMock.mock.calls.findIndex(([cwd, args]) => cwd === worktree && args.join(' ') === WORKTREE_LIST);
      const list = (await runGitMock.mock.results[listIndex]!.value) as GitResult;
      if (!list.ok) throw new Error('worktree list failed');
      const [details] = eventsOfType(events, 'repoDetails');
      expect(details!.id).toBe(worktree);
      expect(details!.details.worktrees.map(({ path, branch, prunable }) => ({ path, branch, prunable }))).toEqual(
        parseWorktreePorcelain(list.stdout).map(({ path, branch, prunable }) => ({ path, branch, prunable })),
      );
      expect(details!.details.worktrees.map((entry) => entry.path)).toEqual([worktree]);
      // The entry's own row reuses its status rather than running another.
      const { head, changes, upstream } = details!.details;
      expect(eventsOfType(events, 'worktreeSummary')).toEqual([
        { type: 'worktreeSummary', repoId: worktree, index: 0, summary: { head, changes, upstream } },
      ]);
    });

    it('runs every per-repo call again on a second scan, reusing no output from the first (ADR-0053 clause 7)', async () => {
      const plain = await fx.repo('root/plain');
      const empty = await fx.repo('root/empty');
      const main = await fx.repo('elsewhere/main');
      const worktree = await fx.repo('root/wt', 'file');
      runGitMock.mockImplementation(fakeGit({ initial: new Set([empty]), linked: new Map([[worktree, main]]) }));

      await defaultScan([fx.abs('root')]);
      const first = [...runGitMock.mock.calls];
      runGitMock.mockClear();
      await defaultScan([fx.abs('root')]);
      const second = [...runGitMock.mock.calls];

      for (const repo of [plain, empty, worktree]) {
        expect(shapeCounts(first, repo)).not.toEqual({});
        expect(shapeCounts(second, repo)).toEqual(shapeCounts(first, repo));
      }
      expect(Object.values(shapeCounts(second, worktree)).reduce((a, b) => a + b)).toBe(EXPECTED_WORKTREE_FILE_CALLS);
    });

    it('lets readRepoDetails run its own worktree list', async () => {
      const app = await fx.repo('app');

      const details = await readRepoDetails(app, []);

      expect(shapeCounts(runGitMock.mock.calls, app)).toEqual({ [STATUS]: 1, [LOG]: 1, [REMOTE]: 1, [WORKTREE_LIST]: 1 });
      expect(details.worktrees).toEqual([]);
    });

    it('reads branch, upstream and ahead/behind only from status: no --abbrev-ref and no ranged log', async () => {
      await fx.repo('app');
      await fx.repo('empty');
      runGitMock.mockImplementation(fakeGit({ upstream: { ahead: 1, behind: 2 }, initial: new Set([fx.abs('empty')]) }));

      const events = await defaultScan([fx.base]);

      const calls = runGitMock.mock.calls.map(([, args]) => args);
      expect(calls.length).toBeGreaterThan(0);
      for (const args of calls) {
        expect(args.some((arg) => arg.includes('--abbrev-ref'))).toBe(false);
        expect(args[0] === 'log' && args.includes('--no-show-signature')).toBe(false);
      }
      for (const event of eventsOfType(events, 'repoDetails')) {
        expect(event.details.upstream).toEqual({ name: 'origin/main', ahead: 1, behind: 2 });
        expect(event.details.head).toEqual({ kind: 'branch', name: 'main' });
      }
    });
  });

  describe('the filter check behind the Update button (ADR-0009 clause 5)', () => {
    it('reads the config only for a branch that is only behind, and reports whether it defines a filter', async () => {
      await fx.repo('plain');
      await fx.repo('filtered');
      await writeFile(fx.abs('filtered/.git/config'), '[filter "lfs"]\n\tsmudge = git-lfs smudge %f\n');
      runGitMock.mockImplementation(fakeGit({ upstream: { ahead: 0, behind: 3 } }));

      const { events } = await scan([fx.base]);

      const byId = new Map(eventsOfType(events, 'repoDetails').map((event) => [event.id, event.details]));
      expect(byId.get(fx.abs('plain'))?.definesFilters).toBe(false);
      expect(byId.get(fx.abs('filtered'))?.definesFilters).toBe(true);
      const lookups = runGitMock.mock.calls.filter(([, args]) => args.join(' ') === 'rev-parse --git-dir --git-common-dir');
      expect(lookups.map(([repoPath]) => repoPath).sort()).toEqual([fx.abs('filtered'), fx.abs('plain')]);
      // A scan never updates a repo, even one it could (ADR-0009 clause 4).
      expect(runGitMock.mock.calls.map(([, args]) => args[0])).not.toContain('merge');
    });

    it.each([
      { name: 'ahead and behind', upstream: { ahead: 1, behind: 3 } },
      { name: 'up to date', upstream: { ahead: 0, behind: 0 } },
    ])('runs no extra git call and leaves the field out when the branch is $name', async ({ upstream }) => {
      await fx.repo('app');
      runGitMock.mockImplementation(fakeGit({ upstream }));

      const { events } = await scan([fx.base]);

      expect(eventsOfType(events, 'repoDetails')[0]!.details).not.toHaveProperty('definesFilters');
      expect(runGitMock.mock.calls.map(([, args]) => args[0])).not.toContain('rev-parse');
    });

    it.each([
      { name: 'rev-parse fails', options: (app: string) => ({ failRevParse: new Set([app]) }) },
      { name: 'rev-parse prints one folder', options: (app: string) => ({ gitDirsStdout: `${app}/.git\n` }) },
      { name: 'rev-parse prints nothing', options: () => ({ gitDirsStdout: '' }) },
    ])('keeps the details and leaves the field out when $name', async ({ options }) => {
      await fx.repo('app');
      runGitMock.mockImplementation(fakeGit({ upstream: { ahead: 0, behind: 1 }, ...options(fx.abs('app')) }));

      const { events } = await scan([fx.base]);

      expect(eventsOfType(events, 'repoError')).toEqual([]);
      const [details] = eventsOfType(events, 'repoDetails');
      expect(details?.id).toBe(fx.abs('app'));
      expect(details?.details).not.toHaveProperty('definesFilters');
      expect(details?.details.upstream).toEqual({ name: 'origin/main', ahead: 0, behind: 1 });
    });
  });

  it(`never has more than ${DEFAULT_CONCURRENCY} git detail jobs in flight`, async () => {
    for (let i = 0; i < 30; i++) await fx.repo(`r${i}`);
    const probe = poolProbe(DEFAULT_CONCURRENCY, fakeGit());
    runGitMock.mockImplementation(probe.run);

    const { events } = await scan([fx.base]);

    expect(probe.peak()).toBe(DEFAULT_CONCURRENCY);
    expect(eventsOfType(events, 'repoDetails')).toHaveLength(30);
  });

  it('reports a failing repo as repoError without holding up the others', async () => {
    await fx.repo('bad');
    for (let i = 0; i < 5; i++) await fx.repo(`good${i}`);
    const bad = fx.abs('bad');
    runGitMock.mockImplementation(
      fakeGit({ failStatus: new Set([bad]), delayMs: (repoPath) => (repoPath === bad ? 200 : 1) }),
    );

    const { events } = await scan([fx.base]);

    const errors = eventsOfType(events, 'repoError');
    const { scanId } = eventsOfType(events, 'scanStarted')[0]!;
    expect(errors).toEqual([
      { type: 'repoError', scanId, id: bad, message: 'git status failed: git exited with code 128' },
    ]);
    const details = eventsOfType(events, 'repoDetails');
    expect(details.map((event) => event.id).sort()).toEqual([0, 1, 2, 3, 4].map((i) => fx.abs(`good${i}`)));
    // Every good repo reported before the slow failing one finished.
    const errorIndex = events.indexOf(errors[0]!);
    for (const event of details) expect(events.indexOf(event)).toBeLessThan(errorIndex);
  });

  it('forwards rootError with the root path and code', async () => {
    const missing = fx.abs('does-not-exist');
    await fx.repo('ok');
    const { events } = await scan([missing, fx.base]);

    expect(eventsOfType(events, 'rootError')).toEqual([
      { type: 'rootError', path: missing, code: 'ENOENT', message: expect.any(String) },
    ]);
    expect(eventsOfType(events, 'repoDetails')).toHaveLength(1);
  });

  it('forwards a folder error below a root as dirError', async () => {
    await fx.repo('ok');
    await fx.dir('locked');
    await fx.lock('locked');
    const { events } = await scan([fx.base]);

    expect(eventsOfType(events, 'dirError')).toEqual([
      { type: 'dirError', path: fx.abs('locked'), code: 'EACCES', message: expect.any(String) },
    ]);
  });

  it('brackets a run with scanStarted and scanFinished', async () => {
    await fx.repo('a');
    const { events } = await scan([fx.base]);

    expect(events[0]).toEqual({ type: 'scanStarted', roots: [fx.base], scanId: expect.any(Number) });
    expect(events.at(-1)).toEqual({ type: 'scanFinished' });
    expect(eventsOfType(events, 'scanStarted')).toHaveLength(1);
    expect(eventsOfType(events, 'scanFinished')).toHaveLength(1);
  });

  it("tags every repoDetails with its scan's id, and a later scan with a larger one (ADR-0053 clause 9)", async () => {
    await fx.repo('a');
    await fx.repo('b');

    const scanIds: number[] = [];
    for (const { events } of [await scan([fx.base]), await scan([fx.base])]) {
      const [started] = eventsOfType(events, 'scanStarted');
      const details = eventsOfType(events, 'repoDetails');
      expect(details).toHaveLength(2);
      for (const event of details) expect(event.scanId).toBe(started!.scanId);
      scanIds.push(started!.scanId!);
    }
    expect(scanIds[1]).toBeGreaterThan(scanIds[0]!);
  });

  it('finishes an empty roots list at once', async () => {
    const { events, result } = await scan([]);

    expect(events).toEqual([
      { type: 'scanStarted', roots: [], scanId: expect.any(Number) },
      { type: 'discoveryFinished' },
      { type: 'scanFinished' },
    ]);
    expect(result.repos).toEqual([]);
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('groups a linked worktree under its main repo', async () => {
    const main = await fx.repo('main');
    // Named to sort before `main`, so the walk likely finds it first.
    const worktree = await fx.repo('a-worktree', 'file');
    const submodule = await fx.repo('main/sub', 'file');
    runGitMock.mockImplementation(fakeGit({ linked: new Map([[worktree, main]]) }));

    const { events, result } = await scan([fx.base]);

    expect(eventsOfType(events, 'repoGrouped')).toEqual([{ type: 'repoGrouped', id: worktree, mainId: main }]);
    const maybeWorktree = Object.fromEntries(
      eventsOfType(events, 'repoFound').map((event) => [event.id, event.maybeWorktree]),
    );
    expect(maybeWorktree).toEqual({ [main]: false, [worktree]: true, [submodule]: true });
    const details = eventsOfType(events, 'repoDetails');
    expect(details.map((event) => event.id).sort()).toEqual([main, submodule]);
    expect(details.find((event) => event.id === main)!.details.worktrees).toEqual([
      { path: worktree, branch: 'main', prunable: false, missing: false },
    ]);
    expect(result.repos.map((repo) => repo.id).sort()).toEqual([main, submodule]);
    // Grouping waits for the walk, but never holds back scanFinished.
    expect(events.at(-1)).toEqual({ type: 'scanFinished' });
  });

  describe('discoveryFinished', () => {
    const at = (events: ScanEvent[], type: ScanEvent['type']) => events.findIndex((event) => event.type === type);
    const lastAt = (events: ScanEvent[], type: ScanEvent['type']) =>
      events.findLastIndex((event) => event.type === type);

    it.each([
      { name: 'plain repos', worktree: null },
      { name: 'a worktree grouped under its main repo', worktree: 'grouped' },
      { name: 'a worktree whose main repo is outside the roots', worktree: 'outside' },
      { name: 'a worktree whose check fails', worktree: 'failed' },
    ] as const)('comes once, after every find and grouping, before scanFinished, with $name', async ({ worktree }) => {
      const main = await fx.repo('root/main');
      await fx.repo('root/other');
      const outside = await fx.repo('elsewhere/main');
      const wt = await fx.repo('root/a-worktree', 'file');
      runGitMock.mockImplementation(
        fakeGit({
          linked: new Map(worktree === null ? [] : [[wt, worktree === 'outside' ? outside : main]]),
          ...(worktree === 'failed' ? { failRevParse: new Set([wt]) } : {}),
          delayMs: 1,
        }),
      );

      const { events } = await scan([fx.abs('root')]);

      expect(eventsOfType(events, 'discoveryFinished')).toHaveLength(1);
      const discovered = at(events, 'discoveryFinished');
      expect(discovered).toBeGreaterThan(lastAt(events, 'repoFound'));
      expect(discovered).toBeGreaterThan(lastAt(events, 'repoGrouped'));
      expect(eventsOfType(events, 'repoGrouped')).toHaveLength(worktree === 'grouped' ? 1 : 0);
      expect(events.at(-1)).toEqual({ type: 'scanFinished' });
    });

    it('does not wait for the git jobs of repos that are not worktrees', async () => {
      await fx.repo('a');
      await fx.repo('b');
      runGitMock.mockImplementation(fakeGit({ delayMs: 20 }));

      const { events } = await scan([fx.base]);

      expect(at(events, 'discoveryFinished')).toBeLessThan(at(events, 'repoDetails'));
    });
  });

  it('keeps a linked worktree as its own entry when its main repo is outside the roots', async () => {
    const main = await fx.repo('elsewhere/main');
    const worktree = await fx.repo('root/wt', 'file');
    runGitMock.mockImplementation(fakeGit({ linked: new Map([[worktree, main]]) }));

    const { events, result } = await scan([fx.abs('root')]);

    expect(eventsOfType(events, 'repoGrouped')).toEqual([]);
    expect(eventsOfType(events, 'repoDetails').map((event) => event.id)).toEqual([worktree]);
    expect(result.repos.map((repo) => repo.id)).toEqual([worktree]);
  });

  it.each([
    { name: 'its main repo fails git status', mainKind: 'dir', fail: 'failStatus' },
    { name: 'its main repo fails the worktree check', mainKind: 'file', fail: 'failRevParse' },
  ] as const)('keeps a linked worktree as its own entry when $name', async ({ mainKind, fail }) => {
    const main = await fx.repo('main', mainKind);
    const worktree = await fx.repo('a-worktree', 'file');
    runGitMock.mockImplementation(fakeGit({ linked: new Map([[worktree, main]]), [fail]: new Set([main]) }));

    const { events, result } = await scan([fx.base]);

    expect(eventsOfType(events, 'repoGrouped')).toEqual([]);
    expect(eventsOfType(events, 'repoError').map((event) => event.id)).toEqual([main]);
    expect(eventsOfType(events, 'repoDetails').map((event) => event.id)).toEqual([worktree]);
    expect(result.repos.map((repo) => repo.id).sort()).toEqual([worktree, main]);
    expect(events.at(-1)).toEqual({ type: 'scanFinished' });
  });

  it.each([
    { name: 'rev-parse', fail: 'failRevParse', message: 'git rev-parse failed: git exited with code 128' },
    { name: 'worktree list', fail: 'failWorktree', message: 'git worktree failed: git exited with code 128' },
  ] as const)('reports one repoError when the worktree check fails at $name', async ({ fail, message }) => {
    const main = await fx.repo('main');
    const worktree = await fx.repo('a-worktree', 'file');
    const other = await fx.repo('other');
    runGitMock.mockImplementation(
      fakeGit({ linked: new Map([[worktree, main]]), [fail]: new Set([worktree]), delayMs: 1 }),
    );

    const { events } = await scan([fx.base]);

    const { scanId } = eventsOfType(events, 'scanStarted')[0]!;
    expect(eventsOfType(events, 'repoError')).toEqual([{ type: 'repoError', scanId, id: worktree, message }]);
    expect(eventsOfType(events, 'repoGrouped')).toEqual([]);
    expect(eventsOfType(events, 'repoDetails').map((event) => event.id).sort()).toEqual([main, other]);
    expect(events.at(-1)).toEqual({ type: 'scanFinished' });
  });

  it('finishes when two worktrees each name the other as their main repo', async () => {
    const a = await fx.repo('a', 'file');
    const b = await fx.repo('b', 'file');
    runGitMock.mockImplementation(fakeGit({ linked: new Map([[a, b], [b, a]]) }));

    const { events, result } = await scan([fx.base]);

    const grouped = eventsOfType(events, 'repoGrouped');
    expect(grouped).toHaveLength(1);
    const details = eventsOfType(events, 'repoDetails');
    expect(details.map((event) => event.id)).toEqual([grouped[0]!.mainId]);
    expect(result.repos.map((repo) => repo.id)).toEqual([grouped[0]!.mainId]);
    expect(events.at(-1)).toEqual({ type: 'scanFinished' });
  });

  it('returns each repo remote, the grouped worktrees and the root and folder errors', async () => {
    const main = await fx.repo('main');
    const worktree = await fx.repo('a-worktree', 'file');
    const bad = await fx.repo('bad');
    await fx.dir('locked');
    await fx.lock('locked');
    const missing = fx.abs('does-not-exist');
    runGitMock.mockImplementation(fakeGit({ linked: new Map([[worktree, main]]), failStatus: new Set([bad]) }));

    const { result } = await scan([missing, fx.base]);

    expect(result.roots).toEqual([missing, fx.base]);
    expect(Object.fromEntries(result.repos.map((repo) => [repo.id, repo.remoteUrl]))).toEqual({
      [main]: 'https://example.com/r.git',
      [bad]: undefined,
    });
    expect(result.grouped).toEqual([worktree]);
    expect(result.rootErrors).toEqual([missing]);
    expect(result.dirErrors).toEqual([fx.abs('locked')]);
  });

  it('leaves a removed repo out of the next scan and never touches notes', async () => {
    await fx.repo('keep');
    await fx.repo('gone');
    const first = await scan([fx.base]);
    expect(first.result.repos.map((repo) => repo.name).sort()).toEqual(['gone', 'keep']);

    await rm(fx.abs('gone'), { recursive: true });
    const second = await scan([fx.base]);

    expect(second.result.repos.map((repo) => repo.name)).toEqual(['keep']);
    expect(eventsOfType(second.events, 'repoFound').map((event) => event.name)).toEqual(['keep']);
    expect(getNotesStore).not.toHaveBeenCalled();
    expect(createNotesStore).not.toHaveBeenCalled();
  });

  describe('when git is missing', () => {
    const notFound = async (_repoPath: string, args: readonly string[]): Promise<GitResult> => ({
      ok: false,
      error: { kind: 'not_found', message: GIT_NOT_FOUND_MESSAGE, args, stderr: '', exitCode: null },
    });

    const expectOneScanError = (events: ScanEvent[]) => {
      expect(eventsOfType(events, 'scanError')).toEqual([
        { type: 'scanError', code: 'GIT_NOT_FOUND', message: GIT_NOT_FOUND_MESSAGE },
      ]);
      expect(GIT_NOT_FOUND_MESSAGE).toContain('xcode-select --install');
      expect(GIT_NOT_FOUND_MESSAGE).toContain('brew install git');
      expect(eventsOfType(events, 'repoError')).toEqual([]);
      expect(eventsOfType(events, 'repoDetails')).toEqual([]);
      expect(events.at(-1)).toEqual({ type: 'scanFinished' });
    };

    it('reports one scan error and runs no git when the check before the walk fails', async () => {
      for (const name of ['a', 'b', 'c']) await fx.repo(name);
      const events: ScanEvent[] = [];

      await runScan(request([fx.base]), (event) => events.push(event), { locateGit: () => null });

      expectOneScanError(events);
      expect(eventsOfType(events, 'repoFound')).toHaveLength(3);
      expect(events[1]).toMatchObject({ type: 'scanError' });
      expect(runGitMock).not.toHaveBeenCalled();
    });

    it('reports one scan error and cancels the queued jobs when git goes missing mid-scan', async () => {
      for (const name of ['a', 'b', 'c']) await fx.repo(name);
      runGitMock.mockImplementation(notFound);

      const { events } = await scan([fx.base], 1);

      expectOneScanError(events);
      expect(eventsOfType(events, 'repoFound')).toHaveLength(3);
      // The first job hit the missing git; the other two never ran.
      expect(runGitMock).toHaveBeenCalledTimes(1);
    });

    it('reports a scan error, not a repo error, when the worktree check finds git missing', async () => {
      const worktree = await fx.repo('wt', 'file');
      const ok = fakeGit();
      runGitMock.mockImplementation((repoPath, args) => (repoPath === worktree ? notFound(repoPath, args) : ok(repoPath, args)));

      const { events } = await scan([fx.base]);

      expect(eventsOfType(events, 'scanError')).toEqual([
        { type: 'scanError', code: 'GIT_NOT_FOUND', message: GIT_NOT_FOUND_MESSAGE },
      ]);
      expect(eventsOfType(events, 'repoError')).toEqual([]);
      expect(runGitMock.mock.calls.map(([, args]) => args[0])).toEqual(['rev-parse']);
    });

    it('still reports other failures per repo', async () => {
      const bad = await fx.repo('bad');
      runGitMock.mockImplementation(fakeGit({ failStatus: new Set([bad]) }));

      const { events } = await scan([fx.base]);

      expect(eventsOfType(events, 'scanError')).toEqual([]);
      expect(eventsOfType(events, 'repoError').map((event) => event.id)).toEqual([bad]);
    });
  });

  describe('Fetch on refresh (ADR-0008)', () => {
    const FETCH = ['fetch', '--quiet', '--no-recurse-submodules', 'origin'];
    const fetchScan = async (fetchOnRefresh: boolean | undefined) => {
      const events: ScanEvent[] = [];
      const result = await runScan(
        { ...request([fx.base]), ...(fetchOnRefresh === undefined ? {} : { fetchOnRefresh }) },
        (event) => events.push(event),
        { homeDir: '/nonexistent-home' },
      );
      return { events, result };
    };
    const callsFor = (repoPath: string) =>
      runGitMock.mock.calls.filter(([p]) => p === repoPath).map(([, args]) => args.join(' '));
    const fetchCalls = () => runGitMock.mock.calls.filter(([, args]) => args[0] === 'fetch');

    it.each([false, undefined])('runs no fetch when the setting is %s', async (fetchOnRefresh) => {
      for (const name of ['a', 'b', 'c']) await fx.repo(name);

      const { events } = await fetchScan(fetchOnRefresh);

      expect(fetchCalls()).toEqual([]);
      expect(eventsOfType(events, 'repoDetails')).toHaveLength(3);
      for (const event of eventsOfType(events, 'repoDetails')) expect(event.details).not.toHaveProperty('fetchError');
    });

    it(`fetches each repo with a remote once, before its status, never more than ${DEFAULT_CONCURRENCY} at a time`, async () => {
      const repos: string[] = [];
      for (let i = 0; i < 20; i++) repos.push(await fx.repo(`r${i}`));
      const local = await fx.repo('local-only');
      const probe = poolProbe(DEFAULT_CONCURRENCY, fakeGit({ noRemote: new Set([local]) }));
      runGitMock.mockImplementation(probe.run);

      const { events } = await fetchScan(true);

      expect(probe.peak()).toBe(DEFAULT_CONCURRENCY);
      for (const repo of repos) {
        expect(callsFor(repo)).toEqual([
          'remote -v',
          FETCH.join(' '),
          'status --porcelain=v2 --branch',
          'log -1 --format=%s%x00%an%x00%aI',
          'worktree list --porcelain',
        ]);
      }
      expect(callsFor(local)).not.toContain(FETCH.join(' '));
      expect(fetchCalls()).toHaveLength(20);
      // Each fetch gets its own lookup of the user's credential keys (ADR-0036 clause 7).
      const lookups = new Set(fetchCalls().map((call) => (call[4] as { userCredentials: unknown }).userCredentials));
      expect(lookups.size).toBe(20);
      for (const lookup of lookups) expect(lookup).toEqual(expect.any(Function));
      expect(eventsOfType(events, 'repoDetails')).toHaveLength(21);
    });

    it('fetches a submodule but not a linked worktree, which shares its main repo refs', async () => {
      const main = await fx.repo('main');
      const worktree = await fx.repo('a-worktree', 'file');
      const submodule = await fx.repo('main/sub', 'file');
      const outsideMain = await fx.repo('elsewhere/main');
      const strayWorktree = await fx.repo('root/wt', 'file');
      runGitMock.mockImplementation(
        fakeGit({
          linked: new Map([
            [worktree, main],
            [strayWorktree, outsideMain],
          ]),
        }),
      );

      const events: ScanEvent[] = [];
      await runScan({ ...request([fx.abs('main'), fx.abs('a-worktree'), fx.abs('root')]), fetchOnRefresh: true }, (e) =>
        events.push(e),
      );

      expect(fetchCalls().map(([p]) => p).sort()).toEqual([main, submodule].sort());
      expect(eventsOfType(events, 'repoGrouped')).toEqual([{ type: 'repoGrouped', id: worktree, mainId: main }]);
      expect(eventsOfType(events, 'repoDetails').map((event) => event.id).sort()).toEqual(
        [main, submodule, strayWorktree].sort(),
      );
    });

    it.each([
      {
        name: 'fails',
        error: { kind: 'exit', message: 'git exited with code 128', stderr: "fatal: Authentication failed for 'https://example.com/r.git/'\n", exitCode: 128 },
        shown: "git fetch failed: fatal: Authentication failed for 'https://example.com/r.git/'",
      },
      {
        name: 'is stopped by the time limit',
        error: { kind: 'exit', message: FETCH_TIMEOUT_MESSAGE, stderr: '', exitCode: null },
        shown: FETCH_TIMEOUT_MESSAGE,
      },
      {
        name: "cannot read the user's credential helpers",
        error: { kind: 'spawn', message: 'could not read your credential helpers: git exited with code 128', stderr: '', exitCode: null },
        shown: 'git fetch failed: could not read your credential helpers: git exited with code 128',
      },
      {
        name: "is refused over the repo's http config",
        error: { kind: 'rejected', message: "the repo's config sets http.sslverify, which can change how git connects", stderr: '', exitCode: null },
        shown: "git fetch skipped: the repo's config sets http.sslverify, which can change how git connects",
      },
    ] as const)('shows the error on the card and still loads the details when the fetch $name', async ({ error, shown }) => {
      const bad = await fx.repo('bad');
      const good = await fx.repo('good');
      runGitMock.mockImplementation(
        fakeGit({ failFetch: new Map([[bad, { ok: false, error: { ...error, args: FETCH } }]]) }),
      );

      const { events } = await fetchScan(true);

      expect(eventsOfType(events, 'repoError')).toEqual([]);
      const details = Object.fromEntries(eventsOfType(events, 'repoDetails').map((event) => [event.id, event.details]));
      expect(details[bad]).toMatchObject({
        fetchError: shown,
        head: { kind: 'branch', name: 'main' },
        remoteUrl: 'https://example.com/r.git',
        lastCommit: { subject: 'Initial' },
      });
      expect(details[good]).not.toHaveProperty('fetchError');
      expect(callsFor(bad).slice(1, 3)).toEqual([FETCH.join(' '), 'status --porcelain=v2 --branch']);
    });

    it("puts an ssh key failure's raw lines on the card instead of a fetch error (ADR-0037)", async () => {
      const bad = await fx.repo('bad');
      const stderr = 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n';
      runGitMock.mockImplementation(
        fakeGit({
          failFetch: new Map([
            [bad, { ok: false, error: { kind: 'exit', message: 'git exited with code 128', args: FETCH, stderr, exitCode: 128 } }],
          ]),
        }),
      );

      const { events } = await fetchScan(true);

      const [event] = eventsOfType(events, 'repoDetails');
      expect(event!.details).toMatchObject({
        fetchSshKeyFailure: {
          kind: 'SSH_KEY',
          stderrLines: ['git@github.com: Permission denied (publickey).', 'fatal: Could not read from remote repository.'],
        },
        head: { kind: 'branch', name: 'main' },
      });
      expect(event!.details).not.toHaveProperty('fetchError');
    });

    it('reports a scan error when the fetch finds git missing', async () => {
      const repo = await fx.repo('a');
      runGitMock.mockImplementation(
        fakeGit({
          failFetch: new Map([
            [repo, { ok: false, error: { kind: 'not_found', message: GIT_NOT_FOUND_MESSAGE, args: FETCH, stderr: '', exitCode: null } }],
          ]),
        }),
      );

      const { events } = await fetchScan(true);

      expect(eventsOfType(events, 'scanError')).toEqual([
        { type: 'scanError', code: 'GIT_NOT_FOUND', message: GIT_NOT_FOUND_MESSAGE },
      ]);
      expect(eventsOfType(events, 'repoDetails')).toEqual([]);
    });

    it('reports a repo error when reading the remote before the fetch fails', async () => {
      const repo = await fx.repo('a');
      const failRemote = fakeGit();
      runGitMock.mockImplementation(async (repoPath, args) =>
        args[0] === 'remote'
          ? { ok: false, error: { kind: 'exit', message: 'git exited with code 128', args, stderr: '', exitCode: 128 } }
          : failRemote(repoPath, args),
      );

      const { events } = await fetchScan(true);

      expect(eventsOfType(events, 'repoError')).toEqual([
        { type: 'repoError', scanId: eventsOfType(events, 'scanStarted')[0]!.scanId, id: repo, message: 'git remote failed: git exited with code 128' },
      ]);
      expect(fetchCalls()).toEqual([]);
    });
  });

  describe('host counts (ADR-0043)', () => {
    const OK: HostCountsResult = { kind: 'OK', issues: 2, pulls: 1 };

    /** Starts scans through the real scan IPC, so each test sees what the renderer is sent, and on which channel. */
    function app(getHostCounts: GetHostCounts, options: { concurrency?: number; isDestroyed?: () => boolean } = {}) {
      const { concurrency, isDestroyed = () => false } = options;
      let start!: (event: { sender: ScanEventTarget }) => void;
      const ipc = registerScanIpc({
        ipcMain: { on: (_channel, listener) => (start = listener) },
        getSettings: () => ({ roots: [fx.base], skipList: [], ignorePatterns: [] }),
        runScan: (req, emit, deps) => runScan(req, emit, { ...deps, ...(concurrency === undefined ? {} : { concurrency }) }),
        onScanResult: async () => undefined,
        getHostCounts,
      });
      const events: ScanEvent[] = [];
      const counts: HostCountsMessage[] = [];
      const sender: ScanEventTarget = {
        send: (channel, message) => {
          // Spelled out, so a renamed channel fails here.
          if (channel === 'scan:hostCounts') counts.push(message as HostCountsMessage);
          else events.push(message as ScanEvent);
        },
        isDestroyed,
      };
      const scanOnce = async () => {
        start({ sender });
        await ipc.idle();
      };
      return { events, counts, scan: scanOnce };
    }

    /** Lets every result that is ready go out before a test checks that none did. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

    it("requests each repo's counts after its details and tags the result with the scan, realpath and normalized remote", async () => {
      const hosted = await fx.repo('hosted');
      const none = await fx.repo('none');
      runGitMock.mockImplementation(
        fakeGit({ remotes: new Map([[hosted, 'git@GitHub.com:o/r.git']]), noRemote: new Set([none]) }),
      );
      const detailsSentFor: unknown[] = [];
      const getHostCounts = vi.fn<GetHostCounts>(async (remote) => {
        detailsSentFor.push(eventsOfType(t.events, 'repoDetails').some((e) => e.details.remoteUrl === remote));
        return remote === null ? { kind: 'UNSUPPORTED' } : OK;
      });
      const t = app(getHostCounts);

      await t.scan();
      await vi.waitFor(() => expect(t.counts).toHaveLength(2));

      const { scanId } = eventsOfType(t.events, 'scanStarted')[0]!;
      expect(scanId).toEqual(expect.any(Number));
      expect(t.counts).toHaveLength(2);
      expect(t.counts).toContainEqual({ scanId, realpath: hosted, remoteUrl: 'github.com/o/r', result: OK });
      expect(t.counts).toContainEqual({ scanId, realpath: none, remoteUrl: null, result: { kind: 'UNSUPPORTED' } });
      // `getHostCounts` can't parse the normalized form, so it gets the URL itself.
      expect(getHostCounts.mock.calls.map(([remote]) => remote)).toContain('git@GitHub.com:o/r.git');
      expect(detailsSentFor).toEqual([true, true]);
    });

    it('requests counts while the git pool is full', async () => {
      await fx.repo('a');
      await fx.repo('b');
      let countsRequested!: () => void;
      const requested = new Promise<void>((resolve) => (countsRequested = resolve));
      const git = fakeGit();
      let first: string | undefined;
      // The second repo fills the pool of 1 until the first repo's counts are
      // requested. Counts that needed a slot would never start.
      runGitMock.mockImplementation(async (repoPath, args) => {
        first ??= repoPath;
        if (repoPath !== first) await requested;
        return git(repoPath, args);
      });
      const t = app(
        async () => {
          countsRequested();
          return OK;
        },
        { concurrency: 1 },
      );

      await t.scan();

      expect(eventsOfType(t.events, 'repoDetails')).toHaveLength(2);
    });

    it('sends every repo and ends the scan when no count ever arrives', async () => {
      for (let i = 0; i < 12; i++) await fx.repo(`r${i}`);
      const getHostCounts = vi.fn<GetHostCounts>(() => new Promise(() => {}));
      const t = app(getHostCounts);

      await t.scan();

      expect(getHostCounts).toHaveBeenCalledTimes(12);
      expect(eventsOfType(t.events, 'repoDetails')).toHaveLength(12);
      expect(t.events.at(-1)).toEqual({ type: 'scanFinished' });
      expect(t.counts).toEqual([]);
    });

    it('sends a result that arrives after its scan ended, but not after a newer scan started', async () => {
      await fx.repo('a');
      const resolvers: ((result: HostCountsResult) => void)[] = [];
      const t = app(() => new Promise((resolve) => resolvers.push(resolve)));

      await t.scan();
      await t.scan();
      expect(resolvers).toHaveLength(2);
      resolvers[0]!({ kind: 'OK', issues: 99, pulls: 99 });
      await settle();
      expect(t.counts).toEqual([]);

      resolvers[1]!(OK);
      await settle();
      const [firstScan, secondScan] = eventsOfType(t.events, 'scanStarted');
      expect(secondScan!.scanId).not.toBe(firstScan!.scanId);
      expect(t.counts.map(({ scanId, result }) => ({ scanId, result }))).toEqual([
        { scanId: secondScan!.scanId, result: OK },
      ]);
    });

    it('requests every repo again on each Refresh or rescan', async () => {
      const a = await fx.repo('a');
      const b = await fx.repo('b');
      const getHostCounts = vi.fn<GetHostCounts>(async () => OK);
      const t = app(getHostCounts);

      await t.scan();
      await settle();
      expect(getHostCounts).toHaveBeenCalledTimes(2);
      await t.scan();
      await settle();

      expect(getHostCounts).toHaveBeenCalledTimes(4);
      expect(t.counts.slice(2).map((message) => message.realpath).sort()).toEqual([a, b]);
    });

    it('sends nothing for a repo whose result is OFF', async () => {
      const on = await fx.repo('on');
      const off = await fx.repo('off');
      runGitMock.mockImplementation(fakeGit({ remotes: new Map([[off, 'https://github.com/o/off.git']]) }));
      const t = app(async (remote) => (remote === 'https://github.com/o/off.git' ? { kind: 'OFF' } : OK));

      await t.scan();
      await settle();

      expect(t.counts.map((message) => message.realpath)).toEqual([on]);
    });

    it('reports a rejected request as UNAVAILABLE and still finishes the scan', async () => {
      await fx.repo('a');
      const t = app(async () => {
        throw new Error('boom');
      });

      await t.scan();
      await settle();

      expect(t.counts.map((message) => message.result)).toEqual([{ kind: 'UNAVAILABLE' }]);
      expect(eventsOfType(t.events, 'repoError')).toEqual([]);
      expect(t.events.at(-1)).toEqual({ type: 'scanFinished' });
    });

    it('requests nothing for a repo whose git details failed', async () => {
      const bad = await fx.repo('bad');
      runGitMock.mockImplementation(fakeGit({ failStatus: new Set([bad]) }));
      const getHostCounts = vi.fn<GetHostCounts>(async () => OK);

      await app(getHostCounts).scan();

      expect(getHostCounts).not.toHaveBeenCalled();
    });

    it('sends no result once the window is gone', async () => {
      await fx.repo('a');
      let resolveCounts!: (result: HostCountsResult) => void;
      let closed = false;
      const t = app(() => new Promise((resolve) => (resolveCounts = resolve)), { isDestroyed: () => closed });

      await t.scan();
      closed = true;
      resolveCounts(OK);
      await settle();

      expect(t.counts).toEqual([]);
    });
  });

  it('emits scanFinished even if the walk throws', async () => {
    const events: ScanEvent[] = [];
    const walk = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(runScan(request(['/x']), (event) => events.push(event), { walk })).rejects.toThrow('boom');
    expect(events.map((event) => event.type)).toEqual(['scanStarted', 'discoveryFinished', 'scanFinished']);
  });
});

describe('toDisplayPath', () => {
  it('shows the home folder as ~', () => {
    expect(toDisplayPath('/Users/me', '/Users/me')).toBe('~');
    expect(toDisplayPath('/Users/me/Coding/app', '/Users/me')).toBe('~/Coding/app');
    expect(toDisplayPath('/Users/meow/app', '/Users/me')).toBe('/Users/meow/app');
  });
});

describe('poolProbe', () => {
  it('holds each picked call until the given number are in flight, then lets them all finish', async () => {
    const answered: string[] = [];
    const probe = poolProbe(
      4,
      async (repoPath) => {
        answered.push(repoPath);
        return { ok: true, stdout: '' };
      },
      (repoPath) => repoPath !== 'free',
    );

    const held = [probe.run('a', ['status']), probe.run('b', ['status'])];
    // Two held calls are short of four, so only the unpicked call goes through.
    await probe.run('free', ['status']);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(answered).toEqual(['free']);

    await Promise.all([...held, probe.run('c', ['status']), probe.run('d', ['status'])]);
    expect(answered.sort()).toEqual(['a', 'b', 'c', 'd', 'free']);
    expect(probe.peak()).toBe(4);
  });

  it('counts only held calls toward the fill threshold', async () => {
    const answered: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const probe = poolProbe(
      2,
      async (repoPath) => {
        if (repoPath === 'free') await slow;
        answered.push(repoPath);
        return { ok: true, stdout: '' };
      },
      (repoPath) => repoPath !== 'free',
    );

    const free = probe.run('free', ['status']);
    const a = probe.run('a', ['status']);
    // Two calls are in flight, but only one is held, so the gate stays shut.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(answered).toEqual([]);

    await Promise.all([a, probe.run('b', ['status'])]);
    expect(answered.sort()).toEqual(['a', 'b']);
    // The gate stays open once the pool fills.
    await probe.run('c', ['status']);
    release();
    await free;
    expect(probe.peak()).toBe(3);
  });
});

describe('DEFAULT_CONCURRENCY', () => {
  it('is an integer from 4 to 8 inclusive (ADR-0054 clause 2)', () => {
    expect(Number.isInteger(DEFAULT_CONCURRENCY)).toBe(true);
    expect(DEFAULT_CONCURRENCY).toBeGreaterThanOrEqual(4);
    expect(DEFAULT_CONCURRENCY).toBeLessThanOrEqual(8);
  });
});

describe('createPool', () => {
  it('starts queued jobs as slots free up and reports each outcome on its own', async () => {
    const pool = createPool(2);
    let inFlight = 0;
    let peak = 0;
    const job = (value: number, fail = false) => async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      if (fail) throw new Error(`job ${value} failed`);
      return value;
    };

    const results = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => pool.run(job(n, n === 2))));

    expect(peak).toBe(2);
    expect(results.map((r) => (r.status === 'fulfilled' ? r.value : (r.reason as Error).message))).toEqual([
      1,
      'job 2 failed',
      3,
      4,
      5,
    ]);
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects a concurrency of %s', (concurrency) => {
    expect(() => createPool(concurrency)).toThrow(RangeError);
  });

  it('frees the slot when a job throws before returning a promise', async () => {
    const pool = createPool(1);
    const failing = pool.run(() => {
      throw new Error('sync');
    });
    await expect(failing).rejects.toThrow('sync');
    await expect(pool.run(async () => 'next')).resolves.toBe('next');
  });
});

describe('plugin card views at launch and on Refresh (ADR-0047 clauses 13 and 14)', () => {
  const PLUGIN = '/plugins/one';
  const OTHER = '/plugins/two';
  const DESCRIBE: PluginDescribe = {
    contributions: [
      { kind: 'repo.card', id: 'card-a', view: 'summary' },
      // A second card on the same view still gives one call per repo.
      { kind: 'repo.card', id: 'card-b', view: 'summary' },
      { kind: 'repo.card', id: 'card-c', view: 'health' },
      // Neither a card with no view nor a page view is called during a scan.
      { kind: 'repo.card', id: 'card-d' },
      { kind: 'repo.page', id: 'page', view: 'detail' },
    ],
  };
  const STATUS: PluginRunResult<PluginStatus> = { ok: true, value: { protocolVersion: 0, primitives: [] } };

  const record = (pluginPath: string, enabled = true): PluginRecord => ({
    path: pluginPath,
    kind: 'executable',
    enabled,
    approvedHashes: { command: 'abc' },
  });

  type RunPlugin = ScanPlugins['runner']['runPlugin'];

  interface AppOptions {
    plugins?: PluginRecord[];
    /** What `latestDescribe` returns for each plugin path. Every path gets DESCRIBE when left out. */
    describes?: Record<string, PluginDescribe | null>;
    runPlugin?: RunPlugin;
    ensureShellEnv?: () => Promise<unknown>;
    concurrency?: number;
    roots?: string[];
    isDestroyed?: () => boolean;
    /** Makes a scan fail: its settings read throws, or its walk throws. */
    failScan?: () => 'settings' | 'scan' | null;
  }

  /** Starts scans through the real scan IPC, so each test sees what the renderer is sent, and on which channel. */
  function app(options: AppOptions = {}) {
    const { concurrency, isDestroyed = () => false } = options;
    const runPlugin = vi.fn<RunPlugin>(
      options.runPlugin ?? (async (req) => (req.verb === 'describe' ? { ok: true, value: DESCRIBE } : STATUS)),
    );
    const latestDescribe = vi.fn((pluginPath: string) =>
      options.describes === undefined ? DESCRIBE : (options.describes[pluginPath] ?? null),
    );
    const ensureShellEnv = vi.fn(options.ensureShellEnv ?? (async () => ({})));
    let start!: (event: { sender: ScanEventTarget }) => void;
    const ipc = registerScanIpc({
      ipcMain: { on: (_channel, listener) => (start = listener) },
      getSettings: () => {
        if (options.failScan?.() === 'settings') throw new Error('settings unreadable');
        return { roots: options.roots ?? [fx.base], skipList: [], ignorePatterns: [] };
      },
      runScan: (req, emit, deps) =>
        runScan(
          req,
          emit,
          options.failScan?.() === 'scan'
            ? {
                ...deps,
                walk: async () => {
                  throw new Error('walk failed');
                },
              }
            : deps,
        ),
      ...(concurrency === undefined ? {} : { pool: createPool(concurrency) }),
      onScanResult: async () => undefined,
      plugins: { listPlugins: () => options.plugins ?? [record(PLUGIN)], runner: { runPlugin, latestDescribe }, ensureShellEnv },
    });
    const events: ScanEvent[] = [];
    const cards: PluginCardResult[] = [];
    // Every message in the order sent, to check where card results fall.
    const log: string[] = [];
    const sender: ScanEventTarget = {
      send: (channel, message) => {
        // Spelled out, so a renamed channel fails here.
        if (channel === 'plugins:cardResult') {
          cards.push(message as PluginCardResult);
          log.push('card');
        } else {
          events.push(message as ScanEvent);
          log.push((message as ScanEvent).type);
        }
      },
      isDestroyed,
    };
    const scanOnce = async () => {
      start({ sender });
      await ipc.idle();
    };
    const statusCalls = () =>
      runPlugin.mock.calls.map(([req]) => req).filter((req) => req.verb === 'status');
    return { ipc, sender, events, cards, log, scan: scanOnce, start: () => start({ sender }), runPlugin, latestDescribe, ensureShellEnv, statusCalls };
  }

  const callKeys = (calls: { pluginPath: string; viewId?: string; repoRealpath?: string }[]) =>
    calls.map(({ pluginPath, viewId, repoRealpath }) => `${pluginPath} ${viewId} ${repoRealpath}`).sort();

  it('calls each repo.card view once per repo with the realpath as the repo, under a symlinked root too', async () => {
    const a = await fx.repo('real/a');
    const b = await fx.repo('real/b');
    const link = await fx.link('link', fx.abs('real'));
    const t = app({ roots: [link] });

    await t.scan();

    expect(callKeys(t.statusCalls())).toEqual(
      callKeys([
        { pluginPath: PLUGIN, viewId: 'summary', repoRealpath: a },
        { pluginPath: PLUGIN, viewId: 'health', repoRealpath: a },
        { pluginPath: PLUGIN, viewId: 'summary', repoRealpath: b },
        { pluginPath: PLUGIN, viewId: 'health', repoRealpath: b },
      ]),
    );
    // The card shows the path through the link, but the runner gets the realpath.
    expect(eventsOfType(t.events, 'repoFound').map((event) => event.path).sort()).toEqual([
      `${link}/a`,
      `${link}/b`,
    ]);
  });

  it('sends each result tagged with the scan id, plugin path, view id and repo realpath', async () => {
    const a = await fx.repo('a');
    const failed: PluginRunResult<PluginStatus> = { ok: false, kind: 'EXIT', message: 'The plugin exited with code 1.', stderr: 'x' };
    const t = app({
      runPlugin: async (req) => (req.verb === 'status' && req.viewId === 'health' ? failed : STATUS),
    });

    await t.scan();

    const { scanId } = eventsOfType(t.events, 'scanStarted')[0]!;
    expect(scanId).toEqual(expect.any(Number));
    expect(t.cards).toHaveLength(2);
    expect(t.cards).toContainEqual({ scanId, pluginPath: PLUGIN, viewId: 'summary', repoRealpath: a, result: STATUS });
    expect(t.cards).toContainEqual({ scanId, pluginPath: PLUGIN, viewId: 'health', repoRealpath: a, result: failed });
    // Every result goes out before the scan ends.
    expect(t.log.at(-1)).toBe('scanFinished');
  });

  it('calls a view only for repos its when rule matches', async () => {
    const flows = await fx.repo('flows');
    await writeFile(`${flows}/.flows.yaml`, '');
    await fx.repo('plain');
    const t = app({
      describes: {
        [PLUGIN]: {
          contributions: [
            { kind: 'repo.card', id: 'card', view: 'flows', when: { files: ['.flows.yaml'] } },
            // Another card on the same view, with a rule no repo matches.
            { kind: 'repo.card', id: 'card-2', view: 'flows', when: { files: ['nothing.here'] } },
          ],
        },
      },
    });

    await t.scan();

    expect(callKeys(t.statusCalls())).toEqual([`${PLUGIN} flows ${flows}`]);
  });

  it('calls a submodule but not a linked worktree grouped under its main repo', async () => {
    const main = await fx.repo('main');
    const worktree = await fx.repo('a-worktree', 'file');
    const submodule = await fx.repo('main/sub', 'file');
    runGitMock.mockImplementation(fakeGit({ linked: new Map([[worktree, main]]) }));
    const t = app({
      describes: { [PLUGIN]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] } },
    });

    await t.scan();

    expect(eventsOfType(t.events, 'repoGrouped')).toHaveLength(1);
    expect(t.statusCalls().map((req) => (req as { repoRealpath: string }).repoRealpath).sort()).toEqual([main, submodule]);
  });

  it('never has more git and plugin jobs in flight together than the pool limit', async () => {
    for (const name of ['a', 'b', 'c', 'd']) await fx.repo(name);
    const limit = 3;
    let inFlight = 0;
    let peak = 0;
    let gitInFlight = 0;
    let pluginInFlight = 0;
    let overlapped = false;
    const track = async <T>(kind: 'git' | 'plugin', work: () => Promise<T>): Promise<T> => {
      inFlight++;
      if (kind === 'git') gitInFlight++;
      else pluginInFlight++;
      peak = Math.max(peak, inFlight);
      overlapped ||= gitInFlight > 0 && pluginInFlight > 0;
      try {
        return await work();
      } finally {
        inFlight--;
        if (kind === 'git') gitInFlight--;
        else pluginInFlight--;
      }
    };
    const git = fakeGit({ delayMs: 2 });
    runGitMock.mockImplementation((repoPath, args) => track('git', () => git(repoPath, args)));
    const t = app({
      concurrency: limit,
      runPlugin: (req) =>
        track('plugin', async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return req.verb === 'describe' ? { ok: true, value: DESCRIBE } : STATUS;
        }),
    });

    await t.scan();

    expect(t.statusCalls()).toHaveLength(8);
    // Both kinds ran at once, so the limit held across them, not per kind.
    expect(overlapped).toBe(true);
    expect(peak).toBeLessThanOrEqual(limit);
  });

  it(`fills but never passes the default limit of ${DEFAULT_CONCURRENCY} with git and plugin jobs together (ADR-0054 clause 4)`, async () => {
    for (let i = 0; i < 20; i++) await fx.repo(`r${i}`);
    const git = fakeGit({ delayMs: 2 });
    // Plugin calls go through the same probe under a marker argument, so the
    // probe counts git and plugin jobs in one total. Each plugin call lasts
    // long enough that, outside the pool, all 20 would be in flight at once.
    const PLUGIN_JOB = '<plugin>';
    const probe = poolProbe(DEFAULT_CONCURRENCY, async (repoPath, args) => {
      if (args[0] !== PLUGIN_JOB) return git(repoPath, args);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { ok: true, stdout: '' };
    });
    runGitMock.mockImplementation(probe.run);
    const t = app({
      describes: { [PLUGIN]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] } },
      runPlugin: async (req) => {
        await probe.run(req.pluginPath, [PLUGIN_JOB, req.verb]);
        return req.verb === 'describe' ? { ok: true, value: DESCRIBE } : STATUS;
      },
    });

    await t.scan();

    expect(t.statusCalls()).toHaveLength(20);
    expect(eventsOfType(t.events, 'repoDetails')).toHaveLength(20);
    expect(probe.peak()).toBe(DEFAULT_CONCURRENCY);
  });

  describe('approval card calls (ADR-0059)', () => {
    const SUMMARY_ONLY: PluginDescribe = { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] };

    it(`keep git jobs and approval card calls together within ${DEFAULT_CONCURRENCY} while a scan and approval calls overlap`, async () => {
      for (let i = 0; i < 20; i++) await fx.repo(`r${i}`);
      const git = fakeGit({ delayMs: 2 });
      const PLUGIN_JOB = '<plugin>';
      let gitInFlight = 0;
      let pluginInFlight = 0;
      let overlapped = false;
      const probe = poolProbe(DEFAULT_CONCURRENCY, async (repoPath, args) => {
        const plugin = args[0] === PLUGIN_JOB;
        if (plugin) pluginInFlight++;
        else gitInFlight++;
        overlapped ||= gitInFlight > 0 && pluginInFlight > 0;
        try {
          if (!plugin) return await git(repoPath, args);
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { ok: true, stdout: '' };
        } finally {
          if (plugin) pluginInFlight--;
          else gitInFlight--;
        }
      });
      runGitMock.mockImplementation(probe.run);
      // No plugin is enabled when the scans start, as before an approval.
      const t = app({ plugins: [] });
      await t.scan();
      const finished = t.ipc.lastFinished()!;
      expect(finished.repos).toHaveLength(20);
      const runPlugin = vi.fn<RunPlugin>(async (req) => {
        await probe.run(req.pluginPath, [PLUGIN_JOB]);
        return STATUS;
      });

      // A Refresh and the approval calls run at once, in the scan IPC's one pool.
      t.start();
      const approval = runCardViewsForPlugin(PLUGIN, SUMMARY_ONLY, finished.repos, t.ipc.pool, finished.scanId, {
        runner: { runPlugin },
        protocolVersion: 0,
        send: finished.sendCardResult,
      });
      await Promise.all([approval, t.ipc.idle()]);

      expect(runPlugin).toHaveBeenCalledTimes(20);
      expect(t.cards).toHaveLength(20);
      expect(eventsOfType(t.events, 'repoDetails')).toHaveLength(40);
      expect(overlapped).toBe(true);
      expect(probe.peak()).toBe(DEFAULT_CONCURRENCY);
    });

    it('keep the last finished scan\'s id, its repos without grouped worktrees and their top-folder names, and send to its window', async () => {
      const main = await fx.repo('main');
      await writeFile(`${main}/.flows.yaml`, '');
      const worktree = await fx.repo('a-worktree', 'file');
      const submodule = await fx.repo('main/sub', 'file');
      runGitMock.mockImplementation(fakeGit({ linked: new Map([[worktree, main]]) }));
      let closed = false;
      const t = app({ plugins: [], isDestroyed: () => closed });
      expect(t.ipc.lastFinished()).toBeNull();

      await t.scan();

      const finished = t.ipc.lastFinished()!;
      expect(finished.scanId).toBe(eventsOfType(t.events, 'scanStarted')[0]!.scanId);
      expect([...finished.repos].sort((a, b) => a.realpath.localeCompare(b.realpath))).toEqual(
        [
          { realpath: main, topLevelNames: expect.arrayContaining(['.flows.yaml']) },
          { realpath: submodule, topLevelNames: expect.any(Array) },
        ].sort((a, b) => a.realpath.localeCompare(b.realpath)),
      );
      const message: PluginCardResult = { scanId: finished.scanId, pluginPath: PLUGIN, viewId: 'summary', repoRealpath: main, result: STATUS };
      finished.sendCardResult(message);
      closed = true;
      finished.sendCardResult(message);
      expect(t.cards).toEqual([message]);
    });

    it('replace the last finished scan only when the next scan returns', async () => {
      await fx.repo('a');
      const t = app({ plugins: [] });
      await t.scan();
      const first = t.ipc.lastFinished()!;
      t.start();
      expect(t.ipc.lastFinished()).toBe(first);
      await t.ipc.idle();
      expect(t.ipc.lastFinished()!.scanId).toBeGreaterThan(first.scanId);
    });

    it.each(['settings', 'scan'] as const)('keep the previous finished scan when the next scan fails on %s', async (failure) => {
      await fx.repo('a');
      let fail: 'settings' | 'scan' | null = null;
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const t = app({ plugins: [], failScan: () => fail });
        await t.scan();
        const first = t.ipc.lastFinished()!;
        expect(first.repos).toHaveLength(1);

        fail = failure;
        await t.scan();
        expect(errors).toHaveBeenCalled();
        expect(t.ipc.lastFinished()).toBe(first);

        // A scan that works again still replaces it.
        fail = null;
        await t.scan();
        expect(t.ipc.lastFinished()!.scanId).toBeGreaterThan(first.scanId);
      } finally {
        errors.mockRestore();
      }
    });
  });

  describe('job calls run in their own pool (ADR-0057 clause 3)', () => {
    type RunJobCall = NonNullable<Parameters<typeof createJobPool>[0]>;
    const jobRecord: PluginRecord = { ...record(PLUGIN), protocolVersion: 1 };
    const jobContext: JobCallContext = { store: { updatePlugin: vi.fn() }, describe: null };
    const ACK: PluginRunResult = { ok: true, value: { protocolVersion: 1 } };

    /** Resolves once `check` returns true, letting I/O run between checks. */
    const until = async (check: () => boolean): Promise<void> => {
      const deadline = Date.now() + 5000;
      while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out waiting');
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    it('starts a job call while every git pool slot is held', async () => {
      for (let i = 0; i < DEFAULT_CONCURRENCY + 3; i++) await fx.repo(`r${i}`);
      let gitInFlight = 0;
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const git = fakeGit();
      runGitMock.mockImplementation(async (repoPath, args) => {
        gitInFlight++;
        try {
          await held;
          return await git(repoPath, args);
        } finally {
          gitInFlight--;
        }
      });
      const t = app();
      const scanned = t.scan();
      await until(() => gitInFlight === DEFAULT_CONCURRENCY);

      const run = vi.fn<RunJobCall>(async () => ACK as never);
      const result = createJobPool(run).submitJobCall(jobRecord, { verb: 'events', jobId: 'job-1', after: 0 }, jobContext);
      await expect(result).resolves.toEqual(ACK);
      expect(run).toHaveBeenCalledTimes(1);
      // The git pool was still full the whole time.
      expect(gitInFlight).toBe(DEFAULT_CONCURRENCY);

      release();
      await scanned;
      expect(eventsOfType(t.events, 'repoDetails')).toHaveLength(DEFAULT_CONCURRENCY + 3);
    });

    it(`keeps git plus launch and Refresh plugin jobs within ${DEFAULT_CONCURRENCY} while JOB_CALL_LIMIT job calls run`, async () => {
      for (let i = 0; i < 20; i++) await fx.repo(`r${i}`);
      let jobsInFlight = 0;
      let jobPeak = 0;
      let finishJobs!: () => void;
      const jobsHeld = new Promise<void>((resolve) => (finishJobs = resolve));
      const run = vi.fn<RunJobCall>(async () => {
        jobsInFlight++;
        jobPeak = Math.max(jobPeak, jobsInFlight);
        await jobsHeld;
        jobsInFlight--;
        return ACK as never;
      });
      const jobs = createJobPool(run);
      const jobResults = Array.from({ length: JOB_CALL_LIMIT + 2 }, (_, i) =>
        jobs.submitJobCall(jobRecord, { verb: 'events', jobId: `job-${i}`, after: 0 }, jobContext),
      );
      await until(() => jobsInFlight === JOB_CALL_LIMIT);

      // As in the ADR-0054 clause 4 case above: git and plugin calls share
      // one probe, so its peak counts both kinds together.
      const git = fakeGit({ delayMs: 2 });
      const PLUGIN_JOB = '<plugin>';
      let sawJobsRunning = false;
      const probe = poolProbe(DEFAULT_CONCURRENCY, async (repoPath, args) => {
        sawJobsRunning ||= jobsInFlight === JOB_CALL_LIMIT;
        if (args[0] !== PLUGIN_JOB) return git(repoPath, args);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { ok: true, stdout: '' };
      });
      runGitMock.mockImplementation(probe.run);
      const t = app({
        describes: { [PLUGIN]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] } },
        runPlugin: async (req) => {
          await probe.run(req.pluginPath, [PLUGIN_JOB, req.verb]);
          return req.verb === 'describe' ? { ok: true, value: DESCRIBE } : STATUS;
        },
      });

      await t.scan();

      expect(t.statusCalls()).toHaveLength(20);
      expect(sawJobsRunning).toBe(true);
      expect(probe.peak()).toBe(DEFAULT_CONCURRENCY);
      finishJobs();
      await expect(Promise.all(jobResults)).resolves.toHaveLength(JOB_CALL_LIMIT + 2);
      expect(jobPeak).toBe(JOB_CALL_LIMIT);
    });
  });

  it('never calls a statusOnRefresh: false view, at launch or on Refresh', async () => {
    const a = await fx.repo('a');
    const t = app({
      describes: {
        [PLUGIN]: {
          contributions: [
            { kind: 'repo.card', id: 'slow', view: 'slow', statusOnRefresh: false },
            { kind: 'repo.card', id: 'fast', view: 'fast', statusOnRefresh: true },
          ],
        },
      },
    });

    await t.scan();
    await t.scan();

    expect(callKeys(t.statusCalls())).toEqual([`${PLUGIN} fast ${a}`, `${PLUGIN} fast ${a}`]);
    expect(t.cards.map((card) => card.viewId)).toEqual(['fast', 'fast']);
  });

  it.each([
    { name: 'makes no plugin call', poll: false, laterCalls: 0 },
    // A stand-in for a timer started during the scan, to show the fake clock reaches one.
    { name: 'catches a timer-based poll', poll: true, laterCalls: 60 },
  ])('$name in the hour after launch without a Refresh', async ({ poll, laterCalls }) => {
    const a = await fx.repo('a');
    // Installed before the scan, so any timer the scan starts runs on the fake clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
    try {
      let runPlugin!: RunPlugin;
      const t = app({
        ensureShellEnv: async () => {
          if (poll) setInterval(() => void runPlugin({ pluginPath: PLUGIN, verb: 'status', viewId: 'summary', repoRealpath: a }), 60_000);
          return {};
        },
      });
      runPlugin = t.runPlugin;
      await t.scan();
      expect(t.statusCalls()).toHaveLength(2);
      t.runPlugin.mockClear();
      t.ensureShellEnv.mockClear();

      await vi.advanceTimersByTimeAsync(3_600_000);

      expect(t.runPlugin).toHaveBeenCalledTimes(laterCalls);
      expect(t.ensureShellEnv).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it.each([
    { name: 'a .git-file repo fails the worktree check at rev-parse', kind: 'file', fail: 'failRevParse' },
    { name: 'a .git-file repo fails the worktree check at worktree list', kind: 'file', fail: 'failWorktree' },
    { name: 'a repo fails git status', kind: 'dir', fail: 'failStatus' },
    { name: 'a .git-file repo is not a linked worktree', kind: 'file', fail: null },
  ] as const)('still calls the card views of a repo that keeps its card when $name', async ({ kind, fail }) => {
    const repo = await fx.repo('repo', kind);
    const other = await fx.repo('other');
    runGitMock.mockImplementation(
      fakeGit(fail === null ? {} : { linked: new Map([[repo, other]]), [fail]: new Set([repo]) }),
    );
    const t = app({
      describes: { [PLUGIN]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] } },
    });

    await t.scan();

    expect(eventsOfType(t.events, 'repoError').map((event) => event.id)).toEqual(fail === null ? [] : [repo]);
    expect(callKeys(t.statusCalls())).toEqual(callKeys([repo, other].map((r) => ({ pluginPath: PLUGIN, viewId: 'summary', repoRealpath: r }))));
    expect(t.log.at(-1)).toBe('scanFinished');
  });

  it.each([
    ['no plugin is stored', []],
    ['the only stored plugin is disabled', [record(PLUGIN, false)]],
  ])('touches neither the runner nor the shell environment and sends no plugin event when %s', async (_case, plugins) => {
    await fx.repo('a');
    const t = app({ plugins });

    await t.scan();
    await t.scan();

    expect(t.runPlugin).not.toHaveBeenCalled();
    expect(t.latestDescribe).not.toHaveBeenCalled();
    expect(t.ensureShellEnv).not.toHaveBeenCalled();
    expect(t.cards).toEqual([]);
    expect(eventsOfType(t.events, 'repoDetails')).toHaveLength(2);
  });

  it('calls only the enabled plugin when another is disabled', async () => {
    const a = await fx.repo('a');
    const t = app({
      plugins: [record(PLUGIN), record(OTHER, false)],
      describes: {
        [PLUGIN]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] },
        [OTHER]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] },
      },
    });

    await t.scan();

    expect(callKeys(t.statusCalls())).toEqual([`${PLUGIN} summary ${a}`]);
  });

  it('starts neither the shell nor the runner when the scan finds no repo', async () => {
    const t = app();

    await t.scan();

    expect(t.ensureShellEnv).not.toHaveBeenCalled();
    expect(t.runPlugin).not.toHaveBeenCalled();
  });

  it('waits for the login shell environment before the first plugin call', async () => {
    await fx.repo('a');
    let shellReady!: () => void;
    const ready = new Promise<void>((resolve) => (shellReady = resolve));
    const t = app({ ensureShellEnv: () => ready });

    const scanned = t.scan();
    await vi.waitFor(() => expect(t.ensureShellEnv).toHaveBeenCalled());
    await vi.waitFor(() => expect(eventsOfType(t.events, 'repoDetails')).toHaveLength(1));
    expect(t.runPlugin).not.toHaveBeenCalled();

    shellReady();
    await scanned;
    expect(t.statusCalls()).toHaveLength(2);
  });

  it('still calls the plugins when reading the shell environment fails', async () => {
    await fx.repo('a');
    const t = app({ ensureShellEnv: async () => Promise.reject(new Error('no shell')) });

    await t.scan();

    expect(t.statusCalls()).toHaveLength(2);
  });

  it('runs describe once per scan in the pool when this session has none, then uses it', async () => {
    const a = await fx.repo('a');
    const b = await fx.repo('b');
    const t = app({ describes: {}, concurrency: 1 });

    await t.scan();

    const verbs = t.runPlugin.mock.calls.map(([req]) => req.verb);
    expect(verbs[0]).toBe('describe');
    expect(verbs.filter((verb) => verb === 'describe')).toHaveLength(1);
    expect(callKeys(t.statusCalls())).toEqual(
      callKeys(['summary', 'health'].flatMap((viewId) => [a, b].map((repoRealpath) => ({ pluginPath: PLUGIN, viewId, repoRealpath })))),
    );
  });

  it('calls no view of a plugin whose describe fails, and still calls the others', async () => {
    const a = await fx.repo('a');
    const t = app({
      plugins: [record(PLUGIN), record(OTHER)],
      describes: { [OTHER]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] } },
      runPlugin: async (req) =>
        req.verb === 'describe' ? { ok: false, kind: 'NEEDS_REVIEW', message: 'changed', stderr: '' } : STATUS,
    });

    await t.scan();

    expect(callKeys(t.statusCalls())).toEqual([`${OTHER} summary ${a}`]);
    expect(t.cards.map((card) => card.pluginPath)).toEqual([OTHER]);
    expect(t.log.at(-1)).toBe('scanFinished');
  });

  it('treats a describe call that rejects as a failed describe', async () => {
    await fx.repo('a');
    const t = app({
      describes: {},
      runPlugin: async (req) => {
        if (req.verb === 'describe') throw new Error('boom');
        return STATUS;
      },
    });

    await t.scan();

    expect(t.statusCalls()).toEqual([]);
    expect(t.log.at(-1)).toBe('scanFinished');
  });

  it('sends an error result when a status call rejects, and still ends the scan', async () => {
    const a = await fx.repo('a');
    const t = app({
      describes: { [PLUGIN]: { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] } },
      runPlugin: async () => {
        throw new Error('boom');
      },
    });

    await t.scan();

    expect(t.cards).toEqual([
      {
        scanId: expect.any(Number),
        pluginPath: PLUGIN,
        viewId: 'summary',
        repoRealpath: a,
        result: { ok: false, kind: 'SPAWN', message: 'The plugin call failed: boom', stderr: '' },
      },
    ]);
    expect(t.log.at(-1)).toBe('scanFinished');
  });

  it('sends no result once the window is gone', async () => {
    await fx.repo('a');
    const t = app({ isDestroyed: () => true });

    await t.scan();

    expect(t.statusCalls()).toHaveLength(2);
    expect(t.cards).toEqual([]);
  });
});

describe('timer-driven job polling (ADR-0057 clause 7)', () => {
  const V1 = '/plugins/v1';
  const OFF = '/plugins/off';
  const plugins: PluginRecord[] = [
    { path: V1, kind: 'executable', enabled: true, approvedHashes: { command: 'abc' }, protocolVersion: 1 },
    { path: OFF, kind: 'executable', enabled: false, approvedHashes: { command: 'abc' }, protocolVersion: 1 },
  ];
  const job = (jobId: string, state: JobState, pluginPath = V1): JobRecord => ({
    pluginPath,
    jobId,
    actionId: 'act',
    input: {},
    repo: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    state,
    history: { entries: [], dropped: 0 },
    lastOpenedAt: null,
  });
  let userDataDir: string;

  beforeEach(async () => {
    userDataDir = await mkdtemp(path.join(os.tmpdir(), 'job-poll-'));
  });

  afterEach(async () => {
    vi.clearAllTimers();
    vi.useRealTimers();
    await rm(userDataDir, { recursive: true, force: true });
  });

  async function startPoller(records: JobRecord[]) {
    await writeFile(path.join(userDataDir, 'jobs.json'), JSON.stringify(records));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    // Stands in for the runner's job call, which spawns the plugin.
    const spawn = vi.fn<NonNullable<Parameters<typeof createJobPool>[0]>>(async () => ({ ok: true, value: [] }) as never);
    const poller = new JobPoller({
      jobPool: createJobPool(spawn),
      jobStore: createJobStore({ userDataDir }),
      plugins: { getStore: () => ({ get: () => ({ ...defaultSettings('/nonexistent-home'), plugins }), updatePlugin: vi.fn() }),
        resolveDescribe: () => ({ ok: false, kind: 'STALE', message: 'No describe this session.' }),
      },
      onUpdate: () => undefined,
    });
    await poller.start();
    return spawn;
  }

  it.each([
    { name: 'spawns no plugin with only done, waiting and disabled-plugin jobs', running: false },
    // Shows the fake clock and file reads do reach a poll when one is due.
    { name: 'spawns for a running job of an enabled version 1 plugin', running: true },
  ])('$name in the 60 s after launch', async ({ running }) => {
    const records = [job('done', 'done'), job('waiting', 'waiting'), job('off', 'running', OFF), job('off-c', 'cancelling', OFF)];
    const spawn = await startPoller(running ? [...records, job('live', 'running')] : records);

    await vi.advanceTimersByTimeAsync(60_000);
    // Let the poller's file reads, which the fake clock doesn't wait for, finish.
    for (let i = 0; i < 200; i++) await new Promise((resolve) => setImmediate(resolve));

    if (running) expect(spawn.mock.calls.map(([, call]) => call)).toContainEqual({ verb: 'events', jobId: 'live', after: 0 });
    else {
      expect(spawn).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});

describe('runCardViewsForPlugin', () => {
  const PLUGIN = '/plugins/one';
  const FLOWS = '/code/flows';
  const PLAIN = '/code/plain';
  const REPOS = [
    { realpath: FLOWS, topLevelNames: ['.git', '.flows.yaml'] },
    { realpath: PLAIN, topLevelNames: ['.git'] },
  ];
  const DESCRIBE: PluginDescribe = {
    contributions: [
      { kind: 'repo.card', id: 'flows', view: 'flows', when: { files: ['.flows.yaml'] } },
      { kind: 'repo.card', id: 'lazy', view: 'lazy', statusOnRefresh: false },
    ],
  };
  const STATUS: PluginRunResult<PluginStatus> = { ok: true, value: { protocolVersion: 0, primitives: [] } };
  type RunPlugin = ScanPlugins['runner']['runPlugin'];

  it('calls only views whose when rule matches each repo, never a statusOnRefresh: false view, and sends each result with the scan id', async () => {
    const runPlugin = vi.fn<RunPlugin>(async () => STATUS);
    const send = vi.fn();
    await runCardViewsForPlugin(PLUGIN, DESCRIBE, REPOS, createPool(2), 7, { runner: { runPlugin }, protocolVersion: 0, send });
    expect(runPlugin.mock.calls).toEqual([[{ pluginPath: PLUGIN, verb: 'status', viewId: 'flows', repoRealpath: FLOWS }]]);
    expect(send.mock.calls).toEqual([[{ scanId: 7, pluginPath: PLUGIN, viewId: 'flows', repoRealpath: FLOWS, result: STATUS }]]);
  });

  it('sends a SPAWN error result for a call that rejects', async () => {
    const send = vi.fn();
    const runPlugin = vi.fn<RunPlugin>(async () => Promise.reject(new Error('boom')));
    await runCardViewsForPlugin(PLUGIN, DESCRIBE, REPOS, createPool(2), 1, { runner: { runPlugin }, protocolVersion: 0, send });
    expect(send.mock.calls).toEqual([
      [
        {
          scanId: 1,
          pluginPath: PLUGIN,
          viewId: 'flows',
          repoRealpath: FLOWS,
          result: { ok: false, kind: 'SPAWN', message: 'The plugin call failed: boom', stderr: '' },
        },
      ],
    ]);
  });

  describe('open decisions and keepResult', () => {
    const v1Status: PluginRunResult<PluginStatus> = {
      ok: true,
      value: {
        protocolVersion: 1,
        primitives: [],
        openDecisions: [{ jobId: 'job-1', decision: { type: 'decision', id: 'd1', title: 'Pick', options: [{ id: 'a', label: 'A' }] } }],
      } as unknown as PluginStatus,
    };
    const targets = (listJobs: () => Promise<JobRecord[]>) => ({
      jobStore: { listJobs: vi.fn(listJobs) },
      jobPoller: { setOpenDecision: vi.fn(() => true) },
      pushJobUpdate: vi.fn(),
    });

    it('reads the open decisions of a kept result', async () => {
      const send = vi.fn();
      const openDecisions = targets(async () => []);
      await runCardViewsForPlugin(PLUGIN, DESCRIBE, REPOS, createPool(2), 1, {
        runner: { runPlugin: async () => v1Status },
        protocolVersion: 1,
        send,
        openDecisions,
        keepResult: () => true,
      });
      expect(send).toHaveBeenCalledOnce();
      expect(openDecisions.jobStore.listJobs).toHaveBeenCalledOnce();
    });

    it('neither sends nor reads a result that keepResult refuses', async () => {
      const send = vi.fn();
      const openDecisions = targets(async () => []);
      await runCardViewsForPlugin(PLUGIN, DESCRIBE, REPOS, createPool(2), 1, {
        runner: { runPlugin: async () => v1Status },
        protocolVersion: 1,
        send,
        openDecisions,
        keepResult: () => false,
      });
      expect(send).not.toHaveBeenCalled();
      expect(openDecisions.jobStore.listJobs).not.toHaveBeenCalled();
    });

    it('logs and still resolves when jobs.json cannot be read', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const send = vi.fn();
      await runCardViewsForPlugin(PLUGIN, DESCRIBE, REPOS, createPool(2), 1, {
        runner: { runPlugin: async () => v1Status },
        protocolVersion: 1,
        send,
        openDecisions: targets(async () => Promise.reject(new Error('EACCES'))),
      });
      expect(send).toHaveBeenCalledOnce();
      expect(error).toHaveBeenCalledWith('Could not recover open job decisions from a card result', expect.any(Error));
      error.mockRestore();
    });
  });
});

describe('refreshCardViews', () => {
  it('groups the repo.card views a scan calls, leaving out statusOnRefresh: false and cards with no view', () => {
    const views = refreshCardViews({
      contributions: [
        { kind: 'repo.card', id: 'a', view: 'one' },
        { kind: 'repo.card', id: 'b', view: 'one', when: { files: ['x'] } },
        { kind: 'repo.card', id: 'c', view: 'two', statusOnRefresh: false },
        { kind: 'repo.card', id: 'd' },
        { kind: 'nav.page', id: 'e', view: 'three' },
      ],
    });
    expect([...views.keys()]).toEqual(['one']);
    expect(views.get('one')!.map((contribution) => contribution.id)).toEqual(['a', 'b']);
  });
});
