// @vitest-environment jsdom

import '../notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CommitsBetweenRequest,
  CommitsBetweenResult,
  FastForwardRequest,
  FastForwardResult,
  ListPrefs,
  NoteDeleteResult,
  NoteReattachRequest,
  NoteReattachResult,
  NoteRecord,
  NoteSaveRequest,
  NoteSaveResult,
  ProjectType,
  RepoDashboardApi,
  RepoDetails,
  ScanEvent,
  Theme,
} from '../../shared/types';
import { App } from '../App';
import { createScanStore } from '../store/scanStore';

/** A fake preload bridge. `saved` stands in for `settings.json`, so it outlives a remount. */
function fakeApi(saved: ListPrefs = { sort: 'name', filter: 'all', typeFilter: [] }, savedNotes: NoteRecord[] = []) {
  let listener: ((event: ScanEvent) => void) | null = null;
  const unsubscribe = vi.fn(() => {
    listener = null;
  });
  const store = { prefs: { ...saved }, allowFastForward: false };
  const api = {
    startScan: vi.fn(),
    onScanEvent: vi.fn((next: (event: ScanEvent) => void) => {
      listener = next;
      return unsubscribe;
    }),
    getListPrefs: vi.fn(async () => ({ ...store.prefs })),
    updateListPrefs: vi.fn(async (patch: Partial<ListPrefs>) => {
      store.prefs = { ...store.prefs, ...patch };
      return { ...store.prefs };
    }),
    openInVSCode: vi.fn(async () => ({ ok: true as const })),
    revealInFinder: vi.fn(async () => ({ ok: true as const })),
    openTerminal: vi.fn(async () => ({ ok: true as const })),
    getScanSettings: vi.fn(async () => ({ roots: ['/code'], ignorePatterns: [], skipList: [] })),
    addRootViaPicker: vi.fn(async () => null),
    removeRoot: vi.fn(async () => []),
    addIgnorePattern: vi.fn(async () => ({ ok: true as const, list: [] })),
    removeIgnorePattern: vi.fn(async () => []),
    addSkipEntry: vi.fn(async () => ({ ok: true as const, list: [] })),
    removeSkipEntry: vi.fn(async () => []),
    resetSkipList: vi.fn(async () => []),
    getFetchOnRefresh: vi.fn(async () => false),
    setFetchOnRefresh: vi.fn(async (on: boolean) => on),
    getNotes: vi.fn(async (): Promise<NoteRecord[]> => [...savedNotes]),
    saveNote: vi.fn(async (_request: NoteSaveRequest): Promise<NoteSaveResult> => ({ ok: true, note: null })),
    listOrphanedNotes: vi.fn(async (): Promise<NoteRecord[]> => []),
    reattachNote: vi.fn(async (_request: NoteReattachRequest): Promise<NoteReattachResult> => ({
      ok: false,
      code: 'FAILED',
    })),
    deleteOrphanedNote: vi.fn(async (_noteId: string): Promise<NoteDeleteResult> => ({ ok: true })),
    getCommitsBetween: vi.fn(
      async (_request: CommitsBetweenRequest): Promise<CommitsBetweenResult> => ({
        ok: true,
        commits: [{ shortHash: 'abc1234', subject: 'Fix it', author: 'Ada', date: '2026-01-01T00:00:00Z' }],
      }),
    ),
    getAllowFastForward: vi.fn(async () => store.allowFastForward),
    setAllowFastForward: vi.fn(async (on: boolean) => (store.allowFastForward = on)),
    getShowHostCounts: vi.fn(async () => false),
    setShowHostCounts: vi.fn(async (on: boolean) => on),
    getTheme: vi.fn(async (): Promise<Theme> => 'system'),
    setTheme: vi.fn(async (theme: Theme) => theme),
    openNoteLink: vi.fn(async () => ({ ok: true as const })),
    fastForward: vi.fn(
      async (_request: FastForwardRequest): Promise<FastForwardResult> => ({
        ok: false,
        code: 'FAILED',
        message: 'not stubbed',
      }),
    ),
    getWorktreeDetails: vi.fn(async () => ({ ok: false as const, code: 'FAILED' as const, message: 'not stubbed' })),
    cancelWorktreeDetails: vi.fn(async () => {}),
    listGroups: vi.fn(async () => ({ groups: [], members: [] })),
    createGroup: vi.fn(async () => ({ ok: true as const })),
    renameGroup: vi.fn(async () => ({ ok: true as const })),
    deleteGroup: vi.fn(async () => ({ ok: true as const })),
    moveRepoToGroup: vi.fn(async () => ({ ok: true as const })),
  } satisfies RepoDashboardApi;
  const emit = (...events: ScanEvent[]) =>
    act(() => {
      for (const event of events) listener?.(event);
    });
  return { api, emit, unsubscribe, store };
}

