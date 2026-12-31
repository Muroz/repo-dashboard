// @vitest-environment jsdom

import './notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GroupList,
  HostCountsMessage,
  NoteRecord,
  PluginCardResult,
  PluginContributions,
  PluginJobRecord,
  PluginJobsApi,
  PluginJobUpdate,
  PluginRecord,
  PluginRunResult,
  PluginsApi,
  PluginStatus,
  RepoDashboardApi,
  RepoGroup,
  ScanEvent,
  WorktreeDetailsResult,
  WorktreeRef,
} from '../shared/types';
import { App } from './App';
import { chooseOption } from './components/selectTesting';
import { PAGE_UNREACHABLE_MESSAGE } from './plugins/PluginNavPage';
import { createPluginStore, type EnabledPlugin } from './store/pluginStore';

afterEach(cleanup);

// Marks where App puts the help provider; the real provider renders nothing of its own while closed.
vi.mock('./components/FetchHelpDialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./components/FetchHelpDialog')>();
  return {
    ...actual,
    FetchHelpProvider: ({ children }: { children: ReactNode }) => (
      <div data-testid="fetch-help-provider">
        <actual.FetchHelpProvider>{children}</actual.FetchHelpProvider>
      </div>
    ),
  };
});

describe('App help dialog', () => {
  it('wraps all of its content in one FetchHelpProvider', () => {
    render(<App api={api} />);
    const providers = screen.getAllByTestId('fetch-help-provider');
    expect(providers).toHaveLength(1);
    expect(providers[0]!.firstElementChild?.tagName).toBe('MAIN');
  });
});

const pending = () => new Promise<never>(() => {});

// No plugin is enabled, so the list never waits for `contributions()`, which
// stays pending.
const basePlugins: PluginsApi = {
  list: async () => [],
  summaries: async () => [],
  pick: pending,
  review: pending,
  confirmWarning: pending,
  approve: pending,
  disable: pending,
  remove: pending,
  openLink: pending,
  openPage: pending,
  cachedPage: pending,
  contributions: pending,
  onCardResult: () => () => {},
};

// App's jobs store listens for pushes and lists the records on mount.
const baseJobs: PluginJobsApi = {
  runAction: pending,
  answer: pending,
  cancel: pending,
  message: pending,
  openJob: pending,
  listJobs: pending,
  setVisibleJobs: async () => undefined,
  markJobOpened: pending,
  onJobUpdate: () => () => {},
};

// Every async call stays pending, so the test sees only the first render. The
// counts setting and the folded sections answer, because the list waits for them.
const api = new Proxy({} as RepoDashboardApi, {
  get: (_target, name) => {
    if (name === 'onScanEvent' || name === 'onHostCounts' || name === 'onNavigateBack') return () => () => {};
    if (name === 'startScan') return () => {};
    if (name === 'getShowHostCounts') return async () => false;
    if (name === 'getFoldedSections') return async () => [];
    if (name === 'plugins') return basePlugins;
    if (name === 'jobs') return baseJobs;
    return pending;
  },
});

describe('App note links', () => {
  it('opens a link in an orphaned note through the preload bridge', async () => {
    const note: NoteRecord = {
      id: 'n1',
      realpath: '/old/app',
      normalizedOriginUrl: null,
      lastKnownPath: '/old/app',
      lastKnownRemote: null,
      text: 'See [docs](https://example.com/docs)',
      updatedAt: '2026-11-01T00:00:00.000Z',
      orphaned: true,
    };
    const openNoteLink = vi.fn(async () => ({ ok: true as const }));
    const withNotes = new Proxy(api, {
      get: (target, name, receiver) => {
        if (name === 'listOrphanedNotes') return async () => [note];
        if (name === 'openNoteLink') return openNoteLink;
        return Reflect.get(target, name, receiver);
      },
    });
    render(<App api={withNotes} />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Orphaned notes' }));
    await act(async () => {});
    const link = within(screen.getByTestId('orphan-text')).getByRole('link', { name: 'docs' });
    expect(fireEvent.click(link)).toBe(false);
    expect(openNoteLink).toHaveBeenCalledWith('https://example.com/docs');
  });
});

describe('App worktree rows', () => {
  it('reads a row through the preload bridge and keeps it open across a Refresh', async () => {
    let send: (event: ScanEvent) => void = () => {};
    const getWorktreeDetails = vi.fn(
      async (_ref: WorktreeRef): Promise<WorktreeDetailsResult> => ({
        ok: false,
        code: 'FAILED',
        message: 'git status failed',
      }),
    );
    const withScan = new Proxy(api, {
      get: (target, name, receiver) => {
        if (name === 'onScanEvent') {
          return (listener: (event: ScanEvent) => void) => {
            send = listener;
            return () => {};
          };
        }
        if (name === 'getWorktreeDetails') return getWorktreeDetails;
        // The list waits for the first group load before it shows entries.
        if (name === 'listGroups') return async () => ({ groups: [], members: [] });
        return Reflect.get(target, name, receiver);
      },
    });
    const repo = '/code/app';
    const tree = '/code/app-feature';
    const scan = () => {
      send({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
      send({ type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false });
      send({
        type: 'repoDetails',
        scanId: 1,
        id: repo,
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
          remoteUrl: null,
          webPageUrl: null,
          normalizedRemoteUrl: null,
          worktrees: [{ path: tree, branch: 'feature', prunable: false, missing: false }],
          projectTypes: [],
        },
      });
      send({ type: 'scanFinished' });
    };
    render(<App api={withScan} />);
    await act(async () => scan());

    fireEvent.click(screen.getByRole('button', { name: 'Current worktrees' }));
    const toggle =() => screen.getByRole('button', { name: `Details for worktree ${tree}` });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await act(async () => fireEvent.click(toggle()));
    expect(getWorktreeDetails.mock.calls).toEqual([[{ repoId: repo, index: 0 }]]);
    expect(screen.getByRole('alert').textContent).toBe('git status failed');

    await act(async () => scan());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(getWorktreeDetails.mock.calls).toEqual([[{ repoId: repo, index: 0 }], [{ repoId: repo, index: 0 }]]);
  });
});

describe('App web page link', () => {
  it("opens a repo's web page through the preload bridge", async () => {
    let send: (event: ScanEvent) => void = () => {};
    const openRepoWebPage = vi.fn(async () => ({ ok: true as const }));
    const withScan = new Proxy(api, {
      get: (target, name, receiver) => {
        if (name === 'onScanEvent') {
          return (listener: (event: ScanEvent) => void) => {
            send = listener;
            return () => {};
          };
        }
        if (name === 'openRepoWebPage') return openRepoWebPage;
        // The list waits for the first group load before it shows entries.
        if (name === 'listGroups') return async () => ({ groups: [], members: [] });
        return Reflect.get(target, name, receiver);
      },
    });
    const repo = '/code/app';
    render(<App api={withScan} />);
    await act(async () => {
      send({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
      send({ type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false });
      send({
        type: 'repoDetails',
        scanId: 1,
        id: repo,
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
          remoteUrl: 'https://github.com/bob/app.git',
          webPageUrl: 'https://github.com/bob/app',
          normalizedRemoteUrl: 'github.com/bob/app',
          worktrees: [],
          projectTypes: [],
        },
      });
      send({ type: 'scanFinished' });
    });

    await act(async () => void fireEvent.click(screen.getByTestId('web-page-link')));
    expect(openRepoWebPage.mock.calls).toEqual([[repo]]);
  });
});

describe('App issue and pull request counts', () => {
  const REPO = '/code/app';

  function renderApp(getShowHostCounts: RepoDashboardApi['getShowHostCounts']) {
    let send: (event: ScanEvent) => void = () => {};
    let sendCounts: (message: HostCountsMessage) => void = () => {};
    const unsubscribeCounts = vi.fn();
    const answers: Partial<RepoDashboardApi> = {
      onScanEvent: (listener) => {
        send = listener;
        return () => {};
      },
      onHostCounts: (callback) => {
        sendCounts = callback;
        return unsubscribeCounts;
      },
      getShowHostCounts,
      setShowHostCounts: async (on) => on,
      listGroups: async () => ({ groups: [], members: [] }),
      getFoldedSections: async () => [],
      getScanSettings: async () => ({ roots: ['/code'], ignorePatterns: [], skipList: [] }),
      getFetchOnRefresh: async () => false,
      getAllowFastForward: async () => false,
      getTheme: async () => 'system',
      openRepoHostList: vi.fn(async () => ({ ok: true as const })),
    };
    const { unmount } = render(
      <App api={new Proxy(api, { get: (target, name) => Reflect.get(answers, name) ?? Reflect.get(target, name) })} />,
    );
    const scan = (scanId: number) =>
      act(async () => {
        send({ type: 'scanStarted', roots: ['/code'], scanId });
        send({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: REPO, maybeWorktree: false });
        send({
          type: 'repoDetails',
          scanId,
          id: REPO,
          details: {
            head: { kind: 'branch', name: 'main' },
            changes: { staged: 0, modified: 0, untracked: 0 },
            upstream: null,
            lastCommit: null,
            remoteUrl: 'https://github.com/bob/app.git',
            webPageUrl: 'https://github.com/bob/app',
            normalizedRemoteUrl: 'github.com/bob/app',
            worktrees: [],
            projectTypes: [],
          },
        });
        send({ type: 'scanFinished' });
      });
    const counts = (scanId: number) =>
      act(async () =>
        sendCounts({ scanId, realpath: REPO, remoteUrl: 'github.com/bob/app', result: { kind: 'OK', issues: 4, pulls: 2 } }),
      );
    return { scan, counts, unmount, unsubscribeCounts, openRepoHostList: answers.openRepoHostList };
  }

  const slot = () => screen.queryByTestId('host-counts');

  it('reach the card from the preload bridge, open through it, and clear when a scan starts', async () => {
    const { scan, counts, openRepoHostList, unmount, unsubscribeCounts } = renderApp(async () => true);
    await scan(1);
    expect(slot()?.textContent).toBe('');
    await counts(1);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Issues 4' })));
    expect(vi.mocked(openRepoHostList!).mock.calls).toEqual([[REPO, 'issues']]);

    await scan(2);
    expect(slot()?.textContent).toBe('');
    unmount();
    expect(unsubscribeCounts).toHaveBeenCalledTimes(1);
  });

  it('hold the list back until the setting is known, so no slot appears on a shown card', async () => {
    let answer: (on: boolean) => void = () => {};
    const { scan } = renderApp(() => new Promise((resolve) => (answer = resolve)));
    await scan(1);
    expect(screen.queryByTestId('repo-card')).toBeNull();
    await act(async () => answer(true));
    expect(screen.getByTestId('repo-card').contains(slot())).toBe(true);
  });

  it('have no slot when the setting cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { scan } = renderApp(async () => Promise.reject(new Error('ipc down')));
    await scan(1);
    expect(screen.getByTestId('repo-card')).toBeTruthy();
    expect(slot()).toBeNull();
    error.mockRestore();
  });

  it('show and hide their slot when the setting changes in Settings', async () => {
    const { scan } = renderApp(async () => false);
    await scan(1);
    expect(slot()).toBeNull();
    const nav = within(screen.getByRole('navigation', { name: 'Views' }));
    fireEvent.click(nav.getByRole('button', { name: 'Settings' }));
    const toggle = screen.getByRole('switch', { name: 'Show issue and pull request counts' });
    await act(async () => void fireEvent.click(toggle));
    expect(slot()).not.toBeNull();
    await act(async () => void fireEvent.click(toggle));
    expect(slot()).toBeNull();
  });
});

describe('App groups', () => {
  it('shows a group added in Settings as a section, and moves a repo into it from its card', async () => {
    let send: (event: ScanEvent) => void = () => {};
    const groups: RepoGroup[] = [];
    let members: GroupList['members'] = [];
    const answers: Partial<RepoDashboardApi> = {
      onScanEvent: (listener) => {
        send = listener;
        return () => {};
      },
      getScanSettings: async () => ({ roots: ['/code'], ignorePatterns: [], skipList: [] }),
      getFetchOnRefresh: async () => false,
      getAllowFastForward: async () => false,
      getShowHostCounts: async () => false,
      getTheme: async () => 'system',
      listGroups: async () => ({ groups: [...groups], members }),
      getFoldedSections: async () => [],
      createGroup: async (name) => {
        groups.push({ id: 'g1', name });
        return { ok: true, changeToken: 'create', undoMs: 10_000 };
      },
      moveRepoToGroup: async (realpath, groupId) => {
        members = groupId === null ? [] : [{ realpath, groupId }];
        return { ok: true, changeToken: 'move', undoMs: 10_000 };
      },
    };
    render(<App api={new Proxy(api, { get: (target, name) => Reflect.get(answers, name) ?? Reflect.get(target, name) })} />);
    await act(async () => {
      send({ type: 'scanStarted', roots: ['/code'] });
      send({ type: 'repoFound', id: '/code/app', name: 'app', path: '/code/app', realpath: '/code/app', displayPath: '/code/app', maybeWorktree: false });
      send({ type: 'scanFinished' });
    });
    expect(screen.queryByTestId('repo-section')).toBeNull();

    const nav = within(screen.getByRole('navigation', { name: 'Views' }));
    fireEvent.click(nav.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New group name' }), { target: { value: 'Work' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add group' })));

    fireEvent.click(nav.getByRole('button', { name: 'Repos' }));
    expect(screen.getByRole('button', { name: 'Work (0)' })).toBeTruthy();

    await chooseOption(screen.getByRole('combobox', { name: 'Group for app' }), 'Work');
    expect(screen.getByRole('button', { name: 'Work (1)' })).toBeTruthy();
  });
});

