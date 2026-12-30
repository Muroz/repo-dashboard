// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RepoDashboardApi, ScanEvent, Theme } from '../../../shared/types';
import { App } from '../../App';
import { selectListView } from '../../selectors/listView';
import { createScanStore } from '../../store/scanStore';

const CODING = '/home/me/Coding';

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

function fakeApi() {
  let listener: ((event: ScanEvent) => void) | null = null;
  const api = {
    startScan: vi.fn(),
    onScanEvent: vi.fn((next: (event: ScanEvent) => void) => {
      listener = next;
      return () => {
        listener = null;
      };
    }),
    getListPrefs: vi.fn(async () => ({ sort: 'name' as const, filter: 'all' as const, typeFilter: [] })),
    updateListPrefs: vi.fn(async () => ({ sort: 'name' as const, filter: 'all' as const, typeFilter: [] })),
    openInVSCode: vi.fn(async () => ({ ok: true as const })),
    revealInFinder: vi.fn(async () => ({ ok: true as const })),
    openTerminal: vi.fn(async () => ({ ok: true as const })),
    getScanSettings: vi.fn(async () => ({ roots: [CODING], ignorePatterns: [], skipList: [] })),
    addRootViaPicker: vi.fn(async (): Promise<string[] | null> => null),
    removeRoot: vi.fn(async () => []),
    addIgnorePattern: vi.fn(async () => ({ ok: true as const, list: [] })),
    removeIgnorePattern: vi.fn(async () => []),
    addSkipEntry: vi.fn(async () => ({ ok: true as const, list: [] })),
    removeSkipEntry: vi.fn(async () => []),
    resetSkipList: vi.fn(async () => []),
    getFetchOnRefresh: vi.fn(async () => false),
    setFetchOnRefresh: vi.fn(async (on: boolean) => on),
    getNotes: vi.fn(async () => []),
    saveNote: vi.fn(async () => ({ ok: true as const, note: null })),
    listOrphanedNotes: vi.fn(async () => []),
    reattachNote: vi.fn(async () => ({ ok: false as const, code: 'FAILED' as const })),
    deleteOrphanedNote: vi.fn(async () => ({ ok: true as const })),
    getCommitsBetween: vi.fn(async () => ({ ok: true as const, commits: [] })),
    getAllowFastForward: vi.fn(async () => false),
    setAllowFastForward: vi.fn(async (on: boolean) => on),
    onHostCounts: vi.fn(() => () => {}),
    getShowHostCounts: vi.fn(async () => false),
    setShowHostCounts: vi.fn(async (on: boolean) => on),
    getTheme: vi.fn(async () => 'system' as const),
    setTheme: vi.fn(async (theme: Theme) => theme),
    openNoteLink: vi.fn(async () => ({ ok: true as const })),
    fastForward: vi.fn(async () => ({ ok: false as const, code: 'DISABLED' as const, message: 'off' })),
    getWorktreeDetails: vi.fn(async () => ({ ok: false as const, code: 'FAILED' as const, message: 'off' })),
    cancelWorktreeDetails: vi.fn(async () => {}),
    listGroups: vi.fn(async () => ({ groups: [], members: [] })),
    createGroup: vi.fn(async () => CHANGED),
    renameGroup: vi.fn(async () => ({ ok: true as const })),
    deleteGroup: vi.fn(async () => CHANGED),
    moveRepoToGroup: vi.fn(async () => CHANGED),
    moveGroup: vi.fn(async () => ({ ok: true as const })),
    moveRepos: vi.fn(async () => CHANGED),
    createGroupWithMembers: vi.fn(async () => CHANGED),
    undoGroupChange: vi.fn(async () => ({ ok: true as const })),
    setFoldedSections: vi.fn(async (keys: string[]) => ({ ok: true as const, list: keys })),
    getFoldedSections: vi.fn(async (): Promise<string[]> => []),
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
  return { api, emit };
}

function found(id: string): ScanEvent {
  const name = id.split('/').pop() ?? id;
  return { type: 'repoFound', id, name, path: id, realpath: id, displayPath: id, maybeWorktree: false };
}

const missing = (path: string): ScanEvent => ({
  type: 'rootError',
  path,
  code: 'ENOENT',
  message: `ENOENT: no such file or directory, realpath '${path}'`,
});

async function renderApp() {
  const { api, emit } = fakeApi();
  render(<App api={api} store={createScanStore()} />);
  await act(async () => {});
  return { api, emit };
}

const addRootPrompt = () => screen.queryByRole('region', { name: 'Add a root folder' });
const noReposState = () => screen.queryByRole('region', { name: 'No repositories' });
const repoList = () => screen.queryByRole('list', { name: 'Repositories' });
const addButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Add root folder' });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('add-root empty state', () => {
  it('shows the prompt, and no error banner, when the only root is missing', async () => {
    const { emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [CODING] }, missing(CODING), { type: 'scanFinished' });

    const prompt = addRootPrompt();
    expect(prompt).not.toBeNull();
    expect(prompt!.textContent).toMatch(/add a root folder/i);
    expect(prompt!.textContent).toContain(CODING);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Cannot scan/)).toBeNull();
    expect(repoList()).toBeNull();
    expect(noReposState()).toBeNull();
  });

  it('shows the same prompt when there are no roots', async () => {
    const { emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [] }, { type: 'scanFinished' });

    expect(addRootPrompt()!.textContent).toMatch(/You have no root folders/);
    expect(addButton()).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(repoList()).toBeNull();
  });

  it('shows the prompt when several roots are all missing', async () => {
    const { emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [CODING, '/gone'] }, missing(CODING), missing('/gone'), { type: 'scanFinished' });
    expect(addRootPrompt()!.textContent).toMatch(/None of your root folders exist/);
  });

  it('waits for the first scan to finish before showing any empty state', async () => {
    const { emit } = await renderApp();
    expect(addRootPrompt()).toBeNull();
    emit({ type: 'scanStarted', roots: [CODING] }, missing(CODING));
    expect(addRootPrompt()).toBeNull();
    emit({ type: 'scanFinished' });
    expect(addRootPrompt()).not.toBeNull();
  });

  it('opens the folder picker over IPC and links to Settings', async () => {
    const { api, emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [CODING] }, missing(CODING), { type: 'scanFinished' });

    await act(async () => {
      fireEvent.click(addButton());
    });
    expect(api.addRootViaPicker).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('link', { name: 'Open Settings' }));
    expect(screen.getByRole('button', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('region', { name: 'Roots' })).toBeTruthy();
  });

  it('replaces the prompt with the repos that the scan after a chosen folder finds', async () => {
    const { api, emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [CODING] }, missing(CODING), { type: 'scanFinished' });
    api.addRootViaPicker.mockResolvedValueOnce([CODING, '/work']);
    const settingsReads = api.getScanSettings.mock.calls.length;

    await act(async () => {
      fireEvent.click(addButton());
    });
    // Main starts the scan itself after saving the root, so the renderer sends
    // no request beyond the one on mount.
    expect(api.startScan).toHaveBeenCalledTimes(1);
    // Settings reads the roots again, so it lists the new one.
    expect(api.getScanSettings.mock.calls.length).toBe(settingsReads + 1);

    emit({ type: 'scanStarted', roots: [CODING, '/work'] }, missing(CODING), found('/work/app'));
    emit({ type: 'discoveryFinished' });
    expect(addRootPrompt()).toBeNull();
    expect(within(repoList()!).getByTestId('repo-name').textContent).toBe('app');
    emit({ type: 'scanFinished' });
    expect(addRootPrompt()).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(CODING);
  });

  it('stays in place when the user cancels the picker', async () => {
    const { api, emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [CODING] }, missing(CODING), { type: 'scanFinished' });
    const settingsReads = api.getScanSettings.mock.calls.length;

    await act(async () => {
      fireEvent.click(addButton());
    });

    expect(api.addRootViaPicker).toHaveBeenCalledTimes(1);
    expect(addRootPrompt()).not.toBeNull();
    expect(addButton().disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.getScanSettings.mock.calls.length).toBe(settingsReads);
  });

  it('says so when adding the folder fails, and lets the user try again', async () => {
    const { api, emit } = await renderApp();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    emit({ type: 'scanStarted', roots: [] }, { type: 'scanFinished' });
    api.addRootViaPicker.mockRejectedValueOnce(new Error('disk full'));

    await act(async () => {
      fireEvent.click(addButton());
    });

    expect(screen.getByRole('alert').textContent).toBe('Could not add the folder. Try again.');
    expect(error).toHaveBeenCalledWith('Could not add root', expect.any(Error));
    expect(addButton().disabled).toBe(false);
  });

  it('disables the button while the picker is open', async () => {
    const { api, emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [] }, { type: 'scanFinished' });
    let close!: (roots: string[] | null) => void;
    api.addRootViaPicker.mockImplementationOnce(() => new Promise((resolve) => (close = resolve)));

    fireEvent.click(addButton());
    expect(addButton().disabled).toBe(true);
    await act(async () => close(null));
    expect(addButton().disabled).toBe(false);
  });
});