function found(id: string): ScanEvent {
  const name = id.split('/').pop() ?? id;
  return { type: 'repoFound', id, name, path: id, realpath: id, displayPath: id, maybeWorktree: false };
}

function details(date: string | null, dirty = false, projectTypes: ProjectType[] = []): RepoDetails {
  return {
    head: { kind: 'branch', name: 'main' },
    changes: { staged: 0, modified: dirty ? 2 : 0, untracked: 0 },
    upstream: null,
    lastCommit: date === null ? null : { subject: 'Commit', author: 'Ada', date },
    remoteUrl: null,
    worktrees: [],
    projectTypes,
  };
}

/**
 * Three loaded repos: `alpha` (clean, oldest, Rust), `beta` (dirty, newest,
 * Node and Rust), `gamma` (clean, middle, no type).
 */
function scanThreeRepos(emit: ReturnType<typeof fakeApi>['emit']) {
  emit(
    { type: 'scanStarted', roots: ['/code'] },
    found('/code/alpha'),
    found('/code/beta'),
    found('/code/gamma'),
    { type: 'repoDetails', id: '/code/alpha', details: details('2025-01-01T00:00:00Z', false, ['rust']) },
    { type: 'repoDetails', id: '/code/beta', details: details('2026-06-01T00:00:00Z', true, ['node', 'rust']) },
    { type: 'repoDetails', id: '/code/gamma', details: details('2025-06-01T00:00:00Z') },
    { type: 'scanFinished' },
  );
}

const listedNames = () =>
  within(screen.getByRole('list', { name: 'Repositories' }))
    .queryAllByTestId('repo-name')
    .map((name) => name.textContent);

const counter = () => screen.getByText(/ of \d+ repos$/).textContent;
const sortSelect = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Sort' });
const changesBox = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Has changes' });
const searchBox = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search repos' });
const typeToggle = (label: string) =>
  within(screen.getByRole('group', { name: 'Project type' })).getByRole('button', { name: label });