describe('App plugin nav pages', () => {
  const PLUGIN = '/plugins/lint';
  const OTHER = '/plugins/size';
  type PageResult = PluginRunResult<PluginStatus>;

  const page = (text: string): PageResult => ({ ok: true, value: { protocolVersion: 0, primitives: [{ type: 'code', text }] } });

  const lint: EnabledPlugin = {
    path: PLUGIN,
    contributions: [
      { kind: 'repo.card', id: 'card', title: 'Lint', view: 'summary' },
      { kind: 'nav.page', id: 'overview', title: '<b>Lint overview</b>', view: 'overview' },
    ],
  };

  function renderApp(openPage: (...args: unknown[]) => Promise<PageResult>, enabled: readonly EnabledPlugin[] = [lint]) {
    const plugins = createPluginStore();
    plugins.setContributions(enabled);
    const pluginsApi = { ...basePlugins, openPage } as PluginsApi;
    const withPlugins = new Proxy(api, {
      get: (target, name, receiver) => (name === 'plugins' ? pluginsApi : Reflect.get(target, name, receiver)),
    });
    render(<App api={withPlugins} plugins={plugins} />);
    return plugins;
  }

  const pluginNav = () => screen.queryByRole('navigation', { name: 'Plugin pages' });
  const pageToolbar = () => screen.queryByRole('toolbar', { name: 'Plugin page' });
  const toolbar = () => within(screen.getByRole('toolbar', { name: 'Plugin page' }));
  const open = (name: string) => act(async () => void fireEvent.click(within(pluginNav()!).getByRole('button', { name })));
  const refresh = () => act(async () => void fireEvent.click(toolbar().getByRole('button', { name: 'Refresh' })));
  // The repo list's search box, which renders even with no repos.
  const repoSearch = () => screen.getByLabelText('Search repos');

  it('render no nav row with no enabled plugin, or with enabled plugins that declare no nav.page', () => {
    const openPage = vi.fn(async () => page('unused'));
    renderApp(openPage, []);
    expect(pluginNav()).toBeNull();
    cleanup();

    renderApp(openPage, [
      { path: PLUGIN, contributions: [{ kind: 'repo.card', id: 'card', title: 'Lint', view: 'summary' }] },
      { path: OTHER, contributions: [{ kind: 'settings.section', id: 'prefs', title: 'Size' }] },
    ]);
    expect(pluginNav()).toBeNull();
    expect(pageToolbar()).toBeNull();
    expect(openPage).not.toHaveBeenCalled();
  });

  it('list each nav.page title as text, and open the page with one openPage call and no repo', async () => {
    const openPage = vi.fn(async () => page('no lint errors'));
    renderApp(openPage);
    const entry = within(pluginNav()!).getByRole('button', { name: '<b>Lint overview</b>' });
    expect(entry.querySelector('b')).toBeNull();
    expect(openPage).not.toHaveBeenCalled();

    await open('<b>Lint overview</b>');
    expect(openPage.mock.calls).toEqual([[PLUGIN, 'overview']]);
    expect(entry.getAttribute('aria-current')).toBe('page');
    const navPage = within(screen.getByRole('region', { name: '<b>Lint overview</b>' }));
    expect(navPage.getByTestId('page-header-title').textContent).toBe('<b>Lint overview</b>');
    expect(navPage.getByTestId('page-header-actions').contains(screen.getByRole('toolbar', { name: 'Plugin page' }))).toBe(true);
    expect(screen.getByText('no lint errors')).toBeTruthy();
    expect(screen.getByRole('region', { name: '<b>Lint overview</b>' })).toBeTruthy();
    // The page shows and the repo list hides.
    expect(screen.getByText('no lint errors').closest('[hidden]')).toBeNull();
    expect(repoSearch().closest('[hidden]')).not.toBeNull();
  });

  it('call openPage once more, still with no repo, on each toolbar Refresh click', async () => {
    const openPage = vi.fn(async () => page('ok'));
    renderApp(openPage);
    await open('<b>Lint overview</b>');
    expect(openPage).toHaveBeenCalledTimes(1);
    await refresh();
    expect(openPage).toHaveBeenCalledTimes(2);
    await refresh();
    expect(openPage.mock.calls).toEqual([
      [PLUGIN, 'overview'],
      [PLUGIN, 'overview'],
      [PLUGIN, 'overview'],
    ]);
  });

  it('show a loading state and no old result while a Refresh runs', async () => {
    let answer: (result: PageResult) => void = () => {};
    const openPage = vi
      .fn<(...args: unknown[]) => Promise<PageResult>>()
      .mockResolvedValueOnce(page('first'))
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    renderApp(openPage);
    await open('<b>Lint overview</b>');
    expect(screen.getByText('first')).toBeTruthy();

    await refresh();
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Loading…');
    expect(toolbar().getByRole('button', { name: /Refresh/ }).hasAttribute('disabled')).toBe(true);
    expect(toolbar().getByRole('progressbar', { name: 'Loading' })).toBeTruthy();

    await act(async () => answer(page('second')));
    expect(screen.getByText('second')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each<[string, PageResult, string]>([
    ['STALE', { ok: false, kind: 'STALE', message: 'The plugin is not stored or not enabled.', stderr: '' }, 'Plugin view is out of date'],
    ['NEEDS_REVIEW', { ok: false, kind: 'NEEDS_REVIEW', message: 'The plugin changed.', stderr: '' }, 'Plugin changed — review it in Settings'],
    ['an error', { ok: false, kind: 'EXIT', message: 'exit code 2', stderr: '<img src=x>' }, 'Plugin exited with an error'],
  ])('render a %s result as a PluginErrorCard and draw no primitives', async (_name, result, title) => {
    renderApp(vi.fn(async () => result));
    await open('<b>Lint overview</b>');
    const card = screen.getByRole('group', { name: title });
    expect(card.textContent).toContain(result.ok ? '' : result.message);
    // The page holds its toolbar and the card, and nothing else.
    const region = screen.getByRole('region');
    expect(region.children).toHaveLength(2);
    expect(region.lastElementChild).toBe(card);
    expect(region.querySelector('img')).toBeNull();
  });

  it('render a PluginErrorCard with fixed text when the openPage call rejects', async () => {
    renderApp(vi.fn(async () => Promise.reject(new Error('<i>ipc down</i>'))));
    await open('<b>Lint overview</b>');
    const card = screen.getByRole('group', { name: 'Plugin could not start' });
    expect(card.textContent).toContain(PAGE_UNREACHABLE_MESSAGE);
    expect(card.textContent).not.toContain('ipc down');
  });

  it("drop a page's late answer once the user opened another page", async () => {
    let answerFirst: (result: PageResult) => void = () => {};
    const openPage = vi.fn((path: unknown) =>
      path === PLUGIN ? new Promise<PageResult>((resolve) => (answerFirst = resolve)) : Promise.resolve(page('size page')),
    );
    renderApp(openPage, [lint, { path: OTHER, contributions: [{ kind: 'nav.page', id: 'sizes', view: 'sizes' }] }]);
    await open('<b>Lint overview</b>');
    // A contribution with no title shows its id.
    await open('sizes');
    await act(async () => answerFirst(page('lint page')));

    expect(openPage.mock.calls).toEqual([
      [PLUGIN, 'overview'],
      [OTHER, 'sizes'],
    ]);
    expect(screen.getByText('size page')).toBeTruthy();
    expect(screen.queryByText('lint page')).toBeNull();
    expect(within(pluginNav()!).getByRole('button', { name: 'sizes' }).getAttribute('aria-current')).toBe('page');
    expect(within(pluginNav()!).getByRole('button', { name: '<b>Lint overview</b>' }).getAttribute('aria-current')).toBeNull();
  });

  it('close the page and its nav row when its plugin is no longer enabled, and show the repo list', async () => {
    const plugins = renderApp(vi.fn(async () => page('ok')));
    await open('<b>Lint overview</b>');
    const repos = within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Repos' });
    expect(repos.getAttribute('aria-current')).toBeNull();

    await act(async () => plugins.setContributions([]));
    expect(pluginNav()).toBeNull();
    expect(pageToolbar()).toBeNull();
    expect(repos.getAttribute('aria-current')).toBe('page');
    expect(repoSearch().closest('[hidden]')).toBeNull();
  });

  const lintCard: EnabledPlugin = { path: PLUGIN, contributions: [lint.contributions[0]!] };
  const lintRenamed: EnabledPlugin = {
    path: PLUGIN,
    contributions: [{ kind: 'nav.page', id: 'summary', title: 'Lint summary', view: 'overview' }],
  };
  const size: EnabledPlugin = { path: OTHER, contributions: [{ kind: 'nav.page', id: 'sizes', view: 'sizes' }] };

  it.each<[string, readonly EnabledPlugin[], boolean]>([
    ['its plugin is disabled', [], false],
    ['its plugin no longer declares a nav.page', [lintCard], false],
    ['its plugin renames the page id', [lintRenamed], false],
    ['the page moves to another plugin path', [{ ...lint, path: OTHER }], false],
    ['another plugin is enabled', [lint, size], true],
    ['the same contributions arrive again', [lint], true],
  ])('when %s and the page then lists again, keep it open only if it never left', async (_name, next, stays) => {
    const openPage = vi.fn(async () => page('ok'));
    const plugins = renderApp(openPage);
    await open('<b>Lint overview</b>');

    await act(async () => plugins.setContributions(next));
    await act(async () => plugins.setContributions([lint]));
    const entry = within(pluginNav()!).getByRole('button', { name: '<b>Lint overview</b>' });
    const repos = within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Repos' });
    if (stays) {
      expect(pageToolbar()).not.toBeNull();
      expect(entry.getAttribute('aria-current')).toBe('page');
      expect(repos.getAttribute('aria-current')).toBeNull();
    } else {
      expect(pageToolbar()).toBeNull();
      expect(entry.getAttribute('aria-current')).toBeNull();
      expect(repos.getAttribute('aria-current')).toBe('page');
      expect(repoSearch().closest('[hidden]')).toBeNull();
    }
    // Only the user's click opened the page.
    expect(openPage).toHaveBeenCalledTimes(1);
  });

  it('close the page when the user picks another view', async () => {
    renderApp(vi.fn(async () => page('ok')));
    await open('<b>Lint overview</b>');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Orphaned notes' }));
    expect(pageToolbar()).toBeNull();
    expect(repoSearch().closest('[hidden]')).not.toBeNull();
    expect(within(pluginNav()!).getByRole('button', { name: '<b>Lint overview</b>' }).getAttribute('aria-current')).toBeNull();
  });
});

describe('App plugin store wiring', () => {
  const PLUGIN = '/plugins/lint';
  const SIZE = '/plugins/size';
  const REPO = '/code/app';
  const OTHER_REPO = '/code/other';

  const lint: PluginContributions = {
    path: PLUGIN,
    contributions: [
      { kind: 'repo.card', id: 'card', title: 'Lint', view: 'card' },
      { kind: 'nav.page', id: 'overview', title: 'Lint overview', view: 'overview' },
    ],
  };
  const lintOn: PluginRecord = { path: PLUGIN, kind: 'folder', enabled: true, approvedHashes: { command: 'c1', manifest: 'm1' } };
  const sizeOff: PluginRecord = { path: SIZE, kind: 'executable', enabled: false, approvedHashes: null };

  const badge = (label: string): PluginRunResult<PluginStatus> => ({
    ok: true,
    value: { protocolVersion: 0, primitives: [{ type: 'badge', label, tone: 'success' }] },
  });

  function renderWired({
    records = [lintOn],
    contributions = vi.fn(async (): Promise<PluginContributions[]> => [lint]),
    list = async () => records,
  }: {
    records?: PluginRecord[];
    contributions?: () => Promise<PluginContributions[]>;
    list?: () => Promise<PluginRecord[]>;
  } = {}) {
    const order: string[] = [];
    let send: (event: ScanEvent) => void = () => {};
    let sendCard: (result: PluginCardResult) => void = () => {};
    const unsubscribeScan = vi.fn();
    const unsubscribeCards = vi.fn();
    const pluginsApi: PluginsApi = {
      ...basePlugins,
      list,
      // Main knows a describe only for the enabled lint plugin.
      summaries: async () =>
        records.map((record) => ({
          path: record.path,
          kind: record.kind,
          enabled: record.enabled,
          status: record.enabled ? 'Enabled' : 'Needs review',
          name: record.enabled ? 'Lint' : record.path.slice(record.path.lastIndexOf('/') + 1),
          version: null,
          describe: record.enabled ? { name: 'Lint', contributions: lint.contributions } : null,
        })),
      contributions: () => {
        order.push('contributions');
        return contributions();
      },
      onCardResult: (listener) => {
        order.push('onCardResult');
        sendCard = listener;
        return unsubscribeCards;
      },
      review: async (path) => ({
        stage: 'review',
        path,
        kind: 'executable',
        commandPath: path,
        result: { ok: true, value: { name: 'Size', contributions: [] } },
        hashes: { command: 'c2' },
      }),
      approve: vi.fn(async () => ({ ok: true as const })),
      disable: vi.fn(async () => ({ ok: true as const })),
      remove: vi.fn(async () => ({ ok: true as const })),
    };
    const answers: Partial<RepoDashboardApi> = {
      onScanEvent: (listener) => {
        order.push('onScanEvent');
        send = listener;
        return unsubscribeScan;
      },
      startScan: () => void order.push('startScan'),
      plugins: pluginsApi,
      listGroups: async () => ({ groups: [], members: [] }),
      getFoldedSections: async () => [],
      getScanSettings: async () => ({ roots: ['/code'], ignorePatterns: [], skipList: [] }),
      getFetchOnRefresh: async () => false,
      getAllowFastForward: async () => false,
      getShowHostCounts: async () => false,
      getTheme: async () => 'system',
      getPluginSettingsSections: async () => [],
      getListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
      updateListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
    };
    const store = createPluginStore();
    const spies = {
      setContributions: vi.spyOn(store, 'setContributions'),
      scanStarted: vi.spyOn(store, 'scanStarted'),
      scanFinished: vi.spyOn(store, 'scanFinished'),
    };
    const { unmount } = render(
      <App api={new Proxy(api, { get: (target, name) => Reflect.get(answers, name) ?? Reflect.get(target, name) })} plugins={store} />,
    );
    const found = (repo: string): ScanEvent => ({
      type: 'repoFound',
      id: repo,
      name: repo.slice(repo.lastIndexOf('/') + 1),
      path: repo,
      realpath: repo,
      displayPath: repo,
      maybeWorktree: false,
    });
    return {
      store,
      spies,
      order,
      unmount,
      unsubscribeScan,
      unsubscribeCards,
      pluginsApi,
      startScan: (scanId: number | undefined, repos: string[] = [REPO]) =>
        act(async () => {
          send({ type: 'scanStarted', roots: ['/code'], ...(scanId === undefined ? {} : { scanId }) });
          for (const repo of repos) {
            send(found(repo));
            send({
              type: 'repoDetails',
              scanId: scanId ?? 0,
              id: repo,
              details: {
                head: { kind: 'branch', name: 'main' },
                changes: { staged: 0, modified: 0, untracked: 0 },
                upstream: null,
                lastCommit: null,
                remoteUrl: null,
                webPageUrl: null,
                normalizedRemoteUrl: null,
                worktrees: [],
                projectTypes: [],
              },
            });
          }
          send({ type: 'discoveryFinished' });
        }),
      finishScan: () => act(async () => send({ type: 'scanFinished' })),
      card: (scanId: number, repoRealpath: string, result: PluginRunResult<PluginStatus>) =>
        act(async () => sendCard({ scanId, pluginPath: PLUGIN, viewId: 'card', repoRealpath, result })),
      sendCardResult: (result: PluginCardResult) => act(async () => sendCard(result)),
    };
  }

  const slots = () => screen.queryAllByTestId('plugin-card-slot');
  const cards = () => screen.queryAllByTestId('repo-card');
  const openSettings = () =>
    act(async () => void fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Settings' })));
  const click = async (name: string) => {
    const button = await screen.findByRole('button', { name });
    await act(async () => void fireEvent.click(button));
  };
  /** Opens the lint plugin's details in Settings and disables it there. */
  const disableLint = async () => {
    await click('Lint Enabled');
    await click('Disable');
  };

  it('subscribes to scan events and card results before it starts the scan, asks for contributions after, and unsubscribes on unmount', async () => {
    const { order, unmount, unsubscribeScan, unsubscribeCards } = renderWired();
    await act(async () => {});
    expect(order).toEqual(['onScanEvent', 'onCardResult', 'startScan', 'contributions']);
    unmount();
    expect(unsubscribeScan).toHaveBeenCalledTimes(1);
    expect(unsubscribeCards).toHaveBeenCalledTimes(1);
  });

  it('fills the store with the contributions main returns at mount, and shows the slot and nav entry', async () => {
    const { spies, startScan } = renderWired();
    await startScan(1);
    expect(spies.setContributions.mock.calls).toEqual([[[lint]]]);
    expect(within(cards()[0]!).getByTestId('plugin-card-slot')).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Plugin pages' })).getByRole('button', { name: 'Lint overview' })).toBeTruthy();
  });

  it('asks again after an enable and after a disable in Settings, and drops the disabled plugin\'s slot', async () => {
    const contributions = vi
      .fn<() => Promise<PluginContributions[]>>()
      .mockResolvedValueOnce([lint])
      .mockResolvedValueOnce([lint, { path: SIZE, contributions: [] }])
      .mockResolvedValueOnce([]);
    const { spies, startScan, pluginsApi } = renderWired({ records: [lintOn, sizeOff], contributions });
    await startScan(1);
    expect(slots()).toHaveLength(1);

    await openSettings();
    // A needs-review row opens on its review.
    await click('size Needs review');
    await click('Enable');
    expect(pluginsApi.approve).toHaveBeenCalledTimes(1);
    expect(spies.setContributions.mock.calls).toEqual([[[lint]], [[lint, { path: SIZE, contributions: [] }]]]);

    await disableLint();
    expect(pluginsApi.disable).toHaveBeenCalledWith(PLUGIN);
    expect(spies.setContributions.mock.calls).toHaveLength(3);
    expect(spies.setContributions.mock.calls[2]).toEqual([[]]);
    expect(slots()).toHaveLength(0);
  });

  it('applies only the newest contributions answer when an older one resolves late', async () => {
    let answerFirst: (value: PluginContributions[]) => void = () => {};
    const contributions = vi
      .fn<() => Promise<PluginContributions[]>>()
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce([]);
    const { spies } = renderWired({ records: [lintOn], contributions });
    await openSettings();
    await disableLint();
    await act(async () => answerFirst([lint]));
    expect(spies.setContributions.mock.calls).toEqual([[[]]]);
  });

  it.each([
    ['the retry answers', 1, [[[]]]],
    ['the retry fails too', 2, []],
  ])('asks once more when the newest contributions call fails and %s, and still drops the older answer', async (_case, failures, applied) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let answerFirst: (value: PluginContributions[]) => void = () => {};
    const contributions = vi
      .fn<() => Promise<PluginContributions[]>>()
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
    for (let i = 0; i < failures; i += 1) contributions.mockRejectedValueOnce(new Error('ipc down'));
    contributions.mockResolvedValueOnce([]);
    const { spies } = renderWired({ records: [lintOn], contributions });
    await openSettings();
    await disableLint();
    await act(async () => answerFirst([lint]));
    expect(contributions).toHaveBeenCalledTimes(3);
    expect(error.mock.calls.filter(([message]) => message === 'Could not read plugin contributions')).toHaveLength(failures);
    expect(spies.setContributions.mock.calls).toEqual(applied);
    error.mockRestore();
  });

  it('asks again when a scan finishes, so a plugin the first answer left out gets its slot', async () => {
    const contributions = vi.fn<() => Promise<PluginContributions[]>>().mockResolvedValueOnce([]).mockResolvedValueOnce([lint]);
    const { spies, startScan, finishScan } = renderWired({ records: [lintOn], contributions });
    await startScan(1);
    expect(cards()).toHaveLength(1);
    expect(slots()).toHaveLength(0);
    await finishScan();
    expect(contributions).toHaveBeenCalledTimes(2);
    expect(spies.setContributions.mock.calls).toEqual([[[]], [[lint]]]);
    expect(within(cards()[0]!).getByTestId('plugin-card-slot')).toBeTruthy();
  });

  it('logs a failed plugins.list() and shows the cards while contributions are still pending', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { startScan } = renderWired({ list: async () => Promise.reject(new Error('ipc down')), contributions: pending });
    await startScan(1);
    expect(error).toHaveBeenCalledWith('Could not list plugins', expect.any(Error));
    expect(cards()).toHaveLength(1);
    error.mockRestore();
  });

  it('shows a card result from the current scan and ignores one from an older scan', async () => {
    const { store, startScan, card } = renderWired();
    await startScan(1);
    await startScan(2);
    await card(1, REPO, badge('Old result'));
    expect(store.getState().results.size).toBe(0);
    expect(screen.queryByText('Old result')).toBeNull();

    await card(2, REPO, badge('New result'));
    expect(within(slots()[0]!).getByText('New result')).toBeTruthy();
  });

  it('drops a result for a repo the finished scan did not find', async () => {
    const { store, spies, startScan, finishScan, card } = renderWired();
    await startScan(1, [REPO]);
    await finishScan();
    await startScan(2, [OTHER_REPO]);
    await card(2, REPO, badge('Gone repo'));
    await card(2, OTHER_REPO, badge('Found repo'));
    expect(store.getState().results.size).toBe(2);

    await finishScan();
    expect(spies.scanFinished).toHaveBeenLastCalledWith(2, expect.anything());
    expect([...store.getState().results.values()].map((result) => result.repoRealpath)).toEqual([OTHER_REPO]);
    expect(screen.queryByText('Gone repo')).toBeNull();
    expect(screen.getByText('Found repo')).toBeTruthy();
  });

  it('passes no scan id to the store for a scanStarted that has none', async () => {
    const { spies, startScan, finishScan } = renderWired();
    await startScan(undefined);
    await finishScan();
    expect(spies.scanStarted).not.toHaveBeenCalled();
    expect(spies.scanFinished).not.toHaveBeenCalled();
  });

  it('keeps the error card of a NEEDS_REVIEW result after a later answer leaves the plugin out', async () => {
    const contributions = vi.fn<() => Promise<PluginContributions[]>>().mockResolvedValueOnce([lint]).mockResolvedValueOnce([]);
    const { startScan, finishScan, card } = renderWired({ records: [lintOn], contributions });
    await startScan(1);
    await card(1, REPO, { ok: false, kind: 'NEEDS_REVIEW', message: 'The plugin changed.', stderr: '' });
    // A finished scan asks for contributions again.
    await finishScan();
    expect(contributions).toHaveBeenCalledTimes(2);
    expect(within(slots()[0]!).getByRole('group', { name: 'Plugin changed — review it in Settings' })).toBeTruthy();
  });

  const backToRepos = () =>
    act(async () => void fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Repos' })));

  it.each(['Disable', 'Remove'])(
    'empties the slots at once after %s succeeds, even when the contributions reload fails (ADR-0059)',
    async (action) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const contributions = vi
        .fn<() => Promise<PluginContributions[]>>()
        .mockResolvedValueOnce([lint])
        .mockRejectedValue(new Error('ipc down'));
      const { store, pluginsApi, startScan, card } = renderWired({ records: [lintOn], contributions });
      await startScan(1);
      await card(1, REPO, badge('Lint passed'));
      expect(within(slots()[0]!).getByText('Lint passed')).toBeTruthy();

      await openSettings();
      await click('Lint Enabled');
      await click(action);
      expect(action === 'Disable' ? pluginsApi.disable : pluginsApi.remove).toHaveBeenCalledWith(PLUGIN);
      expect(contributions).toHaveBeenCalledTimes(3);
      await backToRepos();

      expect(store.getState().results.size).toBe(0);
      expect(screen.queryByText('Lint passed')).toBeNull();
      expect(slots()).toHaveLength(0);
      error.mockRestore();
    },
  );

  it.each(['Disable', 'Remove'])('keeps the slots when main refuses the %s', async (action) => {
    const { store, pluginsApi, startScan, card } = renderWired();
    const call = action === 'Disable' ? pluginsApi.disable : pluginsApi.remove;
    vi.mocked(call).mockResolvedValueOnce({ ok: false, error: 'STALE', message: 'Not stored.' });
    await startScan(1);
    await card(1, REPO, badge('Lint passed'));
    await openSettings();
    await click('Lint Enabled');
    await click(action);
    expect(call).toHaveBeenCalledWith(PLUGIN);
    expect(store.getState().results.size).toBe(1);
  });

  it('marks the plugin pending before approve, so a result that arrives first is applied with its contributions', async () => {
    const size: PluginContributions = { path: SIZE, contributions: [{ kind: 'repo.card', id: 'size', title: 'Size', view: 'size' }] };
    const contributions = vi
      .fn<() => Promise<PluginContributions[]>>()
      .mockResolvedValueOnce([lint])
      .mockResolvedValueOnce([lint, size]);
    const { store, pluginsApi, startScan, sendCardResult } = renderWired({ records: [lintOn, sizeOff], contributions });
    let approved: (result: { ok: true }) => void = () => {};
    vi.mocked(pluginsApi.approve).mockImplementationOnce(() => new Promise((resolve) => (approved = resolve)));
    await startScan(1);

    await openSettings();
    // A needs-review row opens on its review.
    await click('size Needs review');
    await click('Enable');
    expect(store.getState().pendingApproval.has(SIZE)).toBe(true);
    const result = { scanId: 1, pluginPath: SIZE, viewId: 'size', repoRealpath: REPO, result: badge('Small') };
    await sendCardResult(result);
    expect(store.getState().results.size).toBe(0);

    await act(async () => approved({ ok: true }));
    expect(contributions).toHaveBeenCalledTimes(2);
    expect([...store.getState().results.values()]).toEqual([result]);
  });

  it('keeps holding an approving plugin\'s results when a contributions call made before the approval answers without it', async () => {
    const size: PluginContributions = { path: SIZE, contributions: [{ kind: 'repo.card', id: 'size', title: 'Size', view: 'size' }] };
    let answerOld: (value: PluginContributions[]) => void = () => {};
    const contributions = vi
      .fn<() => Promise<PluginContributions[]>>()
      .mockResolvedValueOnce([lint])
      .mockImplementationOnce(() => new Promise((resolve) => (answerOld = resolve)))
      .mockResolvedValueOnce([lint, size]);
    const { store, pluginsApi, startScan, finishScan, sendCardResult } = renderWired({ records: [lintOn, sizeOff], contributions });
    let approved: (result: { ok: true }) => void = () => {};
    vi.mocked(pluginsApi.approve).mockImplementationOnce(() => new Promise((resolve) => (approved = resolve)));
    await startScan(1);
    // The finished scan asks for contributions, and that call stays open.
    await finishScan();
    expect(contributions).toHaveBeenCalledTimes(2);

    await openSettings();
    // A needs-review row opens on its review.
    await click('size Needs review');
    await click('Enable');
    await act(async () => answerOld([lint]));
    expect(store.getState().pendingApproval.has(SIZE)).toBe(true);
    const result = { scanId: 1, pluginPath: SIZE, viewId: 'size', repoRealpath: REPO, result: badge('Small') };
    await sendCardResult(result);

    await act(async () => approved({ ok: true }));
    expect(contributions).toHaveBeenCalledTimes(3);
    expect([...store.getState().results.values()]).toEqual([result]);
  });

  it('shows no card while an enabled plugin waits for its first contributions answer, then shows each card with its slot', async () => {
    let answer: (value: PluginContributions[]) => void = () => {};
    const { startScan } = renderWired({ contributions: () => new Promise((resolve) => (answer = resolve)) });
    await startScan(1, [REPO, OTHER_REPO]);
    expect(cards()).toHaveLength(0);
    await act(async () => answer([lint]));
    expect(cards()).toHaveLength(2);
    for (const shown of cards()) expect(within(shown).getByTestId('plugin-card-slot')).toBeTruthy();
  });

  it('logs a failed contributions call, stores nothing and shows the list', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { spies, startScan } = renderWired({ contributions: async () => Promise.reject(new Error('ipc down')) });
    await startScan(1);
    expect(error).toHaveBeenCalledWith('Could not read plugin contributions', expect.any(Error));
    expect(spies.setContributions).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(1);
    expect(slots()).toHaveLength(0);
    error.mockRestore();
  });

  it('does not wait for contributions when no plugin is enabled', async () => {
    const { startScan } = renderWired({ records: [sizeOff], contributions: pending });
    await startScan(1);
    expect(cards()).toHaveLength(1);
  });

  it('renders no plugin slot and no plugin nav entry with default settings', async () => {
    const { startScan } = renderWired({ records: [], contributions: async () => [] });
    await startScan(1);
    expect(cards()).toHaveLength(1);
    expect(slots()).toHaveLength(0);
    expect(screen.queryByRole('navigation', { name: 'Plugin pages' })).toBeNull();
  });
});

describe('App header', () => {
  it('opens the Settings view from the gear button', () => {
    render(<App api={api} />);
    const settingsView = () => screen.getByText('Loading settings…').closest('[hidden]');
    expect(settingsView()).not.toBeNull();
    const button = within(screen.getByRole('banner')).getByRole('button', { name: 'Settings' });
    expect(button.getAttribute('aria-current')).toBeNull();

    fireEvent.click(button);
    expect(settingsView()).toBeNull();
    expect(button.getAttribute('aria-current')).toBe('page');
    expect(button.querySelector('svg')).not.toBeNull();
  });

  it.each<[string, EnabledPlugin[]]>([
    ['no plugin', []],
    ['only version 0 plugins', [{ path: '/plugins/lint', contributions: [{ kind: 'repo.card', id: 'card', view: 'card' }] }]],
    [
      'a version 1 plugin',
      [{ path: '/plugins/flow', contributions: [], actions: [{ id: 'build', label: 'Build', scope: 'repo' }] }],
    ],
  ])('renders the Jobs nav button with %s enabled', (_name, enabled) => {
    const plugins = createPluginStore();
    plugins.setContributions(enabled);
    render(<App api={api} plugins={plugins} />);
    const nav = within(screen.getByRole('navigation', { name: 'Views' }));
    expect(nav.getAllByRole('button', { name: 'Jobs' })).toHaveLength(1);
  });

  it('opens the Legend dialog from the info button', () => {
    render(<App api={api} />);
    const button = within(screen.getByRole('banner')).getByRole('button', { name: 'Legend' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'Legend' })).toBeTruthy();
    expect(button.querySelector('svg')).not.toBeNull();
  });

  it('shows Settings and Legend only in their tooltips', () => {
    render(<App api={api} />);
    const header = within(screen.getByRole('banner'));
    expect(header.queryByText('Settings')).toBeNull();
    expect(header.queryByText('Legend')).toBeNull();
    expect(screen.getByRole('banner').textContent).not.toMatch(/Settings|Legend/);

    for (const name of ['Settings', 'Legend']) {
      const button = header.getByRole('button', { name });
      fireEvent.mouseEnter(button);
      expect(header.getByRole('tooltip').textContent).toBe(name);
      fireEvent.mouseLeave(button);
      expect(header.queryByRole('tooltip')).toBeNull();
    }
  });
});

