// @vitest-environment jsdom
// jsdom only for the useListPrefs round trip; the selectors need no DOM.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALL_PROJECT_TYPES, UNGROUPED_FOLD_KEY, type ListEditResult, type ListPrefs, type ProjectType, type RepoDetails, type RepoEntry } from '../../shared/types';
import { FOLD_READ_RETRY_MAX_MS, FOLD_READ_RETRY_MS, useListPrefs } from '../hooks/useListPrefs';
import {
  compareByLastCommit,
  compareByName,
  inTypeOrder,
  isDirty,
  isProjectType,
  lastCommitTime,
  matchesSearch,
  matchesTypes,
  selectAvailableTypes,
  selectLegendTypes,
  selectSections,
  selectSizingTypes,
  selectVisibleEntries,
  type ListView,
  type RepoSection,
} from './repoList';

afterEach(cleanup);

function repo(
  name: string,
  options: {
    date?: string | null;
    dirty?: boolean;
    status?: RepoEntry['status'];
    path?: string;
    types?: ProjectType[];
  } = {},
): RepoEntry {
  const path = options.path ?? `/Users/bob/Coding/${name}`;
  const base = { id: path, name, path, displayPath: path.replace('/Users/bob', '~') };
  const status = options.status ?? 'loaded';
  if (status !== 'loaded') return { ...base, status };
  const details: RepoDetails = {
    head: { kind: 'branch', name: 'main' },
    changes: options.dirty ? { staged: 0, modified: 1, untracked: 0 } : { staged: 0, modified: 0, untracked: 0 },
    upstream: null,
    lastCommit:
      options.date === null
        ? null
        : { subject: 's', author: 'a', date: options.date ?? '2026-01-01T00:00:00Z' },
    remoteUrl: null,
    webPageUrl: null,
    normalizedRemoteUrl: null,
    worktrees: [],
    projectTypes: options.types ?? [],
  };
  return { ...base, status, details };
}

const names = (entries: readonly RepoEntry[]) => entries.map((entry) => entry.name);
const view: ListView = { query: '', dirtyOnly: false, typeFilter: [], sort: 'name' };

/** The commit times a scan store would hold had a scan just ended with `entries`. */
function timesOf(entries: readonly RepoEntry[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const entry of entries) {
    const time = lastCommitTime(entry);
    if (time !== null) times.set(entry.id, time);
  }
  return times;
}

const select = (entries: readonly RepoEntry[], v: ListView, times = timesOf(entries)) =>
  selectVisibleEntries(entries, v, times);

describe('matchesSearch', () => {
  it('matches on the name and on the path', () => {
    const entry = repo('api', { path: '/srv/work/api' });
    expect(matchesSearch(entry, 'ap')).toBe(true);
    expect(matchesSearch(entry, 'work')).toBe(true);
    expect(matchesSearch(entry, 'nope')).toBe(false);
  });

  it('matches the path as shown with ~', () => {
    expect(matchesSearch(repo('api'), '~/Coding')).toBe(true);
  });

  it('ignores case', () => {
    const entry = repo('MyRepo', { path: '/Users/bob/Coding/MyRepo' });
    expect(matchesSearch(entry, 'myrepo')).toBe(true);
    expect(matchesSearch(entry, 'CODING')).toBe(true);
  });

  it('matches everything for an empty or blank query', () => {
    expect(matchesSearch(repo('a'), '')).toBe(true);
    expect(matchesSearch(repo('a'), '   ')).toBe(true);
  });
});

describe('isDirty', () => {
  it('counts staged, modified and untracked files', () => {
    const counts = [
      { staged: 1, modified: 0, untracked: 0 },
      { staged: 0, modified: 1, untracked: 0 },
      { staged: 0, modified: 0, untracked: 1 },
    ];
    for (const changes of counts) {
      const entry = repo('a');
      expect(isDirty({ ...entry, details: { ...entry.details!, changes } })).toBe(true);
    }
    expect(isDirty(repo('a'))).toBe(false);
  });

  it('treats an entry without details as clean', () => {
    expect(isDirty(repo('a', { status: 'loading' }))).toBe(false);
    expect(isDirty(repo('a', { status: 'error' }))).toBe(false);
  });
});