/** Lets the `getListPrefs` promise resolve and React apply it. */
const settle = () => act(async () => {});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('App with the Update button (ADR-0009)', () => {
  const behindDetails = (): RepoDetails => ({
    ...details('2025-01-01T00:00:00Z'),
    upstream: { name: 'origin/main', ahead: 0, behind: 2 },
  });

  function scanBehindRepo(emit: ReturnType<typeof fakeApi>['emit']) {
    emit(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/alpha'),
      { type: 'repoDetails', id: '/code/alpha', details: behindDetails() },
      { type: 'scanFinished' },
    );
  }

  const pill = () => screen.getByTestId('upstream-pill').textContent;

  it('shows no Update button with the setting off', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanBehindRepo(emit);
    expect(screen.queryByTestId('update-button')).toBeNull();
    expect(api.fastForward).not.toHaveBeenCalled();
  });

  it('confirms with the branch, upstream and count; Cancel sends nothing', async () => {
    const { api, emit, store } = fakeApi();
    store.allowFastForward = true;
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanBehindRepo(emit);

    fireEvent.click(screen.getByTestId('update-button'));
    const dialog = screen.getByRole('alertdialog', { name: 'Update alpha?' });
    expect(within(dialog).getByTestId('update-confirm-text').textContent).toBe(
      'Fast-forward main by 2 commits to match origin/main. This changes files in the repo.',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.fastForward).not.toHaveBeenCalled();
  });

  it('sends the update on confirm and shows Up to date from the details main reads again', async () => {
    const { api, emit, store } = fakeApi();
    store.allowFastForward = true;
    api.fastForward.mockResolvedValueOnce({
      ok: true,
      details: { ...behindDetails(), upstream: { name: 'origin/main', ahead: 0, behind: 0 } },
    });
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanBehindRepo(emit);
    expect(pill()).toBe('2 behind');

    fireEvent.click(screen.getByTestId('update-button'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
    await settle();

    expect(api.fastForward.mock.calls).toEqual([[{ realpath: '/code/alpha' }]]);
    expect(pill()).toBe('Up to date');
    expect(screen.queryByTestId('update-button')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each([
    { kind: 'details', stale: { type: 'repoDetails', id: '/code/alpha', details: behindDetails() } },
    { kind: 'an error', stale: { type: 'repoError', id: '/code/alpha', message: 'git status failed' } },
  ] satisfies { kind: string; stale: ScanEvent }[])(
    'drops $kind for the repo from a scan that ran during the update, but takes the next scan',
    async ({ stale }) => {
      const { api, emit, store } = fakeApi();
      store.allowFastForward = true;
      api.fastForward.mockResolvedValueOnce({
        ok: true,
        details: { ...behindDetails(), upstream: { name: 'origin/main', ahead: 0, behind: 0 } },
      });
      render(<App api={api} store={createScanStore()} />);
      await settle();
      scanBehindRepo(emit);

      emit({ type: 'scanStarted', roots: ['/code'] }, found('/code/alpha'));
      fireEvent.click(screen.getByTestId('update-button'));
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
      await settle();
      emit(stale, { type: 'scanFinished' });
      expect(pill()).toBe('Up to date');

      scanBehindRepo(emit);
      expect(pill()).toBe('2 behind');
    },
  );

  it("shows git's message on the card when the update fails, and keeps the details", async () => {
    const { api, emit, store } = fakeApi();
    store.allowFastForward = true;
    const message = 'error: The following untracked working tree files would be overwritten by merge:\n\tnew.txt';
    api.fastForward.mockResolvedValueOnce({ ok: false, code: 'FAILED', message });
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanBehindRepo(emit);

    fireEvent.click(screen.getByTestId('update-button'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
    await settle();

    expect(screen.getByTestId('update-error').textContent).toBe(message);
    expect(pill()).toBe('2 behind');
  });

  it('keeps the button hidden and logs when the setting cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api, emit, store } = fakeApi();
    store.allowFastForward = true;
    api.getAllowFastForward.mockRejectedValue(new Error('ipc down'));
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanBehindRepo(emit);
    expect(screen.queryByTestId('update-button')).toBeNull();
    expect(error).toHaveBeenCalledWith('Could not read Allow fast-forward', expect.any(Error));
  });

  it('shows the button once the user turns the setting on in Settings', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanBehindRepo(emit);
    expect(screen.queryByTestId('update-button')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Allow fast-forward' }));
    await settle();
    expect(api.setAllowFastForward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Repos' }));
    expect(screen.getByTestId('update-button')).toBeTruthy();
  });
});

describe('App', () => {
  it('passes the bridge to the commit list, which asks for commits only when it opens', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/alpha'),
      {
        type: 'repoDetails',
        id: '/code/alpha',
        details: { ...details('2025-01-01T00:00:00Z'), upstream: { name: 'origin/main', ahead: 1, behind: 0 } },
      },
      { type: 'scanFinished' },
    );
    expect(api.getCommitsBetween).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('ahead-commits-button'));
    const list = screen.getByTestId('ahead-commits');
    expect(api.getCommitsBetween.mock.calls).toEqual([[{ path: '/code/alpha', side: 'ahead' }]]);
    await settle();
    expect(within(list).getByTestId('listed-commit-subject').textContent).toBe('Fix it');
  });

  it('starts a scan on mount and unsubscribes on unmount', () => {
    const { api, unsubscribe } = fakeApi();
    const { unmount } = render(<App api={api} store={createScanStore()} />);
    expect(api.onScanEvent).toHaveBeenCalledTimes(1);
    expect(api.startScan).toHaveBeenCalledTimes(1);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('disables Refresh with a spinner from scanStarted to scanFinished and sends no IPC for clicks meanwhile', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    api.startScan.mockClear();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: /refresh/i });

    emit({ type: 'scanStarted', roots: ['/code'] });
    expect(button.disabled).toBe(true);
    expect(screen.queryByRole('progressbar', { name: 'Scanning' })).not.toBeNull();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.startScan).not.toHaveBeenCalled();

    emit({ type: 'scanFinished' });
    expect(button.disabled).toBe(false);
    expect(screen.queryByRole('progressbar')).toBeNull();
    fireEvent.click(button);
    expect(api.startScan).toHaveBeenCalledTimes(1);

    // After `scanStarted` arrives, the button is disabled again, so clicks send
    // no IPC. The main process drops clicks that land before it (ADR-0003 clause 7).
    emit({ type: 'scanStarted', roots: ['/code'] });
    fireEvent.click(button);
    expect(api.startScan).toHaveBeenCalledTimes(1);
  });

  it('shows a loading placeholder, then details or an inline error, for each entry', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit({ type: 'scanStarted', roots: ['/code'] }, found('/code/b'));
    // Until discovery ends, placeholder rows stand in for the list, so a later
    // find can't push a shown entry down (R-22).
    expect(screen.getByRole('status', { name: 'Finding repositories' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Repositories' })).toBeNull();
    emit(found('/code/a'), { type: 'discoveryFinished' });
    expect(screen.queryByRole('status', { name: 'Finding repositories' })).toBeNull();

    const list = screen.getByRole('list', { name: 'Repositories' });
    expect(listedNames()).toEqual(['a', 'b']);
    expect(within(list).getAllByRole('status', { name: 'Loading details' })).toHaveLength(2);

    emit({ type: 'repoError', id: '/code/b', message: 'git status failed' });
    expect(within(list).getAllByRole('status', { name: 'Loading details' })).toHaveLength(1);
    expect(within(list).queryByText('git status failed')).not.toBeNull();
    expect(within(list).queryByText('/code/a')).not.toBeNull();
  });

  it('shows a root error inline and still lists the other entries', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit(
      { type: 'scanStarted', roots: ['/missing', '/code'] },
      { type: 'rootError', path: '/missing', code: 'ENOENT', message: 'no such folder' },
      found('/code/a'),
      { type: 'scanFinished' },
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('/missing');
    expect(alert.textContent).toContain('no such folder');
    expect(within(screen.getByRole('list', { name: 'Repositories' })).getByTestId('repo-name').textContent).toBe('a');
  });

  it('shows a missing git once for the scan, not on each card', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    const message = 'git was not found. Install it with `xcode-select --install` or `brew install git`, then refresh.';
    emit(
      { type: 'scanStarted', roots: ['/code'] },
      { type: 'scanError', code: 'GIT_NOT_FOUND', message },
      found('/code/a'),
      found('/code/b'),
      found('/code/c'),
      { type: 'scanFinished' },
    );

    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([message]);
    expect(screen.getAllByText(message)).toHaveLength(1);
    const list = screen.getByRole('list', { name: 'Repositories' });
    expect(listedNames()).toEqual(['a', 'b', 'c']);
    expect(within(list).queryAllByRole('status', { name: 'Loading details' })).toEqual([]);

    // A scan that finds git clears the message.
    emit({ type: 'scanStarted', roots: ['/code'] }, { type: 'scanFinished' });
    expect(screen.queryByText(message)).toBeNull();
  });

  it('shows the missing git message when no repos were found', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit(
      { type: 'scanStarted', roots: ['/code'] },
      { type: 'scanError', code: 'GIT_NOT_FOUND', message: 'git was not found.' },
      { type: 'scanFinished' },
    );
    expect(screen.getByRole('alert').textContent).toBe('git was not found.');
  });

  it('shows no folder error line when the scan reports none', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    scanThreeRepos(emit);
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.queryByRole('region', { name: '/code' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Other folders that could not be read' })).toBeNull();
  });

  it('switches to Settings and back without losing the search or starting a scan', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    fireEvent.change(searchBox(), { target: { value: 'be' } });
    api.startScan.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.queryByRole('list', { name: 'Repositories' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Roots' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');

    fireEvent.click(screen.getByRole('button', { name: 'Repos' }));
    expect(screen.queryByRole('region', { name: 'Roots' })).toBeNull();
    expect(searchBox().value).toBe('be');
    expect(listedNames()).toEqual(['beta']);
    expect(api.startScan).not.toHaveBeenCalled();
  });
});

describe('folder errors', () => {
  const locked: ScanEvent = { type: 'dirError', path: '/code/locked', code: 'EACCES', message: 'permission denied' };
  const link: ScanEvent = { type: 'dirError', path: '/code/link', code: 'ESYMLINK', message: 'symlink below root' };

  it('shows a collapsed count under the root that expands to each folder', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit({ type: 'scanStarted', roots: ['/code', '/work'] }, found('/code/a'), locked, link, { type: 'scanFinished' });

    const root = screen.getByRole('region', { name: '/code' });
    const toggle = within(root).getByRole('button', { name: '2 folders could not be read' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('/code/locked')).toBeNull();
    expect(screen.queryByText('/code/link')).toBeNull();
    expect(screen.queryByRole('region', { name: '/work' })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const items = within(root).getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual([
      '/code/link: symlink below root (ESYMLINK)',
      '/code/locked: permission denied (EACCES)',
    ]);

    fireEvent.click(toggle);
    expect(screen.queryByText('/code/locked')).toBeNull();
  });

  it('says "1 folder" for a single error', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit({ type: 'scanStarted', roots: ['/code'] }, found('/code/a'), locked, { type: 'scanFinished' });
    expect(screen.getByRole('button', { name: '1 folder could not be read' })).toBeTruthy();
  });

  it('lists a folder under no configured root under its own heading', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/a'),
      { type: 'dirError', path: '/elsewhere/x', code: 'EPERM', message: 'not allowed' },
      { type: 'scanFinished' },
    );

    expect(screen.queryByRole('region', { name: '/code' })).toBeNull();
    const other = screen.getByRole('region', { name: 'Other folders that could not be read' });
    expect(within(other).getByRole('heading').textContent).toBe('Other folders that could not be read');
    fireEvent.click(within(other).getByRole('button', { name: '1 folder could not be read' }));
    expect(within(other).getByRole('listitem').textContent).toBe('/elsewhere/x: not allowed (EPERM)');
  });

  it('shows folder errors when a root holds no repos', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit({ type: 'scanStarted', roots: ['/code'] }, locked, { type: 'scanFinished' });
    expect(within(screen.getByRole('region', { name: '/code' })).getByRole('button').textContent).toBe(
      '1 folder could not be read',
    );
  });
});