describe('App waiting count', () => {
  const PLUGIN = '/plugins/flow';
  const record = (jobId: string, state: PluginJobRecord['state']): PluginJobRecord => ({
    pluginPath: PLUGIN,
    jobId,
    actionId: 'build',
    input: {},
    repo: jobId === 'none' ? null : '/code/app',
    startedAt: '2026-12-01T09:00:00.000Z',
    state,
    history: { entries: [], dropped: 0 },
    lastOpenedAt: null,
  });

  // App builds its own jobs store from `api.jobs`, so these tests feed it
  // through `listJobs` and `onJobUpdate`, the way main does.
  async function renderApp(records: PluginJobRecord[]) {
    let push: (update: PluginJobUpdate) => void = () => {};
    const jobs: PluginJobsApi = {
      ...baseJobs,
      listJobs: async () => records,
      onJobUpdate: (listener) => {
        push = listener;
        return () => {};
      },
    };
    const withJobs = new Proxy(api, {
      get: (target, name, receiver) => (name === 'jobs' ? jobs : Reflect.get(target, name, receiver)),
    });
    const plugins = createPluginStore();
    plugins.setContributions([{ path: PLUGIN, contributions: [] }]);
    render(<App api={withJobs} plugins={plugins} />);
    await act(async () => {});
    return (update: PluginJobUpdate) => act(() => push(update));
  }

  const jobsNav = () =>
    within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: /^Jobs/ });
  const badge = () => screen.queryByTestId('jobs-waiting-count');
  const line = () => screen.queryByTestId('jobs-waiting-line');
  /** The number at the start of the waiting line's text. */
  const lineCount = () =>
    Number(/^(\d+) jobs? (is|are) waiting for your answer$/.exec(line()?.firstElementChild?.textContent ?? '')?.[1]);

  it('shows no count and no waiting line when no job waits', async () => {
    await renderApp([record('a', 'running'), record('b', 'done')]);
    expect(badge()).toBeNull();
    expect(line()).toBeNull();
    expect(jobsNav().getAttribute('aria-label')).toBeNull();
    expect(jobsNav().textContent).toBe('Jobs');
  });

  it.each([
    [1, '1 job is waiting for your answer'],
    [2, '2 jobs are waiting for your answer'],
  ])('shows %i in the nav count and the same number in the waiting line', async (n, text) => {
    const waiting = Array.from({ length: n }, (_, i) => record(i === 0 ? 'none' : `w${i}`, 'waiting'));
    await renderApp([...waiting, record('r', 'running')]);
    expect(within(jobsNav()).getByTestId('jobs-waiting-count').textContent).toBe(String(n));
    expect(jobsNav().getAttribute('aria-label')).toBe(`Jobs, ${n} waiting for your answer`);
    expect(within(line()!).getByText(text)).toBeTruthy();
    expect(lineCount()).toBe(Number(badge()!.textContent));
  });

  it('opens the Jobs view from Open Jobs on the waiting line', async () => {
    await renderApp([record('a', 'waiting')]);
    expect(jobsNav().getAttribute('aria-current')).toBeNull();
    fireEvent.click(within(line()!).getByRole('button', { name: 'Open Jobs' }));
    expect(jobsNav().getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 1, name: 'Jobs' })).toBeTruthy();
  });

  it('updates the nav count and the waiting line together as waiting jobs run and finish', async () => {
    const a = record('a', 'waiting');
    const b = record('b', 'waiting');
    const push = await renderApp([a, b]);
    expect(badge()!.textContent).toBe('2');
    expect(lineCount()).toBe(2);

    push({ type: 'state', key: a, state: 'running' });
    expect(badge()!.textContent).toBe('1');
    expect(lineCount()).toBe(1);

    push({ type: 'state', key: b, state: 'done' });
    expect(badge()).toBeNull();
    expect(line()).toBeNull();

    push({ type: 'state', key: a, state: 'waiting' });
    expect(badge()!.textContent).toBe('1');
    push({ type: 'state', key: a, state: 'failed' });
    expect(badge()).toBeNull();
    expect(line()).toBeNull();
  });

  it('leaves out a waiting job whose plugin is not enabled', async () => {
    await renderApp([record('a', 'waiting'), { ...record('b', 'waiting'), pluginPath: '/plugins/off' }]);
    expect(badge()!.textContent).toBe('1');
    expect(lineCount()).toBe(1);
  });
});

