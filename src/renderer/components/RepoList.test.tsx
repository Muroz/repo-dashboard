// @vitest-environment jsdom

import '../notes/testDom';
import { readFileSync } from 'node:fs';
import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CommitsBetweenRequest,
  CommitsBetweenResult,
  FastForwardRequest,
  FastForwardResult,
  GroupChangeResult,
  GroupList,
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
  RepoEntry,
  ScanEvent,
  Theme,
} from '../../shared/types';
import { App } from '../App';
import { createScanStore } from '../store/scanStore';
import { foldArrowStyles, RepoList } from './RepoList';
import { chooseOption } from './selectTesting';

// jsdom does no layout, so it has no `scrollIntoView`, which Radix calls on the
// option it moves focus to.
if (typeof Element.prototype.scrollIntoView !== 'function') Element.prototype.scrollIntoView = () => {};

const JOB_STALE = { ok: false as const, kind: 'STALE' as const, message: '' };
const CHANGED = { ok: true as const, changeToken: 'change', undoMs: 10_000 };
/** The job calls, which these tests never make. */
const JOBS_API = {
  runAction: vi.fn(async () => JOB_STALE),
  answer: vi.fn(async () => JOB_STALE),
  cancel: vi.fn(async () => JOB_STALE),
  message: vi.fn(async () => JOB_STALE),
  openJob: vi.fn(async () => JOB_STALE),
  listJobs: vi.fn(async () => []),
  setVisibleJobs: vi.fn(async () => undefined),
  markJobOpened: vi.fn(async () => 'STALE' as const),
  onJobUpdate: vi.fn(() => () => {}),
};

/** A fake preload bridge. `saved` stands in for `settings.json`, so it outlives a remount. */
function fakeApi(saved: ListPrefs = { sort: 'name', filter: 'all', typeFilter: [] }, savedNotes: NoteRecord[] = []) {
  let listener: ((event: ScanEvent) => void) | null = null;
  const unsubscribe = vi.fn(() => {
    listener = null;
  });
  const store = { prefs: { ...saved }, allowFastForward: false, folded: [] as string[] };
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
    onHostCounts: vi.fn(() => () => {}),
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
    listGroups: vi.fn(async (): Promise<GroupList> => ({ groups: [], members: [] })),
    createGroup: vi.fn(async () => CHANGED),
    renameGroup: vi.fn(async () => ({ ok: true as const })),
    deleteGroup: vi.fn(async () => CHANGED),
    moveRepoToGroup: vi.fn(async (_realpath: string, _groupId: string | null) => CHANGED),
    moveGroup: vi.fn(async () => ({ ok: true as const })),
    moveRepos: vi.fn(async (_realpaths: string[], _groupId: string | null): Promise<GroupChangeResult> => CHANGED),
    createGroupWithMembers: vi.fn(async () => CHANGED),
    undoGroupChange: vi.fn(async () => ({ ok: true as const })),
    setFoldedSections: vi.fn(async (keys: string[]) => {
      store.folded = [...keys];
      return { ok: true as const, list: [...keys] };
    }),
    getFoldedSections: vi.fn(async (): Promise<string[]> => [...store.folded]),
    openRepoWebPage: vi.fn(async () => ({ ok: true as const })),
    openRepoHostList: vi.fn(async () => ({ ok: true as const })),
    getPluginSettingsSections: vi.fn(async () => []),
    setPluginSettingValue: vi.fn(async () => ({ ok: false as const, error: 'STALE' as const })),
    plugins: {
      list: vi.fn(async () => []),
      summaries: vi.fn(async () => []),
      pick: vi.fn(async () => ({ canceled: true as const })),
      review: vi.fn(async (path: string) => ({ stage: 'warning' as const, path })),
      confirmWarning: vi.fn(async (path: string) => ({ stage: 'warning' as const, path })),
      approve: vi.fn(async () => ({ ok: true as const })),
      disable: vi.fn(async () => ({ ok: true as const })),
      remove: vi.fn(async () => ({ ok: true as const })),
      openLink: vi.fn(async () => ({ ok: true as const })),
      openPage: vi.fn(async () => ({ ok: false as const, kind: 'STALE' as const, message: '', stderr: '' })),
      cachedPage: vi.fn(async () => ({ entry: null })),
      contributions: vi.fn(async () => []),
      onCardResult: vi.fn(() => () => {}),
    },
    jobs: JOBS_API,
    onNavigateBack: vi.fn(() => () => {}),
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
    webPageUrl: null,
    normalizedRemoteUrl: null,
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
    { type: 'scanStarted', roots: ['/code'], scanId: 1 },
    found('/code/alpha'),
    found('/code/beta'),
    found('/code/gamma'),
    { type: 'repoDetails', scanId: 1, id: '/code/alpha', details: details('2025-01-01T00:00:00Z', false, ['rust']) },
    { type: 'repoDetails', scanId: 1, id: '/code/beta', details: details('2026-06-01T00:00:00Z', true, ['node', 'rust']) },
    { type: 'repoDetails', scanId: 1, id: '/code/gamma', details: details('2025-06-01T00:00:00Z') },
    { type: 'scanFinished' },
  );
}

const listedNames = () =>
  within(screen.getByRole('list', { name: 'Repositories' }))
    .queryAllByTestId('repo-name')
    .map((name) => name.textContent);