describe('selectVisibleEntries', () => {
  const entries = [repo('beta', { dirty: true }), repo('alpha'), repo('Alpine', { dirty: true }), repo('gamma')];

  it('filters by search and restores every entry once the query is cleared', () => {
    expect(names(select(entries, { ...view, query: 'AL' }).visible)).toEqual(['alpha', 'Alpine']);
    const cleared = select(entries, { ...view, query: '' });
    expect(names(cleared.visible)).toEqual(['alpha', 'Alpine', 'beta', 'gamma']);
    expect(cleared.total).toBe(4);
  });

  it('combines the dirty filter with search using AND', () => {
    expect(names(select(entries, { ...view, dirtyOnly: true }).visible)).toEqual(['Alpine', 'beta']);
    const both = select(entries, { ...view, dirtyOnly: true, query: 'al' });
    expect(names(both.visible)).toEqual(['Alpine']);
    expect(both.total).toBe(4);
  });

  it('sorts by name A to Z and by last commit newest first', () => {
    const dated = [
      repo('old', { date: '2025-01-01T00:00:00Z' }),
      repo('new', { date: '2026-06-01T00:00:00Z' }),
      repo('mid', { date: '2025-06-01T00:00:00Z' }),
      repo('also-new', { date: '2026-06-01T00:00:00Z' }),
    ];
    expect(names(select(dated, view).visible)).toEqual(['also-new', 'mid', 'new', 'old']);
    expect(names(select(dated, { ...view, sort: 'lastCommit' }).visible)).toEqual([
      'also-new',
      'new',
      'mid',
      'old',
    ]);
  });

  describe('R-22 sort rules', () => {
    const mixed = [
      repo('zeta', { status: 'loading' }),
      repo('empty', { date: null }),
      repo('yak', { date: '2025-01-01T00:00:00Z' }),
      repo('broken', { status: 'error' }),
      repo('xray', { date: '2026-01-01T00:00:00Z' }),
      repo('bad-date', { date: 'not a date' }),
    ];
    const byName = ['bad-date', 'broken', 'empty', 'xray', 'yak', 'zeta'];
    const yak = mixed[2]!;
    // `yak` got a newer commit after the last scan ended.
    const yakNewer = repo('yak', { date: '2026-09-01T00:00:00Z' });
    const afterUpdate = mixed.map((entry) => (entry === yak ? yakNewer : entry));

    it.each<[string, readonly RepoEntry[], ListView['sort'], Map<string, number>, string[]]>([
      ['name order uses the name alone, whatever the details', mixed, 'name', timesOf(mixed), byName],
      ['name order ignores commit times', mixed, 'name', new Map([[mixed[0]!.id, 1]]), byName],
      [
        'last-commit order puts no commits, a bad date, an error and loading details last, by name',
        mixed,
        'lastCommit',
        timesOf(mixed),
        ['xray', 'yak', 'bad-date', 'broken', 'empty', 'zeta'],
      ],
      ['last-commit order with no finished scan is name order', mixed, 'lastCommit', new Map(), byName],
      [
        'last-commit order keeps the times of the last finished scan, not newer details',
        afterUpdate,
        'lastCommit',
        timesOf(mixed),
        ['xray', 'yak', 'bad-date', 'broken', 'empty', 'zeta'],
      ],
      [
        'last-commit order moves an entry once a scan ends with its newer time',
        afterUpdate,
        'lastCommit',
        timesOf(afterUpdate),
        ['yak', 'xray', 'bad-date', 'broken', 'empty', 'zeta'],
      ],
    ])('%s', (_name, entries, sort, times, expected) => {
      expect(names(select(entries, { ...view, sort }, times).visible)).toEqual(expected);
    });
  });

  it('does not reorder the input array', () => {
    const input = [repo('b'), repo('a')];
    select(input, view);
    expect(names(input)).toEqual(['b', 'a']);
  });
});

describe('type filter', () => {
  const entries = [
    repo('web', { types: ['node'] }),
    repo('engine', { types: ['rust'] }),
    repo('tools', { types: ['python', 'go'] }),
    repo('full', { types: ['node', 'rust'], dirty: true }),
    repo('docs'),
    repo('pending', { status: 'loading' }),
    repo('broken', { status: 'error' }),
  ];

  it('shows every repo, including untyped and loading ones, when no type is selected', () => {
    const result = select(entries, view);
    expect(names(result.visible)).toEqual(['broken', 'docs', 'engine', 'full', 'pending', 'tools', 'web']);
    expect(result.total).toBe(7);
  });

  it('keeps only repos with the one selected type', () => {
    expect(names(select(entries, { ...view, typeFilter: ['rust'] }).visible)).toEqual([
      'engine',
      'full',
    ]);
    expect(names(select(entries, { ...view, typeFilter: ['go'] }).visible)).toEqual(['tools']);
  });

  it('keeps repos with any of two selected types', () => {
    expect(names(select(entries, { ...view, typeFilter: ['node', 'python'] }).visible)).toEqual([
      'full',
      'tools',
      'web',
    ]);
  });

  it('hides repos with no type, with details still loading or with an error while a type is selected', () => {
    const all: ProjectType[] = ['node', 'rust', 'python', 'go'];
    expect(names(select(entries, { ...view, typeFilter: all }).visible)).toEqual([
      'engine',
      'full',
      'tools',
      'web',
    ]);
    expect(matchesTypes(repo('pending', { status: 'loading' }), ['node'])).toBe(false);
    expect(matchesTypes(repo('docs'), ['node'])).toBe(false);
    expect(matchesTypes(repo('docs'), [])).toBe(true);
  });

  it('combines the type filter with search and Has changes using AND, and counts every repo in total', () => {
    const many = [
      ...entries,
      repo('web-admin', { types: ['node'], dirty: true }),
      repo('web-api', { types: ['go'], dirty: true }),
      repo('web-site', { types: ['node'] }),
    ];
    const result = select(many, { ...view, query: 'web', dirtyOnly: true, typeFilter: ['node'] });
    expect(names(result.visible)).toEqual(['web-admin']);
    expect(result.total).toBe(10);

    // Each of the three filters, dropped alone, lets more repos through.
    expect(names(select(many, { ...view, dirtyOnly: true, typeFilter: ['node'] }).visible)).toEqual([
      'full',
      'web-admin',
    ]);
    expect(names(select(many, { ...view, query: 'web', typeFilter: ['node'] }).visible)).toEqual([
      'web',
      'web-admin',
      'web-site',
    ]);
    expect(names(select(many, { ...view, query: 'web', dirtyOnly: true }).visible)).toEqual([
      'web-admin',
      'web-api',
    ]);
  });
});