describe('App plugin repo pages', () => {
  const PLUGIN = '/plugins/lint';
  const REPO = '/code/app';
  type PageResult = PluginRunResult<PluginStatus>;

  const page = (text: string): PageResult => ({ ok: true, value: { protocolVersion: 0, primitives: [{ type: 'code', text }] } });

  const lint: EnabledPlugin = {
    path: PLUGIN,
    contributions: [
      { kind: 'repo.card', id: 'card', title: 'Lint', view: 'card' },
      { kind: 'repo.page', id: 'detail', title: '<b>Lint detail</b>', view: 'detail' },
      { kind: 'nav.page', id: 'overview', title: 'Lint overview', view: 'overview' },
    ],
  };

  const defaultActions: NonNullable<PluginStatus['actions']> = [
    { label: 'Open lint', target: { page: 'detail' } },
    { label: 'Overview', target: { page: 'overview' } },
  ];

  function renderApp(
    openPage: (...args: unknown[]) => Promise<PageResult>,
    {
      strict = false,
      plugin = lint,
      actions = defaultActions,
      jobs,
    }: { strict?: boolean; plugin?: EnabledPlugin; actions?: typeof defaultActions; jobs?: Partial<PluginJobsApi> } = {},
  ) {
    let send: (event: ScanEvent) => void = () => {};
    const answers: Partial<RepoDashboardApi> = {
      ...(jobs === undefined ? {} : { jobs: { ...baseJobs, ...jobs } }),
      onScanEvent: (listener) => {
        send = listener;
        return () => {};
      },
      plugins: { ...basePlugins, openPage } as PluginsApi,
      // The list waits for the first group load before it shows entries.
      listGroups: async () => ({ groups: [], members: [] }),
      getFoldedSections: async () => [],
      getListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
      updateListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
    };
    const withScan = new Proxy(api, { get: (target, name) => Reflect.get(answers, name) ?? Reflect.get(target, name) });
    const plugins = createPluginStore();
    plugins.setContributions([plugin]);
    const app = () => <App api={withScan} plugins={plugins} />;
    const { rerender } = render(strict ? <StrictMode>{app()}</StrictMode> : app());
    const scan = () =>
      act(async () => {
        send({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
        send({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: REPO, maybeWorktree: false });
        send({
          type: 'repoDetails',
          scanId: 1,
          id: REPO,
          details: {
            head: { kind: 'branch', name: 'main' },
            // A change, so the repo stays listed under Has changes.
            changes: { staged: 0, modified: 1, untracked: 0 },
            upstream: null,
            lastCommit: null,
            remoteUrl: null,
            webPageUrl: null,
            normalizedRemoteUrl: null,
            worktrees: [],
            projectTypes: [],
          },
        });
        send({ type: 'scanFinished' });
        plugins.applyResult({
          scanId: 1,
          pluginPath: PLUGIN,
          viewId: 'card',
          repoRealpath: REPO,
          result: {
            ok: true,
            value: {
              protocolVersion: 0,
              primitives: [{ type: 'badge', label: 'Lint clean', tone: 'success' }],
              actions,
            },
          },
        });
      });
    return { plugins, scan, send: (event: ScanEvent) => act(async () => send(event)), rerender: () => rerender(strict ? <StrictMode>{app()}</StrictMode> : app()) };
  }

  const slot = () => within(screen.getByTestId('plugin-card-slot'));
  const openFromAction = () => act(async () => void fireEvent.click(slot().getByRole('button', { name: 'Open lint' })));
  const pageRegion = () => screen.queryByRole('region', { name: '<b>Lint detail</b>' });
  const back = () =>
    act(async () => void fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Repos' })));
  const repoSearch = () => screen.getByLabelText<HTMLInputElement>('Search repos');
  const hasChanges = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Has changes' });
  const listHidden = () => repoSearch().closest('[hidden]') !== null;

  it('open the page from a card action with one openPage call, and render its primitives in place of the list', async () => {
    const openPage = vi.fn(async () => page('no lint errors'));
    const { scan } = renderApp(openPage);
    await scan();
    expect(openPage).not.toHaveBeenCalled();

    await openFromAction();
    expect(openPage.mock.calls).toEqual([[PLUGIN, 'detail', REPO]]);
    const region = within(pageRegion()!);
    // The title came from the plugin, so it names the region as text. The
    // repo page's PageHeader shows the repo, so the tab draws no title of its own.
    expect(region.queryByRole('heading')).toBeNull();
    expect(pageRegion()!.querySelector('b')).toBeNull();
    expect(region.queryByText('app')).toBeNull();
    expect(region.getByText('no lint errors')).toBeTruthy();
    expect(listHidden()).toBe(true);
  });

  it('starts a { run } card action through the preload runAction', async () => {
    const runAction = vi.fn(pending);
    const { scan } = renderApp(vi.fn(pending), {
      plugin: { ...lint, actions: [{ id: 'fix', label: 'Fix', scope: 'repo' }] },
      actions: [{ label: 'Fix all', target: { run: 'fix' } }],
      jobs: { runAction },
    });
    await scan();
    await act(async () => void fireEvent.click(slot().getByRole('button', { name: 'Fix all' })));
    expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'fix', repo: REPO, input: {} }]]);
  });

  describe('show the job page as soon as a run action returns a job id', () => {
    const FIX = { id: 'fix', label: 'Fix', scope: 'repo' } as const;
    const SYNC = { id: 'sync', label: 'Sync', scope: 'none' } as const;
    const started = (actionId: string, repo: string | null) => {
      const job: PluginJobRecord = {
        pluginPath: PLUGIN,
        jobId: 'job-5',
        actionId,
        input: {},
        repo,
        startedAt: '2026-12-01T09:00:00.000Z',
        state: 'running',
        history: { entries: [], dropped: 0 },
        lastOpenedAt: null,
      };
      return { ok: true as const, jobId: 'job-5', job };
    };

    // The job page asks main for the job it shows, and titles it with the declared action label.
    const expectJobPage = (openJob: ReturnType<typeof vi.fn>, title: string) => {
      expect(openJob.mock.calls).toEqual([[{ pluginPath: PLUGIN, jobId: 'job-5' }]]);
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy();
      expect(screen.getByTestId('job-main')).toBeTruthy();
      expect(listHidden()).toBe(true);
    };

    it('from a card slot', async () => {
      const runAction = vi.fn(async () => started('fix', REPO));
      const openJob = vi.fn(pending);
      const { scan } = renderApp(vi.fn(pending), {
        plugin: { ...lint, actions: [FIX] },
        actions: [{ label: 'Fix all', target: { run: 'fix' } }],
        jobs: { runAction, openJob },
      });
      await scan();
      await act(async () => void fireEvent.click(slot().getByRole('button', { name: 'Fix all' })));
      expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'fix', repo: REPO, input: {} }]]);
      expectJobPage(openJob, 'Fix');
    });

    it("from a plugin page's actions", async () => {
      const runAction = vi.fn(async () => started('fix', REPO));
      const openJob = vi.fn(pending);
      const withAction: PageResult = {
        ok: true,
        value: { protocolVersion: 0, primitives: [], actions: [{ label: 'Fix now', target: { run: 'fix' } }] },
      };
      const { scan } = renderApp(vi.fn(async () => withAction), { plugin: { ...lint, actions: [FIX] }, jobs: { runAction, openJob } });
      await scan();
      await openFromAction();
      const pageActions = within(screen.getByRole('group', { name: 'Page actions' }));
      await act(async () => void fireEvent.click(pageActions.getByRole('button', { name: 'Fix now' })));
      expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'fix', repo: REPO, input: {} }]]);
      expect(pageRegion()).toBeNull();
      expectJobPage(openJob, 'Fix');
    });

    it("from the Jobs view's actions", async () => {
      const runAction = vi.fn(async () => started('sync', null));
      const openJob = vi.fn(pending);
      const { scan } = renderApp(vi.fn(pending), { plugin: { ...lint, actions: [SYNC] }, jobs: { runAction, openJob } });
      await scan();
      await act(async () => void fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Jobs' })));
      const actions = within(screen.getByRole('group', { name: 'Actions' }));
      await act(async () => void fireEvent.click(actions.getByRole('button', { name: 'Sync' })));
      expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'sync', repo: null, input: {} }]]);
      expect(screen.queryByRole('heading', { level: 1, name: 'Jobs' })).toBeNull();
      expectJobPage(openJob, 'Sync');
    });
  });

  it.each<[string, string, unknown[][], string | null]>([
    ['a declared repo.page', 'detail', [[PLUGIN, 'detail', REPO]], null],
    ['a declared nav.page', 'overview', [[PLUGIN, 'overview']], null],
    ['a page id the plugin does not declare', 'gone', [], 'gone'],
    ['the id of a repo.card, which is not a page', 'card', [], 'card'],
  ])('open a card action that names %s, and show STALE without calling main for a missing page', async (_name, target, calls, staleHeading) => {
    const openPage = vi.fn(async () => page('opened'));
    const { scan } = renderApp(openPage, { actions: [{ label: 'Go', target: { page: target } }] });
    await scan();
    await act(async () => void fireEvent.click(slot().getByRole('button', { name: 'Go' })));
    expect(openPage.mock.calls).toEqual(calls);
    if (staleHeading === null) {
      expect(screen.getByText('opened')).toBeTruthy();
      return;
    }
    const panel = screen.getByRole('tabpanel', { name: staleHeading });
    expect(within(panel).getByRole('group', { name: 'Plugin view is out of date' })).toBeTruthy();
    expect(screen.getAllByRole('tab').every((tab) => tab.getAttribute('aria-selected') === 'false')).toBe(true);
    expect(listHidden()).toBe(true);
    await back();
    expect(screen.queryByRole('tabpanel', { name: staleHeading })).toBeNull();
    expect(listHidden()).toBe(false);
  });

  it("drop a missing page's STALE card for the first tab when its plugin is no longer enabled", async () => {
    const { plugins, scan } = renderApp(vi.fn(async () => page('opened')), {
      actions: [{ label: 'Go', target: { page: 'gone' } }],
    });
    await scan();
    await act(async () => void fireEvent.click(slot().getByRole('button', { name: 'Go' })));
    expect(screen.getByRole('tabpanel', { name: 'gone' })).toBeTruthy();
    await act(async () => plugins.setContributions([]));
    expect(screen.queryByRole('tabpanel', { name: 'gone' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Jobs' }).getAttribute('aria-selected')).toBe('true');
    // Enabling the plugin again doesn't bring the STALE card back, and the shown Jobs tab stays.
    await act(async () => plugins.setContributions([lint]));
    expect(screen.queryByRole('tabpanel', { name: 'gone' })).toBeNull();
    expect(screen.getByRole('tab', { name: '<b>Lint detail</b>' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tab', { name: 'Jobs' }).getAttribute('aria-selected')).toBe('true');
  });

  it('title an untitled repo.page with its id', async () => {
    const untitled: EnabledPlugin = {
      path: PLUGIN,
      contributions: [lint.contributions[0]!, { kind: 'repo.page', id: 'raw', view: 'raw' }],
    };
    const { scan } = renderApp(vi.fn(async () => page('raw output')), {
      plugin: untitled,
      actions: [{ label: 'Raw', target: { page: 'raw' } }],
    });
    await scan();
    await act(async () => void fireEvent.click(slot().getByRole('button', { name: 'Raw' })));
    const region = screen.getByRole('region', { name: 'raw' });
    expect(screen.getByRole('tab', { name: 'raw' }).getAttribute('aria-selected')).toBe('true');
    expect(within(region).getByText('raw output')).toBeTruthy();
  });

  it('show the not-scanned message and the realpath in the breadcrumb once the scan has no entry for the repo', async () => {
    const { scan, send } = renderApp(vi.fn(async () => page('ok')));
    await scan();
    await openFromAction();
    expect(pageRegion()).not.toBeNull();
    expect(screen.getByRole('region', { name: 'Repo app' }).querySelector('[data-testid="page-header-title"]')?.textContent).toBe('app');
    // A later scan finds no repo, so the entry goes while the page stays open.
    await send({ type: 'scanStarted', roots: ['/code'], scanId: 2 });
    await send({ type: 'scanFinished' });
    expect(pageRegion()).toBeNull();
    expect(screen.getByText('This repo is not in the last scan')).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText(REPO)).toBeTruthy();
  });

  it('show a loading state until openPage answers', async () => {
    let answer: (result: PageResult) => void = () => {};
    const { scan } = renderApp(() => new Promise((resolve) => (answer = resolve)));
    await scan();
    await openFromAction();
    expect(within(pageRegion()!).getByRole('status').textContent).toBe('Loading…');
    await act(async () => answer(page('done')));
    expect(within(pageRegion()!).queryByRole('status')).toBeNull();
    expect(within(pageRegion()!).getByText('done')).toBeTruthy();
  });

  it('return to the list from the Repos breadcrumb with the search text and filter unchanged', async () => {
    const openPage = vi.fn(async () => page('ok'));
    const { scan } = renderApp(openPage);
    await scan();
    fireEvent.change(repoSearch(), { target: { value: 'app' } });
    fireEvent.click(hasChanges());
    expect(hasChanges().checked).toBe(true);

    await openFromAction();
    expect(listHidden()).toBe(true);
    await back();

    expect(pageRegion()).toBeNull();
    expect(listHidden()).toBe(false);
    expect(repoSearch().value).toBe('app');
    expect(hasChanges().checked).toBe(true);
    expect(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Repos' }).getAttribute('aria-current')).toBe('page');
    expect(openPage).toHaveBeenCalledTimes(1);
  });

  it.each<[string, PageResult, string]>([
    ['a STALE', { ok: false, kind: 'STALE', message: 'The repo is not in the latest scan.', stderr: '' }, 'Plugin view is out of date'],
    ['a NEEDS_REVIEW', { ok: false, kind: 'NEEDS_REVIEW', message: 'The plugin changed.', stderr: '' }, 'Plugin changed — review it in Settings'],
    ['an error', { ok: false, kind: 'EXIT', message: 'exit code 2', stderr: '<img src=x>' }, 'Plugin exited with an error'],
  ])('render %s result as a PluginErrorCard and draw no primitives', async (_name, result, title) => {
    const { scan } = renderApp(vi.fn(async () => result));
    await scan();
    await openFromAction();
    const region = pageRegion()!;
    const card = within(region).getByRole('group', { name: title });
    expect(card.textContent).toContain(result.ok ? '' : result.message);
    // The page holds the card and nothing else.
    expect([...region.children]).toEqual([card]);
    expect(region.querySelector('pre code, img, table, ul')).toBeNull();
  });

  it('render a PluginErrorCard with fixed text when the openPage call rejects', async () => {
    const { scan } = renderApp(vi.fn(async () => Promise.reject(new Error('<i>ipc down</i>'))));
    await scan();
    await openFromAction();
    const card = within(pageRegion()!).getByRole('group', { name: 'Plugin could not start' });
    expect(card.textContent).toContain(PAGE_UNREACHABLE_MESSAGE);
    expect(card.textContent).not.toContain('ipc down');
  });

  it.each([false, true])('make no further openPage call on a re-render, with StrictMode %s', async (strict) => {
    const openPage = vi.fn(async () => page('once'));
    const { scan, rerender } = renderApp(openPage, { strict });
    await scan();
    await openFromAction();
    rerender();
    await act(async () => {});
    rerender();
    await act(async () => {});
    expect(openPage).toHaveBeenCalledTimes(1);
    expect(within(pageRegion()!).getByText('once')).toBeTruthy();
  });

  it('call openPage again only when the user opens the page again after leaving it, and drop the late first answer', async () => {
    let answerFirst: (result: PageResult) => void = () => {};
    const openPage = vi
      .fn<(...args: unknown[]) => Promise<PageResult>>()
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(page('second'));
    const { scan } = renderApp(openPage);
    await scan();
    await openFromAction();
    await back();
    await openFromAction();
    await act(async () => answerFirst(page('first')));

    expect(openPage).toHaveBeenCalledTimes(2);
    expect(within(pageRegion()!).getByText('second')).toBeTruthy();
    expect(within(pageRegion()!).queryByText('first')).toBeNull();
  });

  it('open a card action that names a nav.page as that nav page, with no repo', async () => {
    const openPage = vi.fn(async () => page('overview'));
    const { scan } = renderApp(openPage);
    await scan();
    await act(async () => void fireEvent.click(slot().getByRole('button', { name: 'Overview' })));
    expect(openPage.mock.calls).toEqual([[PLUGIN, 'overview']]);
    expect(screen.getByRole('toolbar', { name: 'Plugin page' })).toBeTruthy();
    expect(pageRegion()).toBeNull();
  });

  it('drop the tab and show a STALE card without asking main when its plugin no longer declares the page', async () => {
    const openPage = vi.fn(async () => page('ok'));
    const { plugins, scan } = renderApp(openPage);
    await scan();
    await openFromAction();
    await act(async () => plugins.setContributions([{ path: PLUGIN, contributions: [lint.contributions[0]!] }]));
    expect(pageRegion()).toBeNull();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Jobs']);
    const panel = screen.getByRole('tabpanel', { name: 'detail' });
    expect(within(panel).getByRole('group', { name: 'Plugin view is out of date' })).toBeTruthy();
    expect(listHidden()).toBe(true);
    expect(openPage).toHaveBeenCalledTimes(1);
  });
});