describe('list toolbar', () => {
  it('filters on every keystroke, shows N of M and restores all entries when cleared', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    expect(counter()).toBe('3 of 3 repos');

    fireEvent.change(searchBox(), { target: { value: 'A' } });
    expect(listedNames()).toEqual(['alpha', 'beta', 'gamma']);
    fireEvent.change(searchBox(), { target: { value: 'AL' } });
    expect(listedNames()).toEqual(['alpha']);
    expect(counter()).toBe('1 of 3 repos');

    fireEvent.change(searchBox(), { target: { value: '' } });
    expect(listedNames()).toEqual(['alpha', 'beta', 'gamma']);
    expect(counter()).toBe('3 of 3 repos');
    // Search text never reaches settings.
    expect(api.updateListPrefs).not.toHaveBeenCalled();
  });

  it('combines Has changes with search and saves the filter', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);

    fireEvent.click(changesBox());
    expect(listedNames()).toEqual(['beta']);
    expect(counter()).toBe('1 of 3 repos');
    expect(api.updateListPrefs).toHaveBeenLastCalledWith({ filter: 'changes' });

    fireEvent.change(searchBox(), { target: { value: 'gam' } });
    expect(listedNames()).toEqual([]);
    expect(counter()).toBe('0 of 3 repos');

    fireEvent.click(changesBox());
    expect(listedNames()).toEqual(['gamma']);
    expect(api.updateListPrefs).toHaveBeenLastCalledWith({ filter: 'all' });
  });

  it('sorts by last commit, newest first, and saves the sort', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    expect(sortSelect().value).toBe('name');

    fireEvent.change(sortSelect(), { target: { value: 'lastCommit' } });
    expect(listedNames()).toEqual(['beta', 'gamma', 'alpha']);
    expect(api.updateListPrefs).toHaveBeenCalledTimes(1);
    expect(api.updateListPrefs).toHaveBeenCalledWith({ sort: 'lastCommit' });
  });

  it('in last-commit order, re-sorts only when a Refresh ends (R-22)', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    fireEvent.change(sortSelect(), { target: { value: 'lastCommit' } });
    expect(listedNames()).toEqual(['beta', 'gamma', 'alpha']);

    emit(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/alpha'),
      found('/code/beta'),
      found('/code/gamma'),
      { type: 'discoveryFinished' },
      { type: 'repoDetails', id: '/code/alpha', details: details('2026-09-01T00:00:00Z') },
      { type: 'repoError', id: '/code/beta', message: 'git status failed' },
    );
    expect(listedNames()).toEqual(['beta', 'gamma', 'alpha']);

    emit({ type: 'scanFinished' });
    // A failed git call has no date, so `beta` goes last.
    expect(listedNames()).toEqual(['alpha', 'gamma', 'beta']);
  });

  it('restores the saved sort and filter after a remount, with an empty search box', async () => {
    const { api, emit, store } = fakeApi();
    const first = render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    fireEvent.change(sortSelect(), { target: { value: 'lastCommit' } });
    fireEvent.click(changesBox());
    fireEvent.change(searchBox(), { target: { value: 'beta' } });
    await settle();
    expect(store.prefs).toEqual({ sort: 'lastCommit', filter: 'changes', typeFilter: [] });
    first.unmount();

    render(<App api={api} store={createScanStore()} />);
    await settle();
    expect(sortSelect().value).toBe('lastCommit');
    expect(changesBox().checked).toBe(true);
    expect(searchBox().value).toBe('');
  });

  it.each([
    {
      field: 'sort',
      saved: { sort: 'lastCommit', filter: 'changes', typeFilter: [] },
      change: () => fireEvent.change(sortSelect(), { target: { value: 'name' } }),
      expected: { sort: 'name', changes: true },
    },
    {
      field: 'filter',
      saved: { sort: 'lastCommit', filter: 'all', typeFilter: [] },
      change: () => fireEvent.click(changesBox()),
      expected: { sort: 'lastCommit', changes: true },
    },
    {
      field: 'filter, changed twice',
      saved: { sort: 'lastCommit', filter: 'changes', typeFilter: [] },
      change: () => {
        fireEvent.click(changesBox());
        fireEvent.click(changesBox());
      },
      expected: { sort: 'lastCommit', changes: false },
    },
  ] satisfies {
    field: string;
    saved: ListPrefs;
    change: () => void;
    expected: { sort: string; changes: boolean };
  }[])('keeps an early change to $field and takes the other fields from settings', async ({ saved, change, expected }) => {
    const { api } = fakeApi(saved);
    let resolve!: (prefs: ListPrefs) => void;
    api.getListPrefs.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    render(<App api={api} store={createScanStore()} />);

    change();
    await act(async () => resolve(saved));
    expect(sortSelect().value).toBe(expected.sort);
    expect(changesBox().checked).toBe(expected.changes);
  });

  it('filters by type, combines it with Has changes and search, and saves it through updateListPrefs', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    expect(typeToggle('Rust').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(typeToggle('Rust'));
    expect(typeToggle('Rust').getAttribute('aria-pressed')).toBe('true');
    expect(listedNames()).toEqual(['alpha', 'beta']);
    expect(counter()).toBe('2 of 3 repos');
    expect(api.updateListPrefs).toHaveBeenLastCalledWith({ typeFilter: ['rust'] });

    // Selected in a different order, saved in the fixed type order.
    fireEvent.click(typeToggle('Node'));
    expect(api.updateListPrefs).toHaveBeenLastCalledWith({ typeFilter: ['node', 'rust'] });
    expect(listedNames()).toEqual(['alpha', 'beta']);

    fireEvent.click(changesBox());
    expect(listedNames()).toEqual(['beta']);
    expect(counter()).toBe('1 of 3 repos');
    fireEvent.change(searchBox(), { target: { value: 'alp' } });
    expect(listedNames()).toEqual([]);
    expect(counter()).toBe('0 of 3 repos');

    fireEvent.click(changesBox());
    fireEvent.change(searchBox(), { target: { value: '' } });
    fireEvent.click(typeToggle('Rust'));
    expect(api.updateListPrefs).toHaveBeenLastCalledWith({ typeFilter: ['node'] });
    expect(listedNames()).toEqual(['beta']);
    fireEvent.click(typeToggle('Node'));
    expect(api.updateListPrefs).toHaveBeenLastCalledWith({ typeFilter: [] });
    expect(listedNames()).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('changes the type toggles only when a scan ends, never while entries stream in', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    const toggleNames = () =>
      within(screen.getByRole('group', { name: 'Project type' }))
        .queryAllByRole('button')
        .map((toggle) => toggle.textContent);

    emit(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/alpha'),
      { type: 'discoveryFinished' },
      { type: 'repoDetails', id: '/code/alpha', details: details('2025-01-01T00:00:00Z', false, ['rust']) },
    );
    expect(listedNames()).toEqual(['alpha']);
    expect(toggleNames()).toEqual([]);
    emit({ type: 'scanFinished' });
    expect(toggleNames()).toEqual(['Rust']);

    emit(
      { type: 'scanStarted', roots: ['/code'] },
      found('/code/alpha'),
      { type: 'repoDetails', id: '/code/alpha', details: details('2025-01-01T00:00:00Z', false, ['go']) },
    );
    expect(toggleNames()).toEqual(['Rust']);
    emit({ type: 'scanFinished' });
    expect(toggleNames()).toEqual(['Go']);
  });

  it('restores the saved type filter after a remount', async () => {
    const { api, emit, store } = fakeApi();
    const first = render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    fireEvent.click(typeToggle('Node'));
    await settle();
    expect(store.prefs.typeFilter).toEqual(['node']);
    first.unmount();

    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    expect(typeToggle('Node').getAttribute('aria-pressed')).toBe('true');
    expect(typeToggle('Rust').getAttribute('aria-pressed')).toBe('false');
    expect(listedNames()).toEqual(['beta']);
    expect(counter()).toBe('1 of 3 repos');
  });

  it('keeps an early type filter change and takes the sort from settings', async () => {
    const saved: ListPrefs = { sort: 'lastCommit', filter: 'all', typeFilter: ['go'] };
    const { api, emit } = fakeApi(saved);
    let resolve!: (prefs: ListPrefs) => void;
    api.getListPrefs.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    render(<App api={api} store={createScanStore()} />);
    scanThreeRepos(emit);

    fireEvent.click(typeToggle('Rust'));
    await act(async () => resolve(saved));
    expect(sortSelect().value).toBe('lastCommit');
    expect(typeToggle('Rust').getAttribute('aria-pressed')).toBe('true');
    // The saved 'go' lost to the early change, and no repo has Go, so it has no toggle.
    expect(screen.queryByRole('button', { name: 'Go' })).toBeNull();
    expect(listedNames()).toEqual(['beta', 'alpha']);
  });

  it('uses the defaults when the saved values cannot be read', async () => {
    const { api, emit } = fakeApi();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    api.getListPrefs.mockRejectedValueOnce(new Error('ipc down'));
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    expect(sortSelect().value).toBe('name');
    expect(changesBox().checked).toBe(false);
    expect(typeToggle('Node').getAttribute('aria-pressed')).toBe('false');
    expect(counter()).toBe('3 of 3 repos');
    expect(error).toHaveBeenCalledWith('Could not read the list sort and filter', expect.any(Error));
  });

  it('keeps the new sort on screen when saving it fails', async () => {
    const { api, emit } = fakeApi();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    api.updateListPrefs.mockRejectedValueOnce(new Error('disk full'));
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    fireEvent.change(sortSelect(), { target: { value: 'lastCommit' } });
    await settle();
    expect(sortSelect().value).toBe('lastCommit');
    expect(listedNames()).toEqual(['beta', 'gamma', 'alpha']);
    expect(error).toHaveBeenCalledWith('Could not save the list sort and filter', expect.any(Error));
  });
});