describe('no-repos empty state', () => {
  it('says no repositories were found when every root exists but holds none', async () => {
    const { emit } = await renderApp();
    emit({ type: 'scanStarted', roots: [CODING] }, { type: 'scanFinished' });

    expect(noReposState()!.textContent).toContain('No repositories found in your roots');
    expect(addRootPrompt()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add root folder' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Settings' })).toBeTruthy();
  });
});

// A first list shows only at `discoveryFinished`, but a repo found before then
// already means the roots are not empty, whichever empty state showed last.
describe('an empty state followed by a scan that finds repos', () => {
  it.each([
    { name: 'no roots', before: [{ type: 'scanStarted', roots: [] }] },
    { name: 'the only root missing', before: [{ type: 'scanStarted', roots: [CODING] }, missing(CODING)] },
    { name: 'every root empty', before: [{ type: 'scanStarted', roots: [CODING] }] },
  ] satisfies { name: string; before: ScanEvent[] }[])(
    'shows no prompt between repoFound and discoveryFinished after $name',
    async ({ before }) => {
      const { emit } = await renderApp();
      emit(...before, { type: 'scanFinished' });
      expect(addRootPrompt() ?? noReposState()).not.toBeNull();

      emit({ type: 'scanStarted', roots: [CODING, '/work'] }, missing(CODING), found('/work/app'));
      expect(addRootPrompt()).toBeNull();
      expect(noReposState()).toBeNull();
      expect(screen.getByRole('status', { name: 'Finding repositories' })).toBeTruthy();

      emit({ type: 'discoveryFinished' });
      expect(addRootPrompt()).toBeNull();
      expect(within(repoList()!).getByTestId('repo-name').textContent).toBe('app');
    },
  );
});