describe('selectAvailableTypes', () => {
  it('lists each type the repos have once, in ALL_PROJECT_TYPES order, as present', () => {
    const repos = [repo('a', { types: ['go', 'node'] }), repo('b', { types: ['rust', 'go'] }), repo('c')];
    expect(selectAvailableTypes(repos, [])).toEqual([
      { type: 'node', present: true },
      { type: 'rust', present: true },
      { type: 'go', present: true },
    ]);
  });

  it('skips repos with no details', () => {
    const repos = [repo('a', { status: 'loading' }), repo('b', { status: 'error' }), repo('c', { types: ['php'] })];
    expect(selectAvailableTypes(repos, [])).toEqual([{ type: 'php', present: true }]);
  });

  it('keeps a saved type no repo has, flagged not present, in its place in the order', () => {
    const repos = [repo('a', { types: ['node', 'elixir'] })];
    expect(selectAvailableTypes(repos, ['ruby', 'node'])).toEqual([
      { type: 'node', present: true },
      { type: 'ruby', present: false },
      { type: 'elixir', present: true },
    ]);
  });

  it('lists only the saved types when there are no repos, as before the first scan ends', () => {
    expect(selectAvailableTypes([], [])).toEqual([]);
    expect(selectAvailableTypes([], ['swift'])).toEqual([{ type: 'swift', present: false }]);
  });
});

describe('type lists', () => {
  it('selectSizingTypes returns every type in ALL_PROJECT_TYPES order', () => {
    expect(selectSizingTypes()).toEqual(ALL_PROJECT_TYPES);
  });

  it('selectLegendTypes returns every type in ALL_PROJECT_TYPES order', () => {
    expect(selectLegendTypes()).toEqual(ALL_PROJECT_TYPES);
  });

  it('inTypeOrder puts a selection in ALL_PROJECT_TYPES order', () => {
    expect(inTypeOrder(['elixir', 'go', 'node'])).toEqual(['node', 'go', 'elixir']);
  });

  it('isProjectType accepts only the names in ALL_PROJECT_TYPES', () => {
    for (const type of ALL_PROJECT_TYPES) expect(isProjectType(type)).toBe(true);
    for (const value of ['cobol', 'Node', '', 1, null, undefined, ['node']]) expect(isProjectType(value)).toBe(false);
  });
});

/** A fake bridge whose saved values stand in for `settings.json`, so they outlive a remount. */
function fakePrefsApi() {
  let saved: ListPrefs = { sort: 'name', filter: 'all', typeFilter: [] };
  let folded: string[] = [];
  return {
    getListPrefs: vi.fn(async () => saved),
    updateListPrefs: vi.fn(async (patch: Partial<ListPrefs>) => {
      saved = { ...saved, ...patch };
      return saved;
    }),
    getFoldedSections: vi.fn(async () => [...folded]),
    setFoldedSections: vi.fn(async (keys: string[]): Promise<ListEditResult> => {
      folded = [...keys];
      return { ok: true, list: [...folded] };
    }),
  };
}

describe('type filter saved through useListPrefs', () => {
  it('restores the selection after a remount, and it still combines with search and Has changes', async () => {
    const api = fakePrefsApi();
    const first = renderHook(() => useListPrefs(api));
    await act(async () => {});
    act(() => first.result.current.updatePrefs({ typeFilter: ['rust'], filter: 'changes' }));
    await act(async () => {});
    first.unmount();

    const second = renderHook(() => useListPrefs(api));
    await act(async () => {});
    const { prefs } = second.result.current;
    expect(prefs.typeFilter).toEqual(['rust']);

    const entries = [
      repo('engine', { types: ['rust'], dirty: true }),
      repo('engine-old', { types: ['rust'] }),
      repo('tool', { types: ['rust'], dirty: true }),
      repo('engine-web', { types: ['node'], dirty: true }),
    ];
    const restored: ListView = {
      query: 'engine',
      dirtyOnly: prefs.filter === 'changes',
      typeFilter: prefs.typeFilter,
      sort: prefs.sort,
    };
    expect(names(select(entries, restored).visible)).toEqual(['engine']);
  });
});