const counter = () => screen.getByText(/ of \d+ repos$/).textContent;
const BY_NAME = 'Name (A–Z)';
const BY_LAST_COMMIT = 'Last commit (newest first)';
const sortSelect = () => screen.getByRole('combobox', { name: 'Sort' });
/** Opens the Sort list and chooses the option with this label. */
function chooseSort(label: string): void {
  fireEvent.keyDown(sortSelect(), { key: 'Enter' });
  fireEvent.keyDown(screen.getByRole('option', { name: label }), { key: 'Enter' });
}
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
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found('/code/alpha'),
      { type: 'repoDetails', scanId: 1, id: '/code/alpha', details: behindDetails() },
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
    { kind: 'details', stale: { type: 'repoDetails', scanId: 1, id: '/code/alpha', details: behindDetails() } },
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

      emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found('/code/alpha'));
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
    fireEvent.click(screen.getByRole('switch', { name: 'Let me fast-forward a branch that is only behind' }));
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
    await settle();
    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found('/code/alpha'),
      {
        type: 'repoDetails',
        scanId: 1,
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

    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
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
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
    fireEvent.click(button);
    expect(api.startScan).toHaveBeenCalledTimes(1);
  });

  it('shows a loading placeholder, then details or an inline error, for each entry', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found('/code/b'));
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

  it('shows a root error inline and still lists the other entries', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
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

  it('shows a missing git once for the scan, not on each card', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    const message = 'git was not found. Install it with `xcode-select --install` or `brew install git`, then refresh.';
    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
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
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, { type: 'scanFinished' });
    expect(screen.queryByText(message)).toBeNull();
  });

  it('shows the missing git message when no repos were found', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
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
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found('/code/a'), locked, { type: 'scanFinished' });
    expect(screen.getByRole('button', { name: '1 folder could not be read' })).toBeTruthy();
  });

  it('lists a folder under no configured root under its own heading', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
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
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, locked, { type: 'scanFinished' });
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
    expect(sortSelect().textContent).toBe(BY_NAME);

    chooseSort(BY_LAST_COMMIT);
    expect(listedNames()).toEqual(['beta', 'gamma', 'alpha']);
    expect(api.updateListPrefs).toHaveBeenCalledTimes(1);
    expect(api.updateListPrefs).toHaveBeenCalledWith({ sort: 'lastCommit' });
  });

  it('in last-commit order, re-sorts only when a Refresh ends (R-22)', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);
    chooseSort(BY_LAST_COMMIT);
    expect(listedNames()).toEqual(['beta', 'gamma', 'alpha']);

    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found('/code/alpha'),
      found('/code/beta'),
      found('/code/gamma'),
      { type: 'discoveryFinished' },
      { type: 'repoDetails', scanId: 1, id: '/code/alpha', details: details('2026-09-01T00:00:00Z') },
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
    chooseSort(BY_LAST_COMMIT);
    fireEvent.click(changesBox());
    fireEvent.change(searchBox(), { target: { value: 'beta' } });
    await settle();
    expect(store.prefs).toEqual({ sort: 'lastCommit', filter: 'changes', typeFilter: [] });
    first.unmount();

    render(<App api={api} store={createScanStore()} />);
    await settle();
    expect(sortSelect().textContent).toBe(BY_LAST_COMMIT);
    expect(changesBox().checked).toBe(true);
    expect(searchBox().value).toBe('');
  });

  it.each([
    {
      field: 'sort',
      saved: { sort: 'name', filter: 'changes', typeFilter: [] },
      // Choose a sort other than the default, because choosing the option already shown changes nothing.
      change: () => chooseSort(BY_LAST_COMMIT),
      expected: { sort: BY_LAST_COMMIT, changes: true },
    },
    {
      field: 'filter',
      saved: { sort: 'lastCommit', filter: 'all', typeFilter: [] },
      change: () => fireEvent.click(changesBox()),
      expected: { sort: BY_LAST_COMMIT, changes: true },
    },
    {
      field: 'filter, changed twice',
      saved: { sort: 'lastCommit', filter: 'changes', typeFilter: [] },
      change: () => {
        fireEvent.click(changesBox());
        fireEvent.click(changesBox());
      },
      expected: { sort: BY_LAST_COMMIT, changes: false },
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
    expect(sortSelect().textContent).toBe(expected.sort);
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

  it('puts the type filter in its own row right after the toolbar', async () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(emit);

    const toolbar = screen.getByRole('toolbar', { name: 'List controls' });
    const row = screen.getByTestId('type-filter-row');
    expect(toolbar.nextElementSibling).toBe(row);
    expect(row.contains(typeToggle('Rust'))).toBe(true);
    expect(within(toolbar).queryByRole('group', { name: 'Project type' })).toBeNull();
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
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found('/code/alpha'),
      { type: 'discoveryFinished' },
      { type: 'repoDetails', scanId: 1, id: '/code/alpha', details: details('2025-01-01T00:00:00Z', false, ['rust']) },
    );
    expect(listedNames()).toEqual(['alpha']);
    expect(toggleNames()).toEqual([]);
    emit({ type: 'scanFinished' });
    expect(toggleNames()).toEqual(['Rust']);

    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found('/code/alpha'),
      { type: 'repoDetails', scanId: 1, id: '/code/alpha', details: details('2025-01-01T00:00:00Z', false, ['go']) },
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
    expect(sortSelect().textContent).toBe(BY_LAST_COMMIT);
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
    expect(sortSelect().textContent).toBe(BY_NAME);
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
    chooseSort(BY_LAST_COMMIT);
    await settle();
    expect(sortSelect().textContent).toBe(BY_LAST_COMMIT);
    expect(listedNames()).toEqual(['beta', 'gamma', 'alpha']);
    expect(error).toHaveBeenCalledWith('Could not save the list sort and filter', expect.any(Error));
  });
});