describe('App notes', () => {
  const betaNote: NoteRecord = {
    id: 'note-1',
    realpath: '/code/beta',
    normalizedOriginUrl: null,
    lastKnownPath: '/code/beta',
    lastKnownRemote: null,
    text: 'Waiting on review',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };

  const cardFor = (name: string) =>
    screen.getAllByTestId('repo-card').find((card) => within(card).getByTestId('repo-name').textContent === name)!;
  const previewOf = (name: string) => within(cardFor(name)).queryByTestId('note-preview')?.textContent ?? null;

  afterEach(() => {
    vi.useRealTimers();
  });

  it('joins notes to entries by realpath, and reloads them after each scan', async () => {
    const { api, emit } = fakeApi(undefined, [betaNote]);
    render(<App api={api} store={createScanStore()} />);
    await settle();
    expect(api.getNotes).toHaveBeenCalledTimes(1);
    scanThreeRepos(emit);
    await settle();
    expect(previewOf('beta')).toBe('Waiting on review');
    expect(previewOf('alpha')).toBeNull();
    expect(api.getNotes).toHaveBeenCalledTimes(2);

    // Main moved the note to `gamma` while reconciling after this scan.
    api.getNotes.mockResolvedValue([{ ...betaNote, realpath: '/code/gamma', lastKnownPath: '/code/gamma' }]);
    scanThreeRepos(emit);
    await settle();
    expect(api.getNotes).toHaveBeenCalledTimes(3);
    expect(previewOf('gamma')).toBe('Waiting on review');
    expect(previewOf('beta')).toBeNull();
  });

  it('saves an edit once typing stops and previews it when collapsed', async () => {
    vi.useFakeTimers();
    const { api, emit } = fakeApi(undefined, [betaNote]);
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);

    fireEvent.click(within(cardFor('beta')).getByRole('button', { name: 'Edit note for beta' }));
    const editorElement = within(cardFor('beta')).getByRole('textbox', { name: 'Note for beta' });
    expect(editorElement.textContent).toBe('Waiting on review');
    // Tiptap puts its editor on the element it edits; its commands run real transactions.
    const { editor } = editorElement as HTMLElement & { editor: Editor };
    act(() => void editor.chain().selectAll().insertContent('Merged').setHardBreak().insertContent('**ship** it').run());
    expect(api.saveNote).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(750);
    });
    expect(api.saveNote).toHaveBeenCalledTimes(1);
    expect(api.saveNote).toHaveBeenCalledWith({ realpath: '/code/beta', text: 'Merged\n**ship** it' });

    fireEvent.click(within(cardFor('beta')).getByRole('button', { name: 'Close note for beta' }));
    expect(previewOf('beta')).toBe('Merged');
    expect(api.saveNote).toHaveBeenCalledTimes(1);
  });

  it('shows a reattached orphan on its new entry and drops it from the Orphaned notes view', async () => {
    const orphan: NoteRecord = { ...betaNote, id: 'orphan', realpath: '/old/delta', lastKnownPath: '/old/delta', orphaned: true };
    const { api, emit } = fakeApi();
    api.listOrphanedNotes.mockResolvedValue([orphan]);
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    await settle();

    fireEvent.click(screen.getByRole('button', { name: 'Orphaned notes' }));
    expect(screen.getAllByTestId('orphan')).toHaveLength(1);
    const { orphaned: _orphaned, ...unflagged } = orphan;
    const moved = { ...unflagged, realpath: '/code/alpha', lastKnownPath: '/code/alpha' };
    api.reattachNote.mockResolvedValueOnce({ ok: true, note: moved });
    api.getNotes.mockResolvedValue([moved]);
    api.listOrphanedNotes.mockResolvedValue([]);
    const notesLoads = api.getNotes.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Reattach note from /old/delta' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^alpha/ }));
    await settle();

    expect(api.reattachNote).toHaveBeenCalledWith({ noteId: 'orphan', targetRealpath: '/code/alpha' });
    expect(api.getNotes.mock.calls.length).toBe(notesLoads + 1);
    expect(screen.queryAllByTestId('orphan')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Repos' }));
    expect(previewOf('alpha')).toBe('Waiting on review');
  });

  it('keeps the note toggle disabled when notes cannot load', async () => {
    const { api, emit } = fakeApi();
    api.getNotes.mockRejectedValueOnce(new Error('ipc down'));
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    expect(within(cardFor('alpha')).getByRole<HTMLButtonElement>('button', { name: 'Add note for alpha' }).disabled).toBe(
      true,
    );
  });
});