describe('folded sections saved through useListPrefs', () => {
  it('reads back, in a second hook on the same bridge, the set the first one wrote', async () => {
    const api = fakePrefsApi();
    const first = renderHook(() => useListPrefs(api));
    expect(first.result.current.foldedSections).toBeNull();
    await act(async () => {});
    expect(first.result.current.foldedSections).toEqual([]);

    act(() => first.result.current.setFoldedSections(['g-work', UNGROUPED_FOLD_KEY]));
    expect(first.result.current.foldedSections).toEqual(['g-work', UNGROUPED_FOLD_KEY]);
    await act(async () => {});
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-work', UNGROUPED_FOLD_KEY]]]);
    expect(api.updateListPrefs).not.toHaveBeenCalled();
    first.unmount();

    const second = renderHook(() => useListPrefs(api));
    await act(async () => {});
    expect(second.result.current.foldedSections).toEqual(['g-work', UNGROUPED_FOLD_KEY]);
    expect(api.setFoldedSections).toHaveBeenCalledTimes(1);

    const work = { id: 'g-work', name: 'Work' };
    const sections = selectSections([], view, [work], [], new Map(), second.result.current.foldedSections!);
    expect(sections.map((section) => [section.id, section.folded])).toEqual([
      ['g-work', true],
      ['ungrouped', true],
    ]);
  });

  it('merges folds made before the stored set arrives into it, and writes the merged set once', async () => {
    const api = fakePrefsApi();
    let resolve!: (keys: string[]) => void;
    api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { result } = renderHook(() => useListPrefs(api));
    act(() => result.current.setFoldedSections(['g-x']));
    expect(result.current.foldedSections).toEqual(['g-x']);
    await act(async () => {});
    expect(api.setFoldedSections).not.toHaveBeenCalled();

    await act(async () => resolve(['g-a', UNGROUPED_FOLD_KEY]));
    expect(result.current.foldedSections).toEqual(['g-a', UNGROUPED_FOLD_KEY, 'g-x']);
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', UNGROUPED_FOLD_KEY, 'g-x']]]);
    expect(api.getFoldedSections).toHaveBeenCalledTimes(1);
  });

  it('removes a stored key the user unfolded before the stored set arrived', async () => {
    const api = fakePrefsApi();
    let resolve!: (keys: string[]) => void;
    api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { result } = renderHook(() => useListPrefs(api));
    // Fold then unfold Ungrouped, and fold g-x then unfold it: the last change per key wins.
    act(() => result.current.setFoldedSections([UNGROUPED_FOLD_KEY, 'g-x']));
    act(() => result.current.setFoldedSections([]));
    act(() => result.current.setFoldedSections(['g-y']));

    await act(async () => resolve(['g-a', UNGROUPED_FOLD_KEY, 'g-x']));
    expect(result.current.foldedSections).toEqual(['g-a', 'g-y']);
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', 'g-y']]]);
  });

  it('shows the stored set and writes nothing when the user made no fold before it arrived', async () => {
    const api = fakePrefsApi();
    let resolve!: (keys: string[]) => void;
    api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { result } = renderHook(() => useListPrefs(api));
    expect(result.current.foldedSections).toBeNull();
    await act(async () => resolve(['g-a']));
    expect(result.current.foldedSections).toEqual(['g-a']);
    expect(api.setFoldedSections).not.toHaveBeenCalled();
  });

  it('reads again before the next fold write after the first read fails, then saves every fold', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = fakePrefsApi();
    await api.setFoldedSections(['g-a', UNGROUPED_FOLD_KEY]);
    api.setFoldedSections.mockClear();
    api.getFoldedSections.mockRejectedValueOnce(new Error('ipc down'));
    const { result } = renderHook(() => useListPrefs(api));
    await act(async () => {});
    expect(result.current.foldedSections).toEqual([]);

    let resolve!: (keys: string[]) => void;
    api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    act(() => result.current.setFoldedSections(['g-x']));
    expect(api.getFoldedSections).toHaveBeenCalledTimes(2);
    await act(async () => {});
    expect(api.setFoldedSections).not.toHaveBeenCalled();

    await act(async () => resolve(['g-a', UNGROUPED_FOLD_KEY]));
    expect(result.current.foldedSections).toEqual(['g-a', UNGROUPED_FOLD_KEY, 'g-x']);
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', UNGROUPED_FOLD_KEY, 'g-x']]]);

    act(() => result.current.setFoldedSections(['g-a', 'g-x']));
    await act(async () => {});
    expect(api.setFoldedSections.mock.calls.at(-1)).toEqual([['g-a', 'g-x']]);
    expect(api.getFoldedSections).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('keeps the pending folds when the retried read fails too, and saves them after a later read succeeds', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = fakePrefsApi();
    await api.setFoldedSections(['g-a']);
    api.setFoldedSections.mockClear();
    api.getFoldedSections.mockRejectedValueOnce(new Error('ipc down')).mockRejectedValueOnce(new Error('ipc down'));
    const { result } = renderHook(() => useListPrefs(api));
    await act(async () => {});

    act(() => result.current.setFoldedSections(['g-x']));
    await act(async () => {});
    expect(api.getFoldedSections).toHaveBeenCalledTimes(2);
    expect(api.setFoldedSections).not.toHaveBeenCalled();
    expect(result.current.foldedSections).toEqual(['g-x']);

    act(() => result.current.setFoldedSections(['g-x', 'g-y']));
    await act(async () => {});
    expect(api.getFoldedSections).toHaveBeenCalledTimes(3);
    expect(result.current.foldedSections).toEqual(['g-a', 'g-x', 'g-y']);
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', 'g-x', 'g-y']]]);
    error.mockRestore();
  });

  describe('retry timer after a failed read', () => {
    afterEach(() => vi.useRealTimers());

    /** A mount read the test fails by hand, after a fold, then `more` failing reads. */
    async function failWithFoldPending(more: number) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const api = fakePrefsApi();
      await api.setFoldedSections(['g-a']);
      api.setFoldedSections.mockClear();
      let reject!: (error: Error) => void;
      api.getFoldedSections.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
      for (let i = 0; i < more; i += 1) api.getFoldedSections.mockRejectedValueOnce(new Error('ipc down'));
      const hook = renderHook(({ api }) => useListPrefs(api), { initialProps: { api } });
      act(() => hook.result.current.setFoldedSections(['g-x']));
      await act(async () => reject(new Error('ipc down')));
      return { api, hook };
    }

    // Each row: the delay before each retry; every read but the last retry fails.
    it.each([
      { delays: [FOLD_READ_RETRY_MS] },
      { delays: [FOLD_READ_RETRY_MS, FOLD_READ_RETRY_MS * 2, FOLD_READ_RETRY_MS * 4] },
      {
        delays: [
          ...[1, 2, 4, 8, 16].map((n) => FOLD_READ_RETRY_MS * n),
          FOLD_READ_RETRY_MAX_MS,
          FOLD_READ_RETRY_MAX_MS,
        ],
      },
    ])('reads again after $delays ms while a fold waits, and saves it once a read succeeds', async ({ delays }) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { api, hook } = await failWithFoldPending(delays.length - 1);
      for (const [i, delay] of delays.entries()) {
        await act(async () => vi.advanceTimersByTime(delay - 1));
        expect(api.getFoldedSections).toHaveBeenCalledTimes(i + 1);
        expect(api.setFoldedSections).not.toHaveBeenCalled();
        await act(async () => vi.advanceTimersByTime(1));
        expect(api.getFoldedSections).toHaveBeenCalledTimes(i + 2);
      }
      expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', 'g-x']]]);
      expect(hook.result.current.foldedSections).toEqual(['g-a', 'g-x']);
      await act(async () => vi.advanceTimersByTime(FOLD_READ_RETRY_MAX_MS * 4));
      expect(api.getFoldedSections).toHaveBeenCalledTimes(delays.length + 1);
      error.mockRestore();
    });

    it('reads at once on the next fold instead of waiting for the timer, and starts no extra read', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { api, hook } = await failWithFoldPending(0);
      act(() => hook.result.current.setFoldedSections(['g-x', 'g-y']));
      expect(api.getFoldedSections).toHaveBeenCalledTimes(2);
      await act(async () => {});
      expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', 'g-x', 'g-y']]]);
      await act(async () => vi.advanceTimersByTime(FOLD_READ_RETRY_MAX_MS * 4));
      expect(api.getFoldedSections).toHaveBeenCalledTimes(2);
      error.mockRestore();
    });

    it('stops the retry when the hook unmounts or gets a new api', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const unmounted = await failWithFoldPending(0);
      unmounted.hook.unmount();
      await act(async () => vi.advanceTimersByTime(FOLD_READ_RETRY_MAX_MS * 4));
      expect(unmounted.api.getFoldedSections).toHaveBeenCalledTimes(1);

      const swapped = await failWithFoldPending(0);
      const newApi = fakePrefsApi();
      swapped.hook.rerender({ api: newApi });
      await act(async () => vi.advanceTimersByTime(FOLD_READ_RETRY_MAX_MS * 4));
      expect(swapped.api.getFoldedSections).toHaveBeenCalledTimes(1);
      expect(newApi.getFoldedSections).toHaveBeenCalledTimes(1);
      expect(swapped.api.setFoldedSections).not.toHaveBeenCalled();
      expect(newApi.setFoldedSections).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it('does not start a retry when no fold is pending', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const api = fakePrefsApi();
      api.getFoldedSections.mockRejectedValueOnce(new Error('ipc down'));
      renderHook(() => useListPrefs(api));
      await act(async () => {});
      await act(async () => vi.advanceTimersByTime(FOLD_READ_RETRY_MAX_MS * 4));
      expect(api.getFoldedSections).toHaveBeenCalledTimes(1);
      error.mockRestore();
    });
  });

  it('starts one read for several folds made while a read runs', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = fakePrefsApi();
    api.getFoldedSections.mockRejectedValueOnce(new Error('ipc down'));
    const { result } = renderHook(() => useListPrefs(api));
    await act(async () => {});

    let resolve!: (keys: string[]) => void;
    api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    act(() => result.current.setFoldedSections(['g-x']));
    act(() => result.current.setFoldedSections(['g-x', 'g-y']));
    expect(api.getFoldedSections).toHaveBeenCalledTimes(2);
    await act(async () => resolve([]));
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-x', 'g-y']]]);
    error.mockRestore();
  });

  it('builds a fold written while the merged write is still running on the merged set', async () => {
    const api = fakePrefsApi();
    let resolve!: (keys: string[]) => void;
    api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    api.setFoldedSections.mockImplementationOnce(() => new Promise(() => {}));
    const { result } = renderHook(() => useListPrefs(api));
    act(() => result.current.setFoldedSections(['g-x']));
    await act(async () => resolve(['g-a']));
    act(() => result.current.setFoldedSections(['g-a', 'g-x', 'g-y']));
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', 'g-x']], [['g-a', 'g-x', 'g-y']]]);
  });

  it('reads the folded set again from a new bridge and ignores a late read from the old one', async () => {
    const oldApi = fakePrefsApi();
    let resolveOld!: (keys: string[]) => void;
    oldApi.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
    const newApi = fakePrefsApi();
    await newApi.setFoldedSections(['g-new']);
    newApi.setFoldedSections.mockClear();
    const { result, rerender } = renderHook(({ api }) => useListPrefs(api), { initialProps: { api: oldApi } });
    rerender({ api: newApi });
    await act(async () => {});
    expect(result.current.foldedSections).toEqual(['g-new']);

    await act(async () => resolveOld(['g-old']));
    expect(result.current.foldedSections).toEqual(['g-new']);
    act(() => result.current.setFoldedSections(['g-new', 'g-b']));
    await act(async () => {});
    expect(newApi.setFoldedSections.mock.calls).toEqual([[['g-new', 'g-b']]]);
    expect(oldApi.setFoldedSections).not.toHaveBeenCalled();
  });

  it('saves a fold made before the stored set arrives when the hook unmounts before the read ends', async () => {
    const api = fakePrefsApi();
    let resolve!: (keys: string[]) => void;
    api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { result, unmount } = renderHook(() => useListPrefs(api));
    act(() => result.current.setFoldedSections(['g-x']));
    unmount();
    await act(async () => resolve(['g-a', UNGROUPED_FOLD_KEY]));
    expect(api.setFoldedSections.mock.calls).toEqual([[['g-a', UNGROUPED_FOLD_KEY, 'g-x']]]);
  });

  it('writes a fold made on the old api during its read to neither api after a new api arrives', async () => {
    const oldApi = fakePrefsApi();
    let resolveOld!: (keys: string[]) => void;
    oldApi.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
    const newApi = fakePrefsApi();
    let resolveNew!: (keys: string[]) => void;
    newApi.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolveNew = r)));
    const { result, rerender } = renderHook(({ api }) => useListPrefs(api), { initialProps: { api: oldApi } });
    act(() => result.current.setFoldedSections(['g-stale']));
    rerender({ api: newApi });
    await act(async () => resolveOld(['g-old']));
    await act(async () => resolveNew(['g-new']));
    expect(result.current.foldedSections).toEqual(['g-new']);
    expect(oldApi.setFoldedSections).not.toHaveBeenCalled();
    expect(newApi.setFoldedSections).not.toHaveBeenCalled();
  });

  it('opens every section and logs when the stored set cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = fakePrefsApi();
    api.getFoldedSections.mockRejectedValueOnce(new Error('ipc down'));
    const { result } = renderHook(() => useListPrefs(api));
    await act(async () => {});
    expect(result.current.foldedSections).toEqual([]);
    expect(error).toHaveBeenCalledWith('Could not read the folded sections', expect.any(Error));
    error.mockRestore();
  });

  it('keeps the new set on screen and logs when the write is refused or fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = fakePrefsApi();
    api.setFoldedSections
      .mockResolvedValueOnce({ ok: false, error: 'The list holds at most 500 items.' })
      .mockRejectedValueOnce(new Error('disk full'));
    const { result } = renderHook(() => useListPrefs(api));
    await act(async () => {});

    act(() => result.current.setFoldedSections(['g-a']));
    await act(async () => {});
    expect(result.current.foldedSections).toEqual(['g-a']);
    expect(error).toHaveBeenLastCalledWith('Could not save the folded sections', 'The list holds at most 500 items.');

    act(() => result.current.setFoldedSections(['g-a', 'g-b']));
    await act(async () => {});
    expect(result.current.foldedSections).toEqual(['g-a', 'g-b']);
    expect(error).toHaveBeenLastCalledWith('Could not save the folded sections', expect.any(Error));
    error.mockRestore();
  });
});