describe('group sections', () => {
  const work = { id: 'g-work', name: 'Work' };
  const side = { id: 'g-side', name: 'Side' };
  const list = (groups: GroupList['groups'], members: GroupList['members'] = []): GroupList => ({ groups, members });
  const header = (name: string) => screen.getByRole('button', { name });
  const regionOf = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-controls')!)!;
  const sectionNames = (name: string) =>
    within(regionOf(header(name)))
      .queryAllByTestId('repo-name')
      .map((element) => element.textContent);

  /** Renders App, lets the groups load and runs a scan of alpha, beta and gamma. */
  async function withGroups(groups: GroupList) {
    const fake = fakeApi();
    fake.api.listGroups.mockResolvedValue(groups);
    render(<App api={fake.api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(fake.emit);
    await settle();
    return fake;
  }

  it('shows the list with no section header when there are no groups', async () => {
    const { api } = await withGroups(list([], [{ realpath: '/code/beta', groupId: 'g-gone' }]));
    expect(api.listGroups).toHaveBeenCalled();
    expect(screen.queryAllByTestId('repo-section')).toEqual([]);
    expect(screen.queryByRole('button', { name: /^Ungrouped/ })).toBeNull();
    expect(screen.queryByText('No repos')).toBeNull();
    expect(listedNames()).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('loads the groups on mount and again after each scan, and shows what main returned last', async () => {
    const { api, emit } = await withGroups(list([work], [{ realpath: '/code/beta', groupId: work.id }]));
    expect(api.listGroups).toHaveBeenCalledTimes(2);
    expect(sectionNames('Work (1)')).toEqual(['beta']);

    // Main moved beta to Side while reconciling after this scan.
    api.listGroups.mockResolvedValue(list([work, side], [{ realpath: '/code/beta', groupId: side.id }]));
    scanThreeRepos(emit);
    await settle();
    expect(api.listGroups).toHaveBeenCalledTimes(3);
    expect(sectionNames('Work (0)')).toEqual([]);
    expect(sectionNames('Side (1)')).toEqual(['beta']);
  });

  it("titles each header 'Name (n)' and the last 'Ungrouped (n)', each an expanded button", async () => {
    await withGroups(list([side, work], [{ realpath: '/code/beta', groupId: work.id }, { realpath: '/code/gamma', groupId: side.id }]));
    const headers = screen.getAllByTestId('repo-section').map((section) => within(section).getAllByRole('button')[0]!);
    expect(headers.map((button) => button.textContent)).toEqual(['Side (1)', 'Work (1)', 'Ungrouped (1)']);
    for (const button of headers) {
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('aria-expanded')).toBe('true');
    }
    expect(sectionNames('Side (1)')).toEqual(['gamma']);
    expect(sectionNames('Work (1)')).toEqual(['beta']);
    expect(sectionNames('Ungrouped (1)')).toEqual(['alpha']);
    expect(listedNames()).toEqual(['gamma', 'beta', 'alpha']);
  });

  it("shows 'No repos' under a section with no shown repos", async () => {
    await withGroups(list([work, side], [{ realpath: '/code/beta', groupId: work.id }]));
    expect(within(regionOf(header('Side (0)'))).getByText('No repos')).toBeTruthy();
    expect(within(regionOf(header('Work (1)'))).queryByText('No repos')).toBeNull();

    fireEvent.change(searchBox(), { target: { value: 'gamma' } });
    expect(within(regionOf(header('Work (0)'))).getByText('No repos')).toBeTruthy();
    expect(within(regionOf(header('Ungrouped (1)'))).queryByText('No repos')).toBeNull();
  });

  it("toggles aria-expanded on a click and hides or shows only that section's cards", async () => {
    await withGroups(list([work], [{ realpath: '/code/beta', groupId: work.id }]));
    const button = header('Work (1)');
    const region = regionOf(button);
    expect(region.hasAttribute('inert')).toBe(false);
    expect(region.hasAttribute('data-open')).toBe(true);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(region.hasAttribute('inert')).toBe(true);
    expect(region.hasAttribute('data-open')).toBe(false);
    expect(within(region).getByTestId('repo-name').textContent).toBe('beta');
    expect(header('Ungrouped (2)').getAttribute('aria-expanded')).toBe('true');
    expect(regionOf(header('Ungrouped (2)')).hasAttribute('inert')).toBe(false);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(region.hasAttribute('inert')).toBe(false);
  });

  it("keeps the fold state across reloads, and keeps a deleted group's key for when the group comes back", async () => {
    const both = list([work, side]);
    const { api, emit, store } = await withGroups(both);
    fireEvent.click(header('Work (0)'));
    fireEvent.click(header('Side (0)'));
    fireEvent.click(header('Ungrouped (3)'));

    api.listGroups.mockResolvedValue(list([work]));
    scanThreeRepos(emit);
    await settle();
    expect(screen.queryByRole('button', { name: /^Side/ })).toBeNull();
    expect(header('Work (0)').getAttribute('aria-expanded')).toBe('false');

    // An Undo of the delete brings back the same id, and its stored fold with it.
    api.listGroups.mockResolvedValue(both);
    scanThreeRepos(emit);
    await settle();
    expect(header('Side (0)').getAttribute('aria-expanded')).toBe('false');
    expect(header('Work (0)').getAttribute('aria-expanded')).toBe('false');
    expect(header('Ungrouped (3)').getAttribute('aria-expanded')).toBe('false');
    expect(store.folded).toEqual([work.id, side.id, 'ungrouped']);
  });

  it('shows a hidden fold arrow that points down while open and turns right while folded', async () => {
    await withGroups(list([work], [{ realpath: '/code/beta', groupId: work.id }]));
    const button = header('Work (1)');
    const arrow = within(button).getByTestId('fold-arrow');
    const svg = arrow.querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.querySelector('path')!.getAttribute('d')).toBe('m6 9 6 6 6-6');
    const open = stylex.props(foldArrowStyles.arrow).className;
    const folded = stylex.props(foldArrowStyles.arrow, foldArrowStyles.folded).className;
    expect(open).not.toBe(folded);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(arrow.className).toBe(open);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(arrow.className).toBe(folded);
    // The Ungrouped arrow stays down.
    expect(within(header('Ungrouped (2)')).getByTestId('fold-arrow').className).toBe(open);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(arrow.className).toBe(open);
  });

  it('shows a section the stored prefs fold as closed on its first render, and the others open', async () => {
    const fake = fakeApi();
    fake.store.folded = [work.id];
    let resolve!: (keys: string[]) => void;
    fake.api.getFoldedSections.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    fake.api.listGroups.mockResolvedValue(list([work, side], [{ realpath: '/code/beta', groupId: work.id }]));
    render(<App api={fake.api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(fake.emit);
    await settle();
    // Until the stored set arrives the list shows placeholders, so no section shows open first.
    expect(screen.getByRole('status', { name: 'Finding repositories' })).toBeTruthy();
    expect(screen.queryAllByTestId('repo-section')).toEqual([]);

    await act(async () => resolve([work.id]));
    expect(header('Work (1)').getAttribute('aria-expanded')).toBe('false');
    expect(regionOf(header('Work (1)')).hasAttribute('inert')).toBe(true);
    expect(header('Side (0)').getAttribute('aria-expanded')).toBe('true');
    expect(header('Ungrouped (2)').getAttribute('aria-expanded')).toBe('true');
    expect(fake.api.setFoldedSections).not.toHaveBeenCalled();
  });

  it('folds Ungrouped from its stored key, and ignores a stored key that names no group', async () => {
    const fake = fakeApi();
    fake.store.folded = ['g-gone', 'ungrouped'];
    fake.api.listGroups.mockResolvedValue(list([work]));
    render(<App api={fake.api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(fake.emit);
    await settle();
    expect(header('Work (0)').getAttribute('aria-expanded')).toBe('true');
    expect(header('Ungrouped (3)').getAttribute('aria-expanded')).toBe('false');
  });

  it("makes one folded-set write per header click, adding or removing that section's key", async () => {
    const { api } = await withGroups(list([work, side]));
    fireEvent.click(header('Work (0)'));
    expect(api.setFoldedSections.mock.calls).toEqual([[[work.id]]]);
    fireEvent.click(header('Ungrouped (3)'));
    expect(api.setFoldedSections.mock.calls.at(-1)).toEqual([[work.id, 'ungrouped']]);
    fireEvent.click(header('Work (0)'));
    expect(api.setFoldedSections.mock.calls.at(-1)).toEqual([['ungrouped']]);
    fireEvent.click(header('Ungrouped (3)'));
    expect(api.setFoldedSections.mock.calls.at(-1)).toEqual([[]]);
    expect(api.setFoldedSections).toHaveBeenCalledTimes(4);
    expect(api.updateListPrefs).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'the Ungrouped key', key: 'ungrouped', kept: true },
    { kind: 'a shown group deleted mid-scan', key: side.id, kept: true },
    { kind: 'a group created mid-scan and not shown yet', key: 'g-fresh', kept: true },
    { kind: 'a group in neither list', key: 'g-gone', kept: false },
  ])('on a header click, keeps or drops the stored key of $kind', ({ key, kept }) => {
    const onFoldedSectionsChange = vi.fn();
    const alpha: RepoEntry = { id: '/code/alpha', name: 'alpha', path: '/code/alpha', displayPath: '/code/alpha', status: 'loading' };
    const props = {
      entries: [alpha],
      rootErrors: [],
      folderErrors: new Map(),
      finishedRoots: ['/code'],
      lastFinishedScanRepos: [],
      // Has changes hides the clean entry, so no card renders and no card provider is needed.
      prefs: { sort: 'name', filter: 'changes', typeFilter: [] } satisfies ListPrefs,
      onPrefsChange: () => {},
      foldedSections: [key],
      onFoldedSectionsChange,
      onAddRoot: async () => null,
      onOpenSettings: () => {},
    };
    const { rerender } = render(<RepoList {...props} groups={[work, side]} members={[]} />);
    // Mid-scan the list keeps showing the groups it had; the latest list differs.
    rerender(<RepoList {...props} scanning groups={[work, { id: 'g-fresh', name: 'Fresh' }]} members={[]} />);
    expect(screen.getByRole('button', { name: 'Side (0)' })).toBeTruthy();

    fireEvent.click(header('Work (0)'));
    expect(onFoldedSectionsChange.mock.calls).toEqual([[kept ? [key, work.id] : [work.id]]]);
  });

  it('keeps no fold or collapse state of its own in RepoList.tsx', () => {
    const source = readFileSync('src/renderer/components/RepoList.tsx', 'utf8');
    const stateNames = [...source.matchAll(/const \[(\w+),\s*\w+\]\s*=\s*useState/g)].map((match) => match[1]);
    expect(stateNames.length).toBeGreaterThan(0);
    expect(stateNames.filter((name) => /fold|collaps|open/i.test(name!))).toEqual([]);
    expect(source).not.toMatch(/collapsed/);
  });

  it.each([
    {
      outcome: 'succeeds',
      finish: (load: { resolve(value: GroupList): void }) =>
        load.resolve(list([work], [{ realpath: '/code/beta', groupId: work.id }])),
      headers: ['Work (1)', 'Ungrouped (2)'],
      names: ['beta', 'alpha', 'gamma'],
    },
    {
      outcome: 'fails',
      finish: (load: { reject(error: unknown): void }) => load.reject(new Error('ipc down')),
      headers: [],
      names: ['alpha', 'beta', 'gamma'],
    },
  ])('keeps the skeleton rows until the first group load $outcome, even mid-scan', async ({ finish, headers, names }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api, emit } = fakeApi();
    let load!: { resolve(value: GroupList): void; reject(error: unknown): void };
    api.listGroups.mockImplementationOnce(() => new Promise((resolve, reject) => (load = { resolve, reject })));
    render(<App api={api} store={createScanStore()} />);
    await settle();
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found('/code/alpha'), found('/code/beta'), found('/code/gamma'), {
      type: 'discoveryFinished',
    });
    expect(screen.getByRole('status', { name: 'Finding repositories' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Repositories' })).toBeNull();

    // The scan is still running when the load settles.
    await act(async () => finish(load));
    expect(screen.queryByRole('status', { name: 'Finding repositories' })).toBeNull();
    expect(
      screen.queryAllByTestId('repo-section').map((section) => within(section).getAllByRole('button')[0]!.textContent),
    ).toEqual(headers);
    expect(listedNames()).toEqual(names);
  });

  it('holds a group change that arrives during a Refresh until the Refresh ends', async () => {
    const before = list([work], [{ realpath: '/code/beta', groupId: work.id }]);
    const after = list([work, side], [{ realpath: '/code/beta', groupId: side.id }]);
    const { api, emit } = await withGroups(before);
    let resolveLate!: (value: GroupList) => void;
    api.listGroups.mockImplementationOnce(() => new Promise((resolve) => (resolveLate = resolve)));
    scanThreeRepos(emit);

    // The reload from that scan's end replies only after a Refresh has started.
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found('/code/alpha'), found('/code/beta'), found('/code/gamma'));
    await act(async () => resolveLate(after));
    expect(sectionNames('Work (1)')).toEqual(['beta']);
    expect(screen.queryByRole('button', { name: /^Side/ })).toBeNull();

    api.listGroups.mockResolvedValue(after);
    emit({ type: 'scanFinished' });
    expect(sectionNames('Work (0)')).toEqual([]);
    expect(sectionNames('Side (1)')).toEqual(['beta']);
  });

  const groupSelectOf = (name: string) =>
    within(screen.getAllByTestId('repo-card').find((card) => within(card).getByTestId('repo-name').textContent === name)!)
      .getByRole('combobox', { name: `Group for ${name}` });

  it("moves a card to the section chosen in its Group select, through the bridge", async () => {
    const { api } = await withGroups(list([work]));
    api.listGroups.mockResolvedValue(list([work], [{ realpath: '/code/beta', groupId: work.id }]));
    await chooseOption(groupSelectOf('beta'), work.name);
    expect(api.moveRepoToGroup.mock.calls).toEqual([['/code/beta', work.id]]);
    expect(sectionNames('Work (1)')).toEqual(['beta']);
    expect(groupSelectOf('beta').textContent).toBe(work.name);
  });

  it('shows a move made during a Refresh in the select at once, and moves the card when the Refresh ends', async () => {
    const { api, emit } = await withGroups(list([work]));
    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found('/code/alpha'), found('/code/beta'), found('/code/gamma'));
    api.listGroups.mockResolvedValue(list([work], [{ realpath: '/code/beta', groupId: work.id }]));
    await chooseOption(groupSelectOf('beta'), work.name);
    expect(groupSelectOf('beta').textContent).toBe(work.name);
    expect(sectionNames('Work (0)')).toEqual([]);

    emit({ type: 'scanFinished' });
    expect(sectionNames('Work (1)')).toEqual(['beta']);
  });

  it('renders a group name as literal text, with no element made from it', async () => {
    const name = '<img src=x onerror=alert(1)>';
    await withGroups(list([{ id: 'g-x', name }], [{ realpath: '/code/alpha', groupId: 'g-x' }]));
    expect(header(`${name} (1)`).textContent).toBe(`${name} (1)`);
    expect(document.querySelector('img')).toBeNull();
  });

  it('counts the shown repos across every section, collapsed or not', async () => {
    await withGroups(list([work, side], [{ realpath: '/code/beta', groupId: work.id }, { realpath: '/code/gamma', groupId: side.id }]));
    expect(counter()).toBe('3 of 3 repos');
    fireEvent.click(header('Work (1)'));
    expect(counter()).toBe('3 of 3 repos');

    fireEvent.change(searchBox(), { target: { value: 'a' } });
    fireEvent.click(changesBox());
    expect(counter()).toBe('1 of 3 repos');
    expect(header('Work (1)')).toBeTruthy();
    expect(header('Side (0)')).toBeTruthy();
    expect(header('Ungrouped (0)')).toBeTruthy();
  });
});

describe('group section menu', () => {
  const work = { id: 'g-work', name: 'Work' };
  const side = { id: 'g-side', name: 'Side' };
  const both: GroupList = { groups: [work, side], members: [{ realpath: '/code/beta', groupId: work.id }] };

  async function renderApp(groups: GroupList = both) {
    const fake = fakeApi();
    fake.api.listGroups.mockResolvedValue(groups);
    render(<App api={fake.api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(fake.emit);
    await settle();
    return fake;
  }

  const sectionOf = (id: string) => screen.getAllByTestId('repo-section').find((section) => section.dataset.sectionId === id)!;
  const sectionOrder = () => screen.getAllByTestId('repo-section').map((section) => section.dataset.sectionId);
  const menuButton = (name: string) => screen.getByRole('button', { name: `Group actions for ${name}` });
  const openMenu = (name: string) => fireEvent.keyDown(menuButton(name), { key: 'Enter' });
  const item = (name: string) => screen.getByRole('menuitem', { name });
  /** Opens the group's menu and chooses an item, then lets the call and its reload settle. */
  const choose = async (group: string, name: string) => {
    openMenu(group);
    await act(async () => void fireEvent.click(item(name)));
  };
  const field = () => screen.queryByRole<HTMLInputElement>('textbox', { name: /^New name for / });
  const headerError = (id: string) => within(sectionOf(id)).queryByRole('alert')?.textContent ?? null;

  it('shows a menu button named after each stored group, and none on Ungrouped', async () => {
    await renderApp();
    expect(within(sectionOf(work.id)).getAllByRole('button')[1]).toBe(menuButton('Work'));
    expect(within(sectionOf(side.id)).getAllByRole('button')[1]).toBe(menuButton('Side'));
    expect(screen.getAllByRole('button', { name: /^Group actions for / })).toHaveLength(2);
    expect(within(sectionOf('ungrouped')).queryAllByRole('button', { name: /^Group actions/ })).toEqual([]);
    expect(within(sectionOf('ungrouped')).getAllByRole('button')[0]!.textContent).toBe('Ungrouped (2)');
  });

  it('lists Rename, Move up, Move down and Delete, with Move up off on the first group and Move down off on the last', async () => {
    await renderApp();
    const items = () => screen.getAllByRole('menuitem').map((element) => element.textContent);
    const disabled = (name: string) => item(name).getAttribute('aria-disabled') === 'true';

    openMenu('Work');
    expect(items()).toEqual(['Rename', 'Move up', 'Move down', 'Delete']);
    expect([disabled('Rename'), disabled('Move up'), disabled('Move down'), disabled('Delete')]).toEqual([false, true, false, false]);
    fireEvent.keyDown(item('Rename'), { key: 'Escape' });
    expect(screen.queryAllByRole('menuitem')).toEqual([]);

    openMenu('Side');
    expect(items()).toEqual(['Rename', 'Move up', 'Move down', 'Delete']);
    expect([disabled('Rename'), disabled('Move up'), disabled('Move down'), disabled('Delete')]).toEqual([false, false, true, false]);
  });

  it('renames through a field in the header, and Enter calls renameGroup once', async () => {
    const { api } = await renderApp();
    await choose('Work', 'Rename');
    expect(field()!.value).toBe('Work');
    expect(field()!.getAttribute('aria-label')).toBe('New name for Work');
    expect(within(sectionOf(work.id)).getByRole('textbox')).toBe(field());
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('button', { name: 'Work (1)' })).toBeNull();

    api.listGroups.mockResolvedValue({ ...both, groups: [{ id: work.id, name: 'Job' }, side] });
    fireEvent.change(field()!, { target: { value: 'Job' } });
    await act(async () => {
      fireEvent.keyDown(field()!, { key: 'Enter' });
      fireEvent.keyDown(field()!, { key: 'Enter' });
    });
    expect(api.renameGroup.mock.calls).toEqual([[work.id, 'Job']]);
    expect(field()).toBeNull();
    expect(screen.getByRole('button', { name: 'Job (1)' })).toBeTruthy();
    expect(headerError(work.id)).toBeNull();
    expect(screen.queryByTestId('undo-message')).toBeNull();
  });

  it('restores the name on Escape and makes no call', async () => {
    const { api } = await renderApp();
    const loads = api.listGroups.mock.calls.length;
    await choose('Work', 'Rename');
    fireEvent.change(field()!, { target: { value: 'Job' } });
    fireEvent.keyDown(field()!, { key: 'Escape' });
    await settle();

    expect(field()).toBeNull();
    expect(screen.getByRole('button', { name: 'Work (1)' })).toBeTruthy();
    expect(api.renameGroup).not.toHaveBeenCalled();
    expect(api.listGroups.mock.calls.length).toBe(loads);
  });

  it.each([
    { error: 'duplicate-name' as const, message: 'A group with that name already exists.' },
    { error: 'invalid-name' as const, message: 'Enter a name of 1 to 60 characters.' },
  ])('keeps the field open and shows the $error error as text', async ({ error, message }) => {
    const { api } = await renderApp();
    api.renameGroup.mockResolvedValueOnce({ ok: false, error } as never);
    await choose('Work', 'Rename');
    fireEvent.change(field()!, { target: { value: 'Side' } });
    await act(async () => void fireEvent.keyDown(field()!, { key: 'Enter' }));

    expect(api.renameGroup).toHaveBeenCalledTimes(1);
    expect(field()!.value).toBe('Side');
    expect(headerError(work.id)).toBe(message);

    // Escape after the error restores the name and clears the message.
    fireEvent.keyDown(field()!, { key: 'Escape' });
    expect(field()).toBeNull();
    expect(headerError(work.id)).toBeNull();
  });

  it.each([
    { direction: 'up' as const, group: side, name: 'Side' },
    { direction: 'down' as const, group: work, name: 'Work' },
  ])('calls moveGroup once on Move $direction and shows the sections in the new order', async ({ direction, group, name }) => {
    const { api } = await renderApp();
    expect(sectionOrder()).toEqual([work.id, side.id, 'ungrouped']);
    api.listGroups.mockResolvedValue({ ...both, groups: [side, work] });
    await choose(name, direction === 'up' ? 'Move up' : 'Move down');

    expect(api.moveGroup.mock.calls).toEqual([[group.id, direction]]);
    expect(sectionOrder()).toEqual([side.id, work.id, 'ungrouped']);
    expect(screen.queryByTestId('undo-message')).toBeNull();
  });

  it('deletes at once, with no confirmation dialog, and shows the Undo message', async () => {
    const { api } = await renderApp();
    api.listGroups.mockResolvedValue({ groups: [side], members: [] });
    await choose('Work', 'Delete');

    expect(api.deleteGroup.mock.calls).toEqual([[work.id]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sectionOrder()).toEqual([side.id, 'ungrouped']);
    const message = screen.getByTestId('undo-message');
    expect(message.textContent).toContain('Deleted group Work');
    expect(within(message).getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it.each([
    {
      call: 'renameGroup' as const,
      act: async () => {
        await choose('Work', 'Rename');
        await act(async () => void fireEvent.keyDown(field()!, { key: 'Enter' }));
      },
    },
    { call: 'moveGroup' as const, act: () => choose('Work', 'Move down') },
    { call: 'deleteGroup' as const, act: () => choose('Work', 'Delete') },
  ])('loads the groups again and shows the error in the header when $call returns unknown-group', async ({ call, act: run }) => {
    const { api } = await renderApp();
    api[call].mockResolvedValueOnce({ ok: false, error: 'unknown-group' } as never);
    const loads = api.listGroups.mock.calls.length;
    await run();

    expect(api[call]).toHaveBeenCalledTimes(1);
    expect(api.listGroups.mock.calls.length).toBe(loads + 1);
    expect(headerError(work.id)).toBe('That group no longer exists.');
    expect(field()).toBeNull();
    expect(screen.queryByTestId('undo-message')).toBeNull();
  });

  it('shows a failure message in the header when the call throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = await renderApp();
    api.moveGroup.mockRejectedValueOnce(new Error('ipc down'));
    await choose('Work', 'Move down');

    expect(headerError(work.id)).toBe('Could not change the group. Try again.');
    expect(error).toHaveBeenCalledWith('Could not change the repo group', expect.any(Error));
    expect(sectionOrder()).toEqual([work.id, side.id, 'ungrouped']);
  });

  it.each([
    { case: 'Enter with isComposing', key: 'Enter', composing: { isComposing: true }, submits: false },
    { case: 'Enter with keyCode 229', key: 'Enter', composing: { keyCode: 229 }, submits: false },
    { case: 'Escape with isComposing', key: 'Escape', composing: { isComposing: true }, submits: false },
    { case: 'Escape with keyCode 229', key: 'Escape', composing: { keyCode: 229 }, submits: false },
    { case: 'a plain Enter', key: 'Enter', composing: {}, submits: true },
  ])('leaves the rename to the input method on $case, and submits only a plain Enter', async ({ key, composing, submits }) => {
    const { api } = await renderApp();
    await choose('Work', 'Rename');
    fireEvent.change(field()!, { target: { value: 'Job' } });
    await act(async () => void fireEvent.keyDown(field()!, { key, ...composing }));

    if (submits) {
      expect(api.renameGroup.mock.calls).toEqual([[work.id, 'Job']]);
    } else {
      // The field stays open with the draft, and nothing reaches main.
      expect(api.renameGroup).not.toHaveBeenCalled();
      expect(field()!.value).toBe('Job');
    }
  });

  it('keeps the draft and focuses the field when Rename is chosen again while editing', async () => {
    await renderApp();
    await choose('Work', 'Rename');
    fireEvent.change(field()!, { target: { value: 'Job' } });
    menuButton('Work').focus();
    await choose('Work', 'Rename');

    expect(field()!.value).toBe('Job');
    expect(document.activeElement).toBe(field());
  });

  it('ignores a second move or delete on a header while a change is out, and takes one once it ends', async () => {
    const { api } = await renderApp();
    let finish!: (result: { ok: true }) => void;
    api.moveGroup.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)) as never);
    await choose('Work', 'Move down');
    await choose('Work', 'Move down');
    await choose('Work', 'Delete');
    expect(api.moveGroup).toHaveBeenCalledTimes(1);
    expect(api.deleteGroup).not.toHaveBeenCalled();

    await act(async () => finish({ ok: true }));
    await choose('Side', 'Move up');
    await choose('Work', 'Delete');
    expect(api.moveGroup).toHaveBeenCalledTimes(2);
    expect(api.deleteGroup.mock.calls).toEqual([[work.id]]);
  });

  it('keeps the field open with a failure message when renameGroup throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = await renderApp();
    api.renameGroup.mockRejectedValueOnce(new Error('ipc down'));
    await choose('Work', 'Rename');
    fireEvent.change(field()!, { target: { value: 'Job' } });
    await act(async () => void fireEvent.keyDown(field()!, { key: 'Enter' }));

    expect(field()!.value).toBe('Job');
    expect(headerError(work.id)).toBe('Could not change the group. Try again.');
  });

  it('clears the header error when a later change succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = await renderApp();
    api.moveGroup.mockRejectedValueOnce(new Error('ipc down'));
    await choose('Work', 'Move down');
    expect(headerError(work.id)).toBe('Could not change the group. Try again.');

    await choose('Work', 'Move down');
    expect(api.moveGroup).toHaveBeenCalledTimes(2);
    expect(headerError(work.id)).toBeNull();
  });

  it('renders a group name in the menu label and the field as text only', async () => {
    const name = '<img src=x onerror=alert(1)>';
    await renderApp({ groups: [{ id: 'g-x', name }], members: [] });
    expect(menuButton(name)).toBeTruthy();
    await choose(name, 'Rename');
    expect(field()!.value).toBe(name);
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('select mode', () => {
  const work = { id: 'g-work', name: 'Work' };
  const grouped: GroupList = { groups: [work], members: [{ realpath: '/code/beta', groupId: work.id }] };

  async function renderApp(groups: GroupList = grouped) {
    const fake = fakeApi();
    fake.api.listGroups.mockResolvedValue(groups);
    render(<App api={fake.api} store={createScanStore()} />);
    await settle();
    scanThreeRepos(fake.emit);
    await settle();
    return fake;
  }

  const selectButton = () => screen.getByRole('button', { name: 'Select' });
  const cardBoxes = () =>
    screen.getAllByTestId('repo-card').flatMap((card) => within(card).queryAllByRole<HTMLInputElement>('checkbox'));
  const box = (name: string) =>
    within(
      screen.getAllByTestId('repo-card').find((card) => within(card).getByTestId('repo-name').textContent === name)!,
    ).getByRole<HTMLInputElement>('checkbox', { name });
  const bar = () => screen.queryByTestId('selection-bar');
  const barCount = () => within(bar()!).getByText(/ selected$/).textContent;
  const moveButton = () => within(bar()!).getByRole<HTMLButtonElement>('button', { name: 'Move to group' });
  const dialog = () => screen.queryByTestId('move-to-group-dialog');
  const groupCalls = (api: ReturnType<typeof fakeApi>['api']): unknown[] => [
    ...api.moveRepos.mock.calls,
    ...api.moveRepoToGroup.mock.calls,
    ...api.createGroupWithMembers.mock.calls,
    ...api.createGroup.mock.calls,
    ...api.deleteGroup.mock.calls,
    ...api.renameGroup.mock.calls,
    ...api.moveGroup.mock.calls,
    ...api.setFoldedSections.mock.calls,
    ...api.undoGroupChange.mock.calls,
  ];

  it('shows a checkbox named after the repo on every card in every section, Ungrouped included', async () => {
    await renderApp();
    expect(cardBoxes()).toEqual([]);
    expect(bar()).toBeNull();
    expect(selectButton().getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(selectButton());
    expect(selectButton().getAttribute('aria-pressed')).toBe('true');
    const workSection = screen.getAllByTestId('repo-section').find((section) => section.dataset.sectionId === work.id)!;
    expect(within(workSection).getAllByRole('checkbox').map((input) => input.getAttribute('aria-label'))).toEqual([
      'beta',
    ]);
    expect(cardBoxes().map((input) => input.getAttribute('aria-label'))).toEqual(['beta', 'alpha', 'gamma']);
    expect(cardBoxes().every((input) => !input.checked)).toBe(true);
  });

  it('shows the box with no groups too, where the list has no sections', async () => {
    await renderApp({ groups: [], members: [] });
    fireEvent.click(selectButton());
    expect(cardBoxes().map((input) => input.getAttribute('aria-label'))).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('counts the checked repos and disables Move to group while none is checked', async () => {
    await renderApp();
    fireEvent.click(selectButton());
    expect(barCount()).toBe('0 selected');
    expect(moveButton().disabled).toBe(true);
    expect(within(bar()!).getByRole('button', { name: 'Cancel' })).toBeTruthy();

    fireEvent.click(box('alpha'));
    expect(barCount()).toBe('1 selected');
    expect(moveButton().disabled).toBe(false);
    fireEvent.click(box('beta'));
    expect(barCount()).toBe('2 selected');
    expect([box('alpha').checked, box('beta').checked, box('gamma').checked]).toEqual([true, true, false]);

    fireEvent.click(box('alpha'));
    fireEvent.click(box('beta'));
    expect(barCount()).toBe('0 selected');
    expect(moveButton().disabled).toBe(true);
  });

  it('opens the Move to group dialog with every checked repo and ends select mode when the move succeeds', async () => {
    const { api } = await renderApp();
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(box('gamma'));
    fireEvent.click(moveButton());

    const shown = dialog()!;
    expect(within(shown).getByRole('heading').textContent).toBe('Move 2 repos to a group');
    fireEvent.click(within(shown).getByRole('radio', { name: work.name }));
    await act(async () => void fireEvent.click(within(shown).getByRole('button', { name: 'Move' })));

    expect(api.moveRepos.mock.calls).toEqual([[['/code/alpha', '/code/gamma'], work.id]]);
    expect(dialog()).toBeNull();
    expect(bar()).toBeNull();
    expect(cardBoxes()).toEqual([]);
    expect(selectButton().getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps select mode and the checked repos when the dialog is closed without a move', async () => {
    const { api } = await renderApp();
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(moveButton());
    await act(async () => void fireEvent.click(within(dialog()!).getByRole('button', { name: 'Cancel' })));

    expect(dialog()).toBeNull();
    expect(barCount()).toBe('1 selected');
    expect(box('alpha').checked).toBe(true);
    expect(groupCalls(api)).toEqual([]);
  });

  it('keeps select mode when main refuses the move', async () => {
    const { api } = await renderApp();
    api.moveRepos.mockResolvedValueOnce({ ok: false, error: 'unknown-repo' });
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(moveButton());
    fireEvent.click(within(dialog()!).getByRole('radio', { name: work.name }));
    await act(async () => void fireEvent.click(within(dialog()!).getByRole('button', { name: 'Move' })));

    expect(dialog()).not.toBeNull();
    expect(barCount()).toBe('1 selected');
  });

  it('does not end select mode when a later single-card move from the Group list succeeds', async () => {
    const { api } = await renderApp();
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(moveButton());
    await act(async () => void fireEvent.click(within(dialog()!).getByRole('button', { name: 'Cancel' })));

    // "New group…" in a card's Group list opens the same dialog for that card alone.
    await chooseOption(screen.getByRole('combobox', { name: 'Group for gamma' }), 'New group…');
    fireEvent.change(within(dialog()!).getByRole('textbox', { name: 'New group' }), { target: { value: 'Side' } });
    await act(async () => void fireEvent.click(within(dialog()!).getByRole('button', { name: 'Create and move' })));

    expect(api.createGroupWithMembers.mock.calls).toEqual([['Side', ['/code/gamma']]]);
    expect(barCount()).toBe('1 selected');
  });

  it('ends select mode on Cancel, removes every checkbox and makes no groups call', async () => {
    const { api } = await renderApp();
    const loads = api.listGroups.mock.calls.length;
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Cancel' }));
    await settle();

    expect(bar()).toBeNull();
    expect(cardBoxes()).toEqual([]);
    expect(groupCalls(api)).toEqual([]);
    expect(api.listGroups.mock.calls.length).toBe(loads);

    // Leaving select mode forgets the checked repos.
    fireEvent.click(selectButton());
    expect(barCount()).toBe('0 selected');
    expect(box('alpha').checked).toBe(false);
  });

  it('ends select mode and forgets the checked repos when Select is pressed again', async () => {
    await renderApp();
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(selectButton());
    expect(bar()).toBeNull();
    expect(cardBoxes()).toEqual([]);
    fireEvent.click(selectButton());
    expect(barCount()).toBe('0 selected');
  });

  it('drops a checked repo that a Refresh no longer finds, once the Refresh ends', async () => {
    const { emit } = await renderApp();
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(box('beta'));
    expect(barCount()).toBe('2 selected');

    emit({ type: 'scanStarted', roots: ['/code'], scanId: 2 }, found('/code/alpha'), found('/code/gamma'));
    expect(barCount()).toBe('2 selected');
    emit({ type: 'scanFinished' });
    await settle();
    expect(barCount()).toBe('1 selected');
    expect(box('alpha').checked).toBe(true);

    // The repo coming back later starts unchecked.
    scanThreeRepos(emit);
    await settle();
    expect(box('beta').checked).toBe(false);
    expect(barCount()).toBe('1 selected');
  });

  it('keeps a checked repo that the search or a filter hides in the count and in the move', async () => {
    const { api } = await renderApp();
    fireEvent.click(selectButton());
    fireEvent.click(box('alpha'));
    fireEvent.click(box('beta'));

    fireEvent.change(searchBox(), { target: { value: 'beta' } });
    expect(listedNames()).toEqual(['beta']);
    expect(barCount()).toBe('2 selected');
    fireEvent.change(searchBox(), { target: { value: '' } });

    fireEvent.click(changesBox());
    expect(listedNames()).toEqual(['beta']);
    expect(barCount()).toBe('2 selected');

    fireEvent.click(changesBox());
    fireEvent.click(typeToggle('Node'));
    expect(listedNames()).toEqual(['beta']);
    expect(barCount()).toBe('2 selected');

    fireEvent.click(moveButton());
    fireEvent.click(within(dialog()!).getByRole('radio', { name: 'Ungrouped' }));
    await act(async () => void fireEvent.click(within(dialog()!).getByRole('button', { name: 'Move' })));
    expect(api.moveRepos.mock.calls).toEqual([[['/code/alpha', '/code/beta'], null]]);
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

describe('waiting line', () => {
  const PREFS: ListPrefs = { sort: 'name', filter: 'all', typeFilter: [] };

  function renderList(waitingCount: number, onOpenJobs = vi.fn(), finishedRoots: string[] | null = null) {
    render(
      <RepoList
        entries={[]}
        rootErrors={[]}
        folderErrors={new Map()}
        finishedRoots={finishedRoots}
        lastFinishedScanRepos={[]}
        finding
        prefs={PREFS}
        onPrefsChange={() => {}}
        foldedSections={[]}
        onFoldedSectionsChange={() => {}}
        onAddRoot={async () => null}
        onOpenSettings={() => {}}
        waitingCount={waitingCount}
        onOpenJobs={onOpenJobs}
      />,
    );
    return onOpenJobs;
  }
  const line = () => screen.queryByTestId('jobs-waiting-line');

  it('shows no line when no job waits', () => {
    renderList(0);
    expect(line()).toBeNull();
    expect(screen.queryByText(/waiting for your answer/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Jobs' })).toBeNull();
  });

  it('says "1 job is" for one waiting job', () => {
    renderList(1);
    expect(within(line()!).getByText('1 job is waiting for your answer')).toBeTruthy();
  });

  it.each([2, 3])('says "%i jobs are" for more than one waiting job', (n) => {
    renderList(n);
    expect(within(line()!).getByText(`${n} jobs are waiting for your answer`)).toBeTruthy();
  });

  it('puts the line above the search box and the list', () => {
    renderList(3);
    const following = line()!.compareDocumentPosition(searchBox());
    expect(following & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line()!.compareDocumentPosition(screen.getByLabelText('Finding repositories')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the line above an empty state too', () => {
    renderList(2, vi.fn(), []);
    expect(within(line()!).getByText('2 jobs are waiting for your answer')).toBeTruthy();
  });

  it('calls onOpenJobs when the user presses Open Jobs', () => {
    const onOpenJobs = renderList(3);
    fireEvent.click(within(line()!).getByRole('button', { name: 'Open Jobs' }));
    expect(onOpenJobs).toHaveBeenCalledTimes(1);
  });
});