describe('a missing root next to a root with repos', () => {
  it('lists the repos and shows only the inline error for the missing root', async () => {
    const { emit } = await renderApp();
    emit(
      { type: 'scanStarted', roots: [CODING, '/work'] },
      missing(CODING),
      found('/work/app'),
      { type: 'scanFinished' },
    );

    expect(addRootPrompt()).toBeNull();
    expect(noReposState()).toBeNull();
    expect(within(repoList()!).getByTestId('repo-name').textContent).toBe('app');
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toContain(`Cannot scan ${CODING}`);
  });
});

describe('selectListView', () => {
  const entry = { id: '/work/app', name: 'app', path: '/work/app', displayPath: '/work/app', status: 'loading' as const };
  const enoent = { path: CODING, code: 'ENOENT', message: '' };

  it.each([
    { name: 'no scan finished yet', input: { entries: [], rootErrors: [], finishedRoots: null }, view: 'list' },
    { name: 'no roots', input: { entries: [], rootErrors: [], finishedRoots: [] }, view: 'add-root' },
    { name: 'the only root missing', input: { entries: [], rootErrors: [enoent], finishedRoots: [CODING] }, view: 'add-root' },
    {
      name: 'a missing root with repos from another',
      input: { entries: [entry], rootErrors: [enoent], finishedRoots: [CODING, '/work'] },
      view: 'list',
    },
    {
      name: 'the only root unreadable, not missing',
      input: { entries: [], rootErrors: [{ ...enoent, code: 'EACCES' }], finishedRoots: [CODING] },
      view: 'list',
    },
    {
      name: 'one root missing and another empty',
      input: { entries: [], rootErrors: [enoent], finishedRoots: [CODING, '/work'] },
      view: 'list',
    },
    { name: 'every root read and empty', input: { entries: [], rootErrors: [], finishedRoots: [CODING] }, view: 'no-repos' },
    { name: 'repos found', input: { entries: [entry], rootErrors: [], finishedRoots: [CODING] }, view: 'list' },
  ] as const)('gives $view for $name', ({ input, view }) => {
    expect(selectListView(input)).toBe(view);
  });

  // Each code a sole root's realpath or readdir can fail with.
  it.each([
    { code: 'ENOENT', view: 'add-root' },
    { code: 'ENOTDIR', view: 'add-root' },
    { code: 'ELOOP', view: 'add-root' },
    { code: 'EACCES', view: 'list' },
    { code: 'EPERM', view: 'list' },
    { code: 'EIO', view: 'list' },
    { code: 'ECHANGED', view: 'list' },
    { code: 'UNKNOWN', view: 'list' },
  ] as const)('gives $view when the only root fails with $code', ({ code, view }) => {
    expect(selectListView({ entries: [], rootErrors: [{ ...enoent, code }], finishedRoots: [CODING] })).toBe(view);
  });
});