describe('selectSections', () => {
  const work = { id: 'g-work', name: 'Work' };
  const side = { id: 'g-side', name: 'Side' };
  const at = (name: string) => `/Users/bob/Coding/${name}`;
  const member = (name: string, groupId: string) => ({ realpath: at(name), groupId });
  const shape = (sections: readonly RepoSection[]) =>
    sections.map(({ id, name, header, entries }) => ({ id, name, header, repos: names(entries) }));

  const entries = [
    repo('delta', { date: '2025-03-01T00:00:00Z', dirty: true }),
    repo('alpha', { date: '2025-01-01T00:00:00Z' }),
    repo('echo', { date: '2026-01-01T00:00:00Z', dirty: true }),
    repo('bravo', { date: '2025-06-01T00:00:00Z' }),
    repo('charlie', { date: '2025-09-01T00:00:00Z' }),
  ];
  const members = [member('delta', work.id), member('alpha', work.id), member('echo', side.id)];

  it('returns one section per group in groups order, then Ungrouped, each in the sorted order', () => {
    expect(shape(selectSections(entries, view, [side, work], members))).toEqual([
      { id: 'g-side', name: 'Side', header: true, repos: ['echo'] },
      { id: 'g-work', name: 'Work', header: true, repos: ['alpha', 'delta'] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: ['bravo', 'charlie'] },
    ]);
    const byCommit = selectSections(entries, { ...view, sort: 'lastCommit' }, [work, side], members, timesOf(entries));
    expect(shape(byCommit)).toEqual([
      { id: 'g-work', name: 'Work', header: true, repos: ['delta', 'alpha'] },
      { id: 'g-side', name: 'Side', header: true, repos: ['echo'] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: ['charlie', 'bravo'] },
    ]);
  });

  it('applies search and filters before splitting, and keeps a section that ends up empty', () => {
    expect(shape(selectSections(entries, { ...view, dirtyOnly: true }, [work, side], members))).toEqual([
      { id: 'g-work', name: 'Work', header: true, repos: ['delta'] },
      { id: 'g-side', name: 'Side', header: true, repos: ['echo'] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: [] },
    ]);
    expect(shape(selectSections(entries, { ...view, query: 'char' }, [work, side], members))).toEqual([
      { id: 'g-work', name: 'Work', header: true, repos: [] },
      { id: 'g-side', name: 'Side', header: true, repos: [] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: ['charlie'] },
    ]);
  });

  it('puts a repo whose member names a group not in groups under Ungrouped, and no other section', () => {
    const sections = selectSections(entries, view, [work], [member('alpha', 'g-gone'), member('delta', work.id)]);
    expect(shape(sections)).toEqual([
      { id: 'g-work', name: 'Work', header: true, repos: ['delta'] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: ['alpha', 'bravo', 'charlie', 'echo'] },
    ]);
  });

  it('puts no repo in a group for a member whose realpath matches no repo', () => {
    const sections = selectSections(entries, view, [work], [{ realpath: '/Users/bob/Coding/gone', groupId: work.id }]);
    expect(shape(sections)).toEqual([
      { id: 'g-work', name: 'Work', header: true, repos: [] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: ['alpha', 'bravo', 'charlie', 'delta', 'echo'] },
    ]);
  });

  it('matches members by realpath only, not by path or name', () => {
    const linked = { ...repo('alpha', { path: '/Users/bob/link/alpha' }), id: '/Volumes/real/alpha' };
    const sections = selectSections([linked], view, [work], [{ realpath: '/Users/bob/link/alpha', groupId: work.id }]);
    expect(shape(sections).map((section) => section.repos)).toEqual([[], ['alpha']]);
    const byId = selectSections([linked], view, [work], [{ realpath: '/Volumes/real/alpha', groupId: work.id }]);
    expect(shape(byId).map((section) => section.repos)).toEqual([['alpha'], []]);
  });

  it('keeps the first member when two name the same realpath', () => {
    const sections = selectSections(entries, view, [work, side], [member('alpha', side.id), member('alpha', work.id)]);
    expect(shape(sections).map((section) => section.repos)).toEqual([[], ['alpha'], ['bravo', 'charlie', 'delta', 'echo']]);
  });

  it('puts tagged repos with no group only under Ungrouped and makes no section per tag', () => {
    const tagged = entries.map((entry) => ({ ...entry, tags: ['client', 'urgent'] }));
    const sections = selectSections(tagged, view, [work], [member('alpha', work.id)]);
    expect(sections.map((section) => section.id)).toEqual(['g-work', 'ungrouped']);
    expect(shape(sections)).toEqual([
      { id: 'g-work', name: 'Work', header: true, repos: ['alpha'] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: ['bravo', 'charlie', 'delta', 'echo'] },
    ]);
  });

  it('returns one section with no header when there are no groups, whatever the members', () => {
    expect(shape(selectSections(entries, view, [], members))).toEqual([
      { id: 'ungrouped', name: 'Ungrouped', header: false, repos: ['alpha', 'bravo', 'charlie', 'delta', 'echo'] },
    ]);
    expect(shape(selectSections([], view, [], []))).toEqual([{ id: 'ungrouped', name: 'Ungrouped', header: false, repos: [] }]);
  });

  it('keeps the repos of a group whose id is ungrouped in the Ungrouped section', () => {
    const clash = { id: 'ungrouped', name: 'Mine' };
    expect(shape(selectSections(entries, view, [clash], [member('alpha', 'ungrouped')]))).toEqual([
      { id: 'ungrouped', name: 'Ungrouped', header: false, repos: ['alpha', 'bravo', 'charlie', 'delta', 'echo'] },
    ]);
    expect(shape(selectSections(entries, view, [clash, work], [member('alpha', 'ungrouped')]))).toEqual([
      { id: 'g-work', name: 'Work', header: true, repos: [] },
      { id: 'ungrouped', name: 'Ungrouped', header: true, repos: ['alpha', 'bravo', 'charlie', 'delta', 'echo'] },
    ]);
  });

  describe('stored order, menus and folds', () => {
    const a = { id: 'g-a', name: 'A' };
    const b = { id: 'g-b', name: 'B' };
    const c = { id: 'g-c', name: 'C' };
    const flags = (sections: readonly RepoSection[]) =>
      sections.map(({ id, hasMenu, canMoveUp, canMoveDown, folded }) => ({ id, hasMenu, canMoveUp, canMoveDown, folded }));

    it('follows the stored order B, A, C, not the name order, with Ungrouped last', () => {
      const sections = selectSections(entries, view, [b, a, c], []);
      expect(sections.map((section) => section.name)).toEqual(['B', 'A', 'C', 'Ungrouped']);
    });

    it('gives every group a menu, the first no Move up, the last no Move down, and Ungrouped no menu', () => {
      expect(flags(selectSections(entries, view, [b, a, c], []))).toEqual([
        { id: 'g-b', hasMenu: true, canMoveUp: false, canMoveDown: true, folded: false },
        { id: 'g-a', hasMenu: true, canMoveUp: true, canMoveDown: true, folded: false },
        { id: 'g-c', hasMenu: true, canMoveUp: true, canMoveDown: false, folded: false },
        { id: 'ungrouped', hasMenu: false, canMoveUp: false, canMoveDown: false, folded: false },
      ]);
    });

    it('lets a single group move neither way', () => {
      expect(flags(selectSections(entries, view, [a], []))[0]).toEqual({
        id: 'g-a',
        hasMenu: true,
        canMoveUp: false,
        canMoveDown: false,
        folded: false,
      });
    });

    it('works out the move flags from the shown groups, leaving out a group whose id is ungrouped', () => {
      const clash = { id: 'ungrouped', name: 'Mine' };
      expect(flags(selectSections(entries, view, [a, b, clash], [])).slice(0, 2)).toEqual([
        { id: 'g-a', hasMenu: true, canMoveUp: false, canMoveDown: true, folded: false },
        { id: 'g-b', hasMenu: true, canMoveUp: true, canMoveDown: false, folded: false },
      ]);
    });

    it('ignores a folded id that names no stored group and folds only the real one', () => {
      const sections = selectSections(entries, view, [b, a, c], [], new Map(), ['g-gone', a.id]);
      expect(sections.map((section) => [section.id, section.folded])).toEqual([
        ['g-b', false],
        ['g-a', true],
        ['g-c', false],
        ['ungrouped', false],
      ]);
    });

    it('throws no error and folds nothing when every stored id names a missing group', () => {
      let sections: RepoSection[] = [];
      expect(() => (sections = selectSections(entries, view, [a, b], [], new Map(), ['g-gone', 'g-older']))).not.toThrow();
      expect(sections.map((section) => section.folded)).toEqual([false, false, false]);
    });

    it('folds every section whose key is stored, and leaves the rest open', () => {
      const sections = selectSections(entries, view, [a, b, c], [], new Map(), [c.id, a.id, UNGROUPED_FOLD_KEY]);
      expect(sections.map((section) => [section.id, section.folded])).toEqual([
        ['g-a', true],
        ['g-b', false],
        ['g-c', true],
        ['ungrouped', true],
      ]);
    });

    it('folds the Ungrouped section for the ungrouped key', () => {
      const sections = selectSections(entries, view, [b, a], [], new Map(), [UNGROUPED_FOLD_KEY]);
      expect(sections.map((section) => [section.id, section.folded])).toEqual([
        ['g-b', false],
        ['g-a', false],
        ['ungrouped', true],
      ]);
    });

    it('never folds the header-less section, which has no way to unfold', () => {
      const [only] = selectSections(entries, view, [], [], new Map(), [UNGROUPED_FOLD_KEY]);
      expect(only).toMatchObject({ header: false, folded: false, hasMenu: false, canMoveUp: false, canMoveDown: false });
    });
  });

  it('shows a group name exactly as given', () => {
    const hostile = { id: 'g-x', name: '<img src=x onerror=alert(1)>' };
    expect(selectSections(entries, view, [hostile], [])[0]!.name).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('comparators', () => {
  it('compareByName breaks a name tie by path', () => {
    const a = repo('app', { path: '/a/app' });
    const b = repo('app', { path: '/b/app' });
    expect(compareByName(a, b)).toBeLessThan(0);
    expect(compareByName(b, a)).toBeGreaterThan(0);
  });

  it('compareByLastCommit puts the newer time first, a missing time last and a tie by name', () => {
    const older = repo('o', { date: '2025-01-01T00:00:00Z' });
    const newer = repo('n', { date: '2026-01-01T00:00:00Z' });
    const none = repo('e', { date: null });
    const times = timesOf([older, newer, none]);
    expect(compareByLastCommit(newer, older, times)).toBeLessThan(0);
    expect(compareByLastCommit(older, newer, times)).toBeGreaterThan(0);
    expect(compareByLastCommit(older, none, times)).toBeLessThan(0);
    expect(compareByLastCommit(none, older, times)).toBeGreaterThan(0);
    // With no times, the name decides: `n` before `o`.
    expect(compareByLastCommit(older, newer, new Map())).toBeGreaterThan(0);
    const sameTime = new Map([
      [older.id, 1],
      [newer.id, 1],
    ]);
    expect(compareByLastCommit(newer, older, sameTime)).toBeLessThan(0);
  });
});
