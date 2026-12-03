import { rm, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, type Fixture } from '../../../../test/main/scan/fixtures';
import type { HostCountsMessage, HostCountsResult, ScanEvent } from '../../../shared/types';
import { FETCH_TIMEOUT_MESSAGE, GIT_NOT_FOUND_MESSAGE, runGit, type GitResult } from '../../git/runGit';
import { getNotesStore } from '../../persistence/stores';
import { createNotesStore } from '../../persistence/notesStore';
import { registerScanIpc, type ScanEventTarget } from '../ipc';
import { runScan, toDisplayPath, type GetHostCounts, type ScanRequest } from '../orchestrator';
import { createPool } from '../pool';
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

  it('never has more than 8 git detail jobs in flight', async () => {
    for (let i = 0; i < 30; i++) await fx.repo(`r${i}`);
    const probe = poolProbe(8, fakeGit());
    runGitMock.mockImplementation(probe.run);

    const { events } = await scan([fx.base]);

    expect(probe.peak()).toBe(8);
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
    expect(errors).toEqual([{ type: 'repoError', id: bad, message: 'git status failed: git exited with code 128' }]);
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

    expect(eventsOfType(events, 'repoError')).toEqual([{ type: 'repoError', id: worktree, message }]);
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

    it('fetches each repo with a remote once, before its status, never more than 8 at a time', async () => {
      const repos: string[] = [];
      for (let i = 0; i < 20; i++) repos.push(await fx.repo(`r${i}`));
      const local = await fx.repo('local-only');
      const probe = poolProbe(8, fakeGit({ noRemote: new Set([local]) }));
      runGitMock.mockImplementation(probe.run);

      const { events } = await fetchScan(true);

      expect(probe.peak()).toBe(8);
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
        { type: 'repoError', id: repo, message: 'git remote failed: git exited with code 128' },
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
