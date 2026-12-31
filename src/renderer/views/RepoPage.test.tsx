// @vitest-environment jsdom
// The repo page: its breadcrumb, header and tabs, how the app opens it from a
// card, and what it asks of the preload API (ADR-0064 clauses 2, 3, 6 and 8,
// ADR-0049 clause 14).

import '../notes/testDom';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type {
  PluginAction,
  PluginCardResult,
  PluginJobRecord,
  PluginJobsApi,
  PluginRunResult,
  PluginsApi,
  PluginStatus,
  RepoDashboardApi,
  RepoDetails,
  ScanEvent,
} from '../../shared/types';
import { App } from '../App';
import { Breadcrumb } from '../components/Breadcrumb';
import { PLUGIN_ERROR_TITLES } from '../plugins/PluginErrorCard';
import { createJobsStore, initialJobsState, JobsStoreProvider } from '../store/jobsStore';
import {
  applyResult,
  createPluginStore,
  initialPluginState,
  scanFinished,
  scanStarted,
  setContributions,
  type EnabledPlugin,
} from '../store/pluginStore';
import { REPO_NOT_SCANNED_MESSAGE, RepoPage, repoPageTabs } from './RepoPage';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type PageResult = PluginRunResult<PluginStatus>;

const REPO = '/Users/me/code/app';
const DISPLAY_PATH = '~/code/app';
const PLUGIN_A = '/plugins/alpha';
const PLUGIN_B = '/plugins/bravo';
const pending = () => new Promise<never>(() => {});
const settle = () => act(async () => {});
const click = (element: Element) => act(async () => void fireEvent.click(element));

const SHIP: PluginAction = { id: 'ship', label: 'Ship', scope: 'repo' };

const page = (text: string): PageResult => ({
  ok: true,
  value: { protocolVersion: 0, primitives: [{ type: 'code', text }] },
});

const DETAILS: RepoDetails = {
  head: { kind: 'branch', name: 'feature/<b>x</b>' },
  changes: { staged: 0, modified: 1, untracked: 0 },
  upstream: { name: 'origin/feature', ahead: 2, behind: 1 },
  lastCommit: null,
  remoteUrl: null,
  webPageUrl: null,
  normalizedRemoteUrl: null,
  worktrees: [],
  projectTypes: [],
};

const record = (jobId: string, over: Partial<PluginJobRecord> = {}): PluginJobRecord => ({
  pluginPath: PLUGIN_A,
  jobId,
  actionId: 'ship',
  input: {},
  repo: REPO,
  startedAt: '2026-12-01T10:00:00.000Z',
  state: 'running',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...over,
});

type JobsMocks = { [K in keyof PluginJobsApi]: Mock<PluginJobsApi[K]> };

interface RenderOptions {
  enabled?: EnabledPlugin[];
  records?: PluginJobRecord[];
  openPage?: PluginsApi['openPage'];
  /** Card results the scan sends, for scan 1. */
  cards?: Omit<PluginCardResult, 'scanId'>[];
  details?: RepoDetails;
}

/** Renders App on a mocked preload API, then runs one scan that finds the repo. Calls it doesn't answer stay pending. */
async function renderApp({ enabled = [], records = [], openPage, cards = [], details = DETAILS }: RenderOptions = {}) {
  let send: (event: ScanEvent) => void = () => {};
  const jobs: JobsMocks = {
    runAction: vi.fn<PluginJobsApi['runAction']>(pending),
    answer: vi.fn<PluginJobsApi['answer']>(pending),
    cancel: vi.fn<PluginJobsApi['cancel']>(pending),
    message: vi.fn<PluginJobsApi['message']>(pending),
    openJob: vi.fn<PluginJobsApi['openJob']>(pending),
    listJobs: vi.fn<PluginJobsApi['listJobs']>(async () => records),
    setVisibleJobs: vi.fn<PluginJobsApi['setVisibleJobs']>(async () => undefined),
    markJobOpened: vi.fn<PluginJobsApi['markJobOpened']>(pending),
    onJobUpdate: vi.fn<PluginJobsApi['onJobUpdate']>(() => () => {}),
  };
  const openPageMock = vi.fn<PluginsApi['openPage']>(openPage ?? (async () => page('page body')));
  const plugins: Partial<PluginsApi> = {
    list: async () => [],
    summaries: async () => [],
    openPage: openPageMock,
    cachedPage: async () => ({ entry: null }),
    onCardResult: () => () => {},
  };
  const answers: Partial<RepoDashboardApi> = {
    onScanEvent: (listener) => {
      send = listener;
      return () => {};
    },
    onHostCounts: () => () => {},
    startScan: () => {},
    getShowHostCounts: async () => false,
    listGroups: async () => ({ groups: [], members: [] }),
    getFoldedSections: async () => [],
    getListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
    updateListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
    onNavigateBack: () => () => {},
    plugins: new Proxy(plugins as PluginsApi, { get: (target, name) => Reflect.get(target, name) ?? pending }),
    jobs,
  };
  const api = new Proxy({} as RepoDashboardApi, { get: (_target, name) => Reflect.get(answers, name) ?? pending });
  const store = createPluginStore();
  store.setContributions(enabled);
  render(<App api={api} plugins={store} />);
  await act(async () => {
    send({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
    send({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: DISPLAY_PATH, maybeWorktree: false });
    send({ type: 'repoDetails', scanId: 1, id: REPO, details });
    for (const card of cards) store.applyResult({ scanId: 1, ...card });
    send({ type: 'scanFinished' });
  });
  await settle();
  return { openPage: openPageMock, jobs, store, send: (event: ScanEvent) => act(async () => send(event)) };
}

const card = () => screen.getByTestId('repo-card');
const openFromName = () => click(within(card()).getByRole('button', { name: 'app' }));
const breadcrumb = () => screen.getByRole('navigation', { name: 'Breadcrumb' });
const tabs = () => screen.queryAllByRole('tab');
const tabLabels = () => tabs().map((tab) => tab.textContent);
const selectedTab = () => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent;
const listHidden = () => screen.getByLabelText('Search repos').closest('[hidden]') !== null;

const pagePlugin = (path: string, pages: { id: string; title?: string; when?: { files: string[] } }[], actions?: PluginAction[]): EnabledPlugin => ({
  path,
  contributions: [
    { kind: 'repo.card', id: 'card', view: 'card' },
    ...pages.map((p) => ({ kind: 'repo.page', view: p.id, ...p })),
  ],
  ...(actions === undefined ? {} : { actions }),
});

const cardFor = (pluginPath: string, actions: PluginStatus['actions'] = []): Omit<PluginCardResult, 'scanId'> => ({
  pluginPath,
  viewId: 'card',
  repoRealpath: REPO,
  result: { ok: true, value: { protocolVersion: 0, primitives: [{ type: 'badge', label: 'Fine', tone: 'success' }], actions } },
});

describe('Breadcrumb', () => {
  it('renders each part but the last as a button, and the last as plain text', () => {
    const onRepos = vi.fn();
    const onMiddle = vi.fn();
    render(
      <Breadcrumb
        parts={[
          { label: 'Repos', onSelect: onRepos },
          { label: 'app', onSelect: onMiddle },
          { label: '<b>Job</b>' },
        ]}
      />,
    );
    const nav = within(breadcrumb());
    expect(nav.getAllByRole('button').map((button) => button.textContent)).toEqual(['Repos', 'app']);
    const last = nav.getByText('<b>Job</b>');
    expect(last.tagName).not.toBe('BUTTON');
    expect(last.closest('button')).toBeNull();
    expect(last.getAttribute('aria-current')).toBe('page');
    expect(breadcrumb().querySelector('b')).toBeNull();
    fireEvent.click(nav.getByRole('button', { name: 'Repos' }));
    fireEvent.click(nav.getByRole('button', { name: 'app' }));
    expect(onRepos).toHaveBeenCalledOnce();
    expect(onMiddle).toHaveBeenCalledOnce();
  });

  it('renders a single part as text with no button', () => {
    render(<Breadcrumb parts={[{ label: 'Repos', onSelect: vi.fn() }]} />);
    expect(within(breadcrumb()).queryByRole('button')).toBeNull();
    expect(within(breadcrumb()).getByText('Repos')).toBeTruthy();
  });
});

describe('the repo page header', () => {
  it('shows Repos › name, the name as a heading, the ~ path and the branch with the card upstream label', async () => {
    await renderApp();
    const cardPill = within(card()).getByTestId('upstream-pill');
    await openFromName();

    expect(breadcrumb().textContent).toBe('Repos›app');
    expect(within(breadcrumb()).getByRole('button', { name: 'Repos' })).toBeTruthy();
    expect(within(breadcrumb()).queryByRole('button', { name: 'app' })).toBeNull();
    // The breadcrumb sits before the page root, whose first child is the PageHeader with the name.
    const root = screen.getByRole('region', { name: 'Repo app' });
    expect(root.previousElementSibling).toBe(breadcrumb());
    expect(root.firstElementChild).toBe(within(root).getByTestId('page-header'));
    expect(within(root.firstElementChild as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe('app');
    expect(screen.getByTestId('repo-page-path').textContent).toBe(DISPLAY_PATH);
    // The branch name comes from the repo, so it shows as text.
    const branch = screen.getByTestId('repo-page-branch');
    expect(branch.textContent).toBe('feature/<b>x</b>');
    expect(branch.querySelector('b')).toBeNull();
    const state = within(screen.getByTestId('repo-page-state')).getByTestId('upstream-pill');
    expect(state.textContent).toBe('2 ahead, 1 behind');
    expect(state.textContent).toBe(cardPill.textContent);
    expect(state.getAttribute('data-upstream-state')).toBe(cardPill.getAttribute('data-upstream-state'));
    expect(state.getAttribute('data-tone')).toBe(cardPill.getAttribute('data-tone'));
    expect(state.className).toBe(cardPill.className);
    expect(listHidden()).toBe(true);
  });

  it('shows a detached HEAD by its short hash', async () => {
    await renderApp({ details: { ...DETAILS, head: { kind: 'detached', shortHash: 'abc1234' }, upstream: null } });
    await openFromName();
    expect(screen.getByTestId('repo-page-branch').textContent).toBe('Detached abc1234');
    expect(within(screen.getByTestId('repo-page-state')).getByTestId('upstream-pill').textContent).toBe('No upstream');
  });

  it('shows the Repos view when the user clicks Repos in the breadcrumb', async () => {
    await renderApp();
    await openFromName();
    await click(within(breadcrumb()).getByRole('button', { name: 'Repos' }));
    expect(listHidden()).toBe(false);
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    const reposNav = within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Repos' });
    expect(reposNav.getAttribute('aria-current')).toBe('page');
  });
});

describe('the repo page tabs', () => {
  it('shows one tab per applicable repo.page of the enabled plugins, in plugin order, and Jobs last, with a version 1 plugin', async () => {
    const { openPage } = await renderApp({
      enabled: [
        pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha one' }, { id: 'a2' }], [SHIP]),
        pagePlugin(PLUGIN_B, [{ id: 'b1', title: 'Bravo', when: { files: ['.bravo'] } }]),
        pagePlugin('/plugins/charlie', [{ id: 'c1', title: 'Charlie', when: { files: ['.charlie'] } }]),
      ],
      // Main ran bravo's card view for the repo, so its `when` rule matched. Charlie's did not.
      cards: [cardFor(PLUGIN_A), cardFor(PLUGIN_B)],
    });
    await openFromName();
    expect(tabLabels()).toEqual(['Alpha one', 'a2', 'Bravo', 'Jobs']);
    // The first tab opens, and only it asks main.
    expect(selectedTab()).toBe('Alpha one');
    expect(openPage.mock.calls).toEqual([[PLUGIN_A, 'a1', REPO]]);
    expect(screen.getByRole('tabpanel', { name: 'Alpha one' }).textContent).toContain('page body');

    await click(screen.getByRole('tab', { name: 'Bravo' }));
    expect(selectedTab()).toBe('Bravo');
    expect(openPage.mock.calls.at(-1)).toEqual([PLUGIN_B, 'b1', REPO]);

    await click(screen.getByRole('tab', { name: 'Jobs' }));
    expect(selectedTab()).toBe('Jobs');
    expect(openPage).toHaveBeenCalledTimes(2);
  });

  it('leaves out a plugin that main disabled because its approved file hashes changed (ADR-0047 clause 7)', async () => {
    const { store } = await renderApp({
      enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }]), pagePlugin(PLUGIN_B, [{ id: 'b1', title: 'Bravo' }])],
    });
    act(() =>
      store.applyResult({
        scanId: 1,
        pluginPath: PLUGIN_A,
        viewId: 'card',
        repoRealpath: REPO,
        result: { ok: false, kind: 'NEEDS_REVIEW', message: 'changed', stderr: '' },
      }),
    );
    await openFromName();
    expect(tabLabels()).toEqual(['Bravo', 'Jobs']);
  });

  it('with only version 0 plugins, shows their pages and Jobs, and the Jobs tab lists only the jobs the app holds', async () => {
    const held = [record('old-run', { pluginPath: '/plugins/gone', startedAt: '2026-11-01T00:00:00.000Z' }), record('done', { pluginPath: '/plugins/gone', state: 'done' })];
    const { openPage, jobs } = await renderApp({
      enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }])],
      records: held,
    });
    await openFromName();
    expect(tabLabels()).toEqual(['Alpha', 'Jobs']);
    await click(screen.getByRole('tab', { name: 'Jobs' }));
    const panel = screen.getByRole('tabpanel', { name: 'Jobs' });
    expect(within(panel).getAllByTestId('job-row')).toHaveLength(2);
    expect(within(panel).queryByRole('group', { name: 'Actions' })).toBeNull();
    await settle();
    // App listed the records once at mount; the tab asked for nothing more and reported nothing to poll.
    expect(jobs.listJobs).toHaveBeenCalledOnce();
    for (const name of ['runAction', 'answer', 'cancel', 'message', 'openJob', 'markJobOpened'] as const) {
      expect(jobs[name]).not.toHaveBeenCalled();
    }
    expect(jobs.setVisibleJobs.mock.calls.flatMap(([request]) => request.keys)).toEqual([]);
    expect(openPage.mock.calls).toEqual([[PLUGIN_A, 'a1', REPO]]);
  });

  it('with no plugin enabled, shows the breadcrumb, name, path, state and only the Jobs tab, and never calls openPage', async () => {
    const { openPage } = await renderApp();
    await openFromName();
    expect(breadcrumb().textContent).toBe('Repos›app');
    expect(screen.getByRole('heading', { level: 1, name: 'app' })).toBeTruthy();
    expect(screen.getByTestId('repo-page-path').textContent).toBe(DISPLAY_PATH);
    expect(screen.getByTestId('repo-page-state')).toBeTruthy();
    expect(tabLabels()).toEqual(['Jobs']);
    expect(selectedTab()).toBe('Jobs');
    await settle();
    expect(openPage).not.toHaveBeenCalled();
  });

  it('lists running and waiting jobs first, then the newest 20 finished, newest first in each part', async () => {
    const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T00:00:00.000Z`;
    const finished = Array.from({ length: 22 }, (_, i) => record(`f${i + 1}`, { state: 'done', startedAt: day(i + 1) }));
    const live = [record('run-old', { startedAt: day(2) }), record('wait-new', { state: 'waiting', startedAt: day(25) })];
    await renderApp({ enabled: [pagePlugin(PLUGIN_A, [], [SHIP])], records: [...finished, ...live, record('other', { repo: '/code/other' })] });
    await openFromName();
    const rows = within(screen.getByRole('tabpanel', { name: 'Jobs' })).getAllByTestId('job-row');
    const started = rows.map((row) => row.querySelector('time')!.getAttribute('dateTime'));
    expect(started).toEqual([day(25), day(2), ...Array.from({ length: 20 }, (_, i) => day(22 - i))]);
  });

  it("shows PluginErrorCard in a tab whose openPage returns STALE", async () => {
    await renderApp({
      enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }])],
      openPage: async () => ({ ok: false, kind: 'STALE', message: 'The repo is not in the latest scan.', stderr: '' }),
    });
    await openFromName();
    const panel = screen.getByRole('tabpanel', { name: 'Alpha' });
    const errorCard = within(panel).getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
    expect(errorCard.textContent).toContain('The repo is not in the latest scan.');
    expect(tabLabels()).toEqual(['Alpha', 'Jobs']);
  });

  it("moves focus between tabs with the arrow keys without opening them", async () => {
    const { openPage } = await renderApp({ enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }, { id: 'a2', title: 'Beta' }])] });
    await openFromName();
    const [alpha, beta, jobsTab] = tabs();
    act(() => alpha!.focus());
    fireEvent.keyDown(alpha!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(beta);
    fireEvent.keyDown(beta!, { key: 'End' });
    expect(document.activeElement).toBe(jobsTab);
    fireEvent.keyDown(jobsTab!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(alpha);
    fireEvent.keyDown(alpha!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(jobsTab);
    fireEvent.keyDown(jobsTab!, { key: 'Home' });
    expect(document.activeElement).toBe(alpha);
    fireEvent.keyDown(alpha!, { key: 'a' });
    expect(document.activeElement).toBe(alpha);
    expect(selectedTab()).toBe('Alpha');
    expect(openPage).toHaveBeenCalledOnce();
    expect(alpha!.tabIndex).toBe(0);
    expect(beta!.tabIndex).toBe(-1);
  });
});

describe('opening the repo page from a card', () => {
  it("opens the repo page with that plugin tab selected when a card's page action names a repo.page", async () => {
    const { openPage } = await renderApp({
      enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }, { id: 'a2', title: 'Second' }])],
      cards: [cardFor(PLUGIN_A, [{ label: 'Open second', target: { page: 'a2' } }])],
    });
    await click(within(screen.getByTestId('plugin-card-slot')).getByRole('button', { name: 'Open second' }));
    expect(selectedTab()).toBe('Second');
    expect(openPage.mock.calls).toEqual([[PLUGIN_A, 'a2', REPO]]);
    expect(screen.getByRole('tabpanel', { name: 'Second' }).textContent).toContain('page body');
  });

  it("opens the repo page with the Jobs tab selected from the card's Jobs control", async () => {
    const { openPage } = await renderApp({
      enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }], [SHIP])],
      records: [record('job-1', { state: 'done' })],
    });
    await click(within(screen.getByTestId('repo-card')).getByRole('button', { name: 'Jobs (1)' }));
    expect(selectedTab()).toBe('Jobs');
    expect(within(screen.getByRole('tabpanel', { name: 'Jobs' })).getAllByTestId('job-row')).toHaveLength(1);
    expect(openPage).not.toHaveBeenCalled();
  });

  it("returns from a job opened on the Jobs tab to that tab through the job page's breadcrumb", async () => {
    const { jobs } = await renderApp({ enabled: [pagePlugin(PLUGIN_A, [], [SHIP])], records: [record('job-1', { state: 'done' })] });
    await openFromName();
    await click(within(screen.getByTestId('job-row')).getByRole('button'));
    expect(jobs.openJob.mock.calls).toEqual([[{ pluginPath: PLUGIN_A, jobId: 'job-1' }]]);
    expect(breadcrumb().textContent).toBe('Repos›app›Jobs›Ship');
    await click(within(breadcrumb()).getByRole('button', { name: 'Jobs' }));
    expect(selectedTab()).toBe('Jobs');
    expect(breadcrumb().textContent).toBe('Repos›app');
  });

  it("returns from a job that a plugin tab's run action started to the repo page's Jobs tab through the breadcrumb", async () => {
    const { jobs } = await renderApp({
      enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }], [SHIP])],
      openPage: async () => ({
        ok: true,
        value: { protocolVersion: 0, primitives: [{ type: 'code', text: 'ready' }], actions: [{ label: 'Ship it', target: { run: 'ship' } }] },
      }),
    });
    jobs.runAction.mockImplementation(async () => ({ ok: true, jobId: 'job-9', job: record('job-9') }));
    await openFromName();
    const panel = () => within(screen.getByRole('tabpanel', { name: 'Alpha' }));
    await click(panel().getByRole('button', { name: 'Ship it' }));
    expect(jobs.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN_A, actionId: 'ship', repo: REPO, input: {} }]]);
    // The started job's page opens at once.
    expect(jobs.openJob.mock.calls).toEqual([[{ pluginPath: PLUGIN_A, jobId: 'job-9' }]]);
    expect(screen.queryByRole('tablist')).toBeNull();
    await click(within(breadcrumb()).getByRole('button', { name: 'Jobs' }));
    expect(breadcrumb().textContent).toBe('Repos›app');
    expect(selectedTab()).toBe('Jobs');
  });
});

describe('a page that declares inputs', () => {
  const TASK = { kind: 'repo.page', id: 'task', view: 'task', title: 'Task', inputs: ['task'] };
  const withTask = (extra: EnabledPlugin['contributions'] = []): EnabledPlugin => ({
    path: PLUGIN_A,
    contributions: [{ kind: 'repo.page', id: 'a1', view: 'a1', title: 'Alpha' }, TASK, ...extra],
  });
  const taskRow = (input?: Record<string, string>): PageResult => ({
    ok: true,
    value: {
      protocolVersion: 1,
      primitives: [{ type: 'list', groups: [{ items: [{ title: 'Fix login', target: { page: 'task', ...(input === undefined ? {} : { input }) } }] }] }],
    },
  });
  const taskPage: PageResult = { ok: true, value: { protocolVersion: 1, primitives: [{ type: 'badge', label: 'Fix login', tone: 'neutral' }] } };
  const answer: PluginsApi['openPage'] = async (_path, pageId) => (pageId === 'task' ? taskPage : taskRow({ task: 't-1' }));

  it('draws no tab for it, and keeps the tab of a page without inputs', async () => {
    const { openPage } = await renderApp({ enabled: [withTask()], openPage: answer });
    await openFromName();
    expect(tabLabels()).toEqual(['Alpha', 'Jobs']);
    expect(openPage.mock.calls).toEqual([[PLUGIN_A, 'a1', REPO]]);
  });

  // A version 1 page action, since a page target with input fails validation in version 0 (ADR-0066 clause 3).
  const taskButton: PageResult = {
    ok: true,
    value: { protocolVersion: 1, primitives: [], actions: [{ label: 'Open task', target: { page: 'task', input: { task: 't-1' } } }] },
  };
  it.each<[string, PageResult, string]>([
    ['a list row', taskRow({ task: 't-1' }), 'Fix login'],
    ['a page action button', taskButton, 'Open task'],
  ])('opens it with the input and its breadcrumb when the user clicks %s whose target names it', async (_name, alpha, control) => {
    const { openPage } = await renderApp({
      enabled: [withTask()],
      openPage: async (_path, pageId) => (pageId === 'task' ? taskPage : alpha),
    });
    await openFromName();
    await click(within(screen.getByRole('tabpanel', { name: 'Alpha' })).getByRole('button', { name: control }));
    expect(openPage.mock.calls).toEqual([
      [PLUGIN_A, 'a1', REPO],
      [PLUGIN_A, 'task', REPO, { task: 't-1' }],
    ]);
    expect(breadcrumb().textContent).toBe('Repos›app›Alpha›Fix login');
    // The repo page and its tabs stay mounted, hidden, under the input page.
    expect(tabs()).toEqual([]);
    expect(screen.getAllByRole('tab', { hidden: true }).map((tab) => tab.textContent)).toEqual(['Alpha', 'Jobs']);
  });

  it('opens it without a tab from a card target that gives no input', async () => {
    const { openPage } = await renderApp({
      enabled: [withTask([{ kind: 'repo.card', id: 'card', view: 'card' }])],
      openPage: answer,
      cards: [cardFor(PLUGIN_A, [{ label: 'Open task', target: { page: 'task' } }])],
    });
    await click(within(screen.getByTestId('plugin-card-slot')).getByRole('button', { name: 'Open task' }));
    expect(tabLabels()).toEqual(['Alpha', 'Jobs']);
    expect(selectedTab()).toBeUndefined();
    expect(openPage.mock.calls).toEqual([[PLUGIN_A, 'task', REPO]]);
    expect(within(screen.getByRole('tabpanel', { name: 'Task' })).getByText('Fix login')).toBeTruthy();
  });

  describe('opened by page id with no input, as a card target does', () => {
    const CARD = { kind: 'repo.card', id: 'card', view: 'card' };
    const GATED_TASK = { ...TASK, when: { files: ['.task'] } };
    const cardResult = (repoRealpath: string) => (state: typeof initialPluginState) =>
      applyResult(state, { scanId: 1, ...cardFor(PLUGIN_A), repoRealpath });
    const needsReview = (state: typeof initialPluginState) =>
      applyResult(state, {
        scanId: 1,
        pluginPath: PLUGIN_A,
        viewId: 'card',
        repoRealpath: REPO,
        result: { ok: false, kind: 'NEEDS_REVIEW', message: 'changed', stderr: '' },
      });
    const ENTRY = { id: REPO, name: 'app', path: REPO, displayPath: DISPLAY_PATH, status: 'loaded' as const, details: DETAILS };

    it.each<[string, EnabledPlugin['contributions'], ((state: typeof initialPluginState) => typeof initialPluginState)[], string, 'opens' | 'not on repo' | 'first tab']>([
      ['an inputs page of a plugin with no repo.card', [TASK], [], 'task', 'opens'],
      ['a when-gated inputs page with a card result for the repo', [CARD, GATED_TASK], [cardResult(REPO)], 'task', 'opens'],
      ['a when-gated inputs page with no card result for the repo', [CARD, GATED_TASK], [], 'task', 'not on repo'],
      ['a when-gated inputs page with a card result for another repo only', [CARD, GATED_TASK], [cardResult('/code/other')], 'task', 'not on repo'],
      ['a page id the plugin does not declare', [TASK], [], 'gone', 'not on repo'],
      ['a nav.page that declares inputs', [{ ...TASK, kind: 'nav.page' }], [], 'task', 'not on repo'],
      ['an inputs page of a plugin main disabled', [CARD, TASK], [needsReview], 'task', 'first tab'],
    ])('%s', async (_name, contributions, steps, pageId, outcome) => {
      const plugins = steps.reduce((s, step) => step(s), setContributions(initialPluginState, [{ path: PLUGIN_A, contributions }]));
      const openPage = vi.fn<(path: string, pageId: string, repo: string) => Promise<PageResult>>(async () => taskPage);
      const onSelectTab = vi.fn();
      render(
        <JobsStoreProvider value={createJobsStore(null, initialJobsState)}>
          <RepoPage
            realpath={REPO}
            entry={ENTRY}
            plugins={plugins}
            tab={{ kind: 'plugin', pluginPath: PLUGIN_A, pageId }}
            onSelectTab={onSelectTab}
            onOpenRepos={vi.fn()}
            openPage={openPage}
            actionHandlers={() => ({ declared: undefined, runAction: vi.fn(pending), onOpenJob: vi.fn(), openPage: vi.fn(pending) })}
            runAction={vi.fn(pending)}
            onOpenJob={vi.fn()}
            visit={0}
          />
        </JobsStoreProvider>,
      );
      await settle();
      expect(tabs().some((tab) => tab.textContent === 'Task')).toBe(false);
      const errorCard = screen.queryByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
      if (outcome === 'opens') {
        expect(openPage.mock.calls).toEqual([[PLUGIN_A, 'task', REPO]]);
        expect(within(screen.getByRole('tabpanel', { name: 'Task' })).getByText('Fix login')).toBeTruthy();
        expect(errorCard).toBeNull();
      } else if (outcome === 'not on repo') {
        expect(openPage).not.toHaveBeenCalled();
        expect(errorCard?.textContent).toContain('The plugin declares no such page for this repo.');
      } else {
        // A disabled plugin's page falls back to the first tab, here Jobs, before any page lookup.
        expect(openPage).not.toHaveBeenCalled();
        expect(errorCard).toBeNull();
        expect(onSelectTab).toHaveBeenCalledWith({ kind: 'jobs' });
      }
    });
  });

  it('gives the header no nav entry for a nav page that declares inputs, and keeps the others', async () => {
    await renderApp({
      enabled: [
        {
          path: PLUGIN_A,
          contributions: [
            { kind: 'nav.page', id: 'overview', view: 'overview', title: 'Overview' },
            { kind: 'nav.page', id: 'find', view: 'find', title: 'Find', inputs: ['q'] },
          ],
        },
      ],
    });
    const nav = screen.getByRole('navigation', { name: 'Plugin pages' });
    expect(within(nav).getAllByRole('button').map((button) => button.textContent)).toEqual(['Overview']);
  });
});

describe('the shown tab', () => {
  const GATED = { id: 'b1', title: 'Bravo', when: { files: ['.bravo'] } };
  const gatedCard = (scanId: number) => ({ scanId, ...cardFor(PLUGIN_B) });

  it.each<[string, RenderOptions, (store: ReturnType<typeof createPluginStore>) => void, string]>([
    [
      'a card result makes an earlier plugin tab appear',
      { enabled: [pagePlugin(PLUGIN_B, [GATED]), pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }])] },
      (store) => store.applyResult(gatedCard(1)),
      'Alpha',
    ],
    [
      'a plugin is enabled ahead of the shown one',
      { enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }])] },
      (store) => store.setContributions([pagePlugin(PLUGIN_B, [{ id: 'b1', title: 'Bravo' }]), pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }])]),
      'Alpha',
    ],
    [
      'a card result makes a plugin tab appear while Jobs is the only tab',
      { enabled: [pagePlugin(PLUGIN_B, [GATED])] },
      (store) => store.applyResult(gatedCard(1)),
      'Jobs',
    ],
  ])('stays the first tab shown when %s', async (_name, options, change, shown) => {
    const { openPage, store } = await renderApp(options);
    await openFromName();
    expect(selectedTab()).toBe(shown);
    const calls = openPage.mock.calls.length;
    await act(async () => change(store));
    expect(selectedTab()).toBe(shown);
    expect(openPage).toHaveBeenCalledTimes(calls);
  });

  it("keeps a when-gated tab shown, and its page mounted, through a Refresh that doesn't send its card result again", async () => {
    const { openPage, send } = await renderApp({ enabled: [pagePlugin(PLUGIN_B, [GATED])], cards: [cardFor(PLUGIN_B)] });
    await openFromName();
    expect(selectedTab()).toBe('Bravo');
    await send({ type: 'scanStarted', roots: ['/code'], scanId: 2 });
    await send({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: DISPLAY_PATH, maybeWorktree: false });
    expect(selectedTab()).toBe('Bravo');
    await send({ type: 'scanFinished' });
    expect(tabLabels()).toEqual(['Bravo', 'Jobs']);
    expect(selectedTab()).toBe('Bravo');
    expect(screen.getByRole('tabpanel', { name: 'Bravo' }).textContent).toContain('page body');
    expect(openPage).toHaveBeenCalledOnce();
  });

  it("keeps a when-gated tab that isn't shown through a Refresh that doesn't send its card result again", async () => {
    const { send } = await renderApp({
      enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha', when: { files: ['.alpha'] } }]), pagePlugin(PLUGIN_B, [GATED])],
      cards: [cardFor(PLUGIN_A), cardFor(PLUGIN_B)],
    });
    await openFromName();
    expect(tabLabels()).toEqual(['Alpha', 'Bravo', 'Jobs']);
    expect(selectedTab()).toBe('Alpha');
    await send({ type: 'scanStarted', roots: ['/code'], scanId: 2 });
    await send({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: DISPLAY_PATH, maybeWorktree: false });
    await send({ type: 'scanFinished' });
    expect(tabLabels()).toEqual(['Alpha', 'Bravo', 'Jobs']);
    expect(selectedTab()).toBe('Alpha');
  });
});

describe('a when-gated tab, when another repo gets a card result for the same view', () => {
  const OTHER = '/Users/me/code/other';
  const enabled = [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }]), pagePlugin(PLUGIN_B, [{ id: 'b1', title: 'Bravo', when: { files: ['.bravo'] } }])];
  const found = (realpath: string): ScanEvent => ({
    type: 'repoFound',
    id: realpath,
    name: realpath === REPO ? 'app' : 'other',
    path: realpath,
    realpath,
    displayPath: realpath,
    maybeWorktree: false,
  });
  const otherCard = (scanId: number) => ({ scanId, ...cardFor(PLUGIN_B), repoRealpath: OTHER });

  it('stays when the only newer result comes from an approval or finished job, tagged with the last finished scan', async () => {
    const { send, store } = await renderApp({ enabled, cards: [cardFor(PLUGIN_B)] });
    await openFromName();
    // A scan in which main sent no card result.
    await send({ type: 'scanStarted', roots: ['/code'], scanId: 2 });
    await send(found(REPO));
    await send(found(OTHER));
    await send({ type: 'scanFinished' });
    expect(tabLabels()).toEqual(['Alpha', 'Bravo', 'Jobs']);
    await act(async () => store.applyResult(otherCard(2)));
    expect(tabLabels()).toEqual(['Alpha', 'Bravo', 'Jobs']);
  });

  it("hides only once a running scan that sent the view to another repo finishes without sending it to this repo", async () => {
    const { send, store } = await renderApp({ enabled, cards: [cardFor(PLUGIN_B)] });
    await openFromName();
    expect(tabLabels()).toEqual(['Alpha', 'Bravo', 'Jobs']);
    await send({ type: 'scanStarted', roots: ['/code'], scanId: 2 });
    await send(found(REPO));
    await send(found(OTHER));
    await act(async () => store.applyResult(otherCard(2)));
    expect(tabLabels()).toEqual(['Alpha', 'Bravo', 'Jobs']);
    await send({ type: 'scanFinished' });
    expect(tabLabels()).toEqual(['Alpha', 'Jobs']);
    expect(selectedTab()).toBe('Alpha');
  });
});

describe('repoPageTabs', () => {
  const OTHER = '/Users/me/code/other';
  const GATED = { kind: 'repo.page' as const, id: 'gated', view: 'gated', when: { files: ['.flows.yaml'] } };
  const OPEN = { kind: 'repo.page' as const, id: 'open', view: 'open' };
  const CARD = { kind: 'repo.card' as const, id: 'card', view: 'card' };
  const CACHED = { kind: 'repo.card' as const, id: 'cached', view: 'cached', statusOnRefresh: false };
  type Step = (state: typeof initialPluginState) => typeof initialPluginState;
  const finish = (scanId: number): Step => (state) => scanFinished(scanStarted(state, scanId), scanId, [REPO, OTHER]);
  const start = (scanId: number): Step => (state) => scanStarted(state, scanId);
  const cardIn =
    (scanId: number, over: { repoRealpath?: string; viewId?: string } = {}): Step =>
    (state) =>
      applyResult(state, { scanId, ...cardFor(PLUGIN_A), ...over });
  const toOther = { repoRealpath: OTHER };

  it.each<[string, EnabledPlugin['contributions'], Step[], string[]]>([
    ['a page with no when rule, with no card result', [CARD, OPEN], [finish(1)], ['open']],
    ['a page that declares inputs, beside one that does not', [CARD, OPEN, { ...OPEN, id: 'task', view: 'task', inputs: ['task'] }], [finish(1)], ['open']],
    ['a when-gated page of a plugin with no repo.card', [GATED], [finish(1)], ['gated']],
    ['a when-gated page with no card result for the repo', [CARD, GATED], [finish(1)], []],
    ['a when-gated page with a card result from the newest finished scan', [CARD, GATED], [start(1), cardIn(1), finish(1)], ['gated']],
    ['a when-gated page with a card result from a scan still running', [CARD, GATED], [finish(1), start(2), cardIn(2)], ['gated']],
    ['a when-gated page with a card result and no finished scan yet', [CARD, GATED], [start(1), cardIn(1)], ['gated']],
    // An older result counts until a newer finished scan shows main called its view for another repo and not this one.
    [
      'an older card result whose view the newest finished scan sent to another repo only',
      [CARD, GATED],
      [start(1), cardIn(1), finish(1), start(2), cardIn(2, toOther), finish(2)],
      [],
    ],
    ['an older card result whose view the newest finished scan sent nowhere', [CARD, GATED], [start(1), cardIn(1), finish(1), finish(2)], ['gated']],
    // Approval and finished-job results carry the last finished scan's id and cover one plugin or one repo.
    [
      'an older card result whose view only an approval or finished job sent to another repo since',
      [CARD, GATED],
      [start(1), cardIn(1), finish(1), finish(2), cardIn(2, toOther)],
      ['gated'],
    ],
    [
      'a card result whose view an approval or finished job then sent to another repo with the same scan id',
      [CARD, GATED],
      [start(1), cardIn(1), finish(1), cardIn(1, toOther)],
      ['gated'],
    ],
    [
      'an older card result whose view a running scan sent to another repo',
      [CARD, GATED],
      [start(1), cardIn(1), finish(1), start(2), cardIn(2, toOther)],
      ['gated'],
    ],
    [
      'a card result older than the newest finished scan, whose view a later running scan sent to another repo',
      [CARD, GATED],
      [start(1), cardIn(1), finish(1), finish(2), start(3), cardIn(3, toOther)],
      ['gated'],
    ],
    [
      'an older card result whose view a running scan sent to another repo, once that scan finishes',
      [CARD, GATED],
      [start(1), cardIn(1), finish(1), start(2), cardIn(2, toOther), finish(2)],
      [],
    ],
    [
      'an older card result once a scan finishes again, when only an approval or finished job sent its view elsewhere in between',
      [CARD, GATED],
      [start(1), cardIn(1), finish(1), finish(2), cardIn(2, toOther), finish(2)],
      ['gated'],
    ],
    [
      'an older card result whose view only an older scan sent to another repo',
      [CARD, GATED],
      [start(1), cardIn(1), cardIn(1, toOther), finish(1), finish(2)],
      ['gated'],
    ],
    [
      'an older card result whose plugin sent only another view to another repo since',
      [CARD, { ...CARD, id: 'card2', view: 'card2' }, GATED],
      [start(1), cardIn(1), finish(1), start(2), cardIn(2, { ...toOther, viewId: 'card2' }), finish(2)],
      ['gated'],
    ],
    [
      'an older card result of a view Refresh never calls, sent to another repo since',
      [CACHED, GATED],
      [start(1), cardIn(1, { viewId: 'cached' }), finish(1), start(2), cardIn(2, { ...toOther, viewId: 'cached' }), finish(2)],
      ['gated'],
    ],
  ])('%s', (_name, contributions, steps, ids) => {
    const state = steps.reduce((s, step) => step(s), setContributions(initialPluginState, [{ path: PLUGIN_A, contributions }]));
    expect(repoPageTabs(state, REPO).map((tab) => tab.pageId)).toEqual(ids);
  });

  it('keeps the shown tab while its plugin declares the page, even with no card result', () => {
    const state = finish(1)(setContributions(initialPluginState, [{ path: PLUGIN_A, contributions: [CARD, GATED] }]));
    expect(repoPageTabs(state, REPO, { kind: 'plugin', pluginPath: PLUGIN_A, pageId: 'gated' }).map((tab) => tab.pageId)).toEqual(['gated']);
    expect(repoPageTabs(state, REPO, { kind: 'plugin', pluginPath: PLUGIN_A, pageId: 'other' })).toEqual([]);
    expect(repoPageTabs(state, REPO, { kind: 'jobs' })).toEqual([]);
  });

  it('gives no tab to a page that declares inputs, even while it is shown', () => {
    const TASK = { ...OPEN, id: 'task', view: 'task', inputs: ['task'] };
    const state = finish(1)(setContributions(initialPluginState, [{ path: PLUGIN_A, contributions: [TASK] }]));
    expect(repoPageTabs(state, REPO, { kind: 'plugin', pluginPath: PLUGIN_A, pageId: 'task' })).toEqual([]);
  });
});

describe('a repo missing from the latest scan', () => {
  it('shows the not-scanned message, no tab and calls no plugin', async () => {
    const openPage = vi.fn<(path: string, pageId: string, repo: string) => Promise<PageResult>>(async () => page('never'));
    const plugins = setContributions(initialPluginState, [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }], [SHIP])]);
    const runAction = vi.fn<PluginJobsApi['runAction']>(pending);
    const actionHandlers = vi.fn();
    render(
      <JobsStoreProvider value={createJobsStore(null, initialJobsState)}>
        <RepoPage
          realpath={REPO}
          entry={undefined}
          plugins={plugins}
          tab={{ kind: 'plugin', pluginPath: PLUGIN_A, pageId: 'a1' }}
          onSelectTab={vi.fn()}
          onOpenRepos={vi.fn()}
          openPage={openPage}
          actionHandlers={actionHandlers}
          runAction={runAction}
          onOpenJob={vi.fn()}
          visit={0}
        />
      </JobsStoreProvider>,
    );
    await settle();
    expect(screen.getByText(REPO_NOT_SCANNED_MESSAGE).textContent).toBe('This repo is not in the last scan');
    expect(breadcrumb().textContent).toBe(`Repos›${REPO}`);
    expect(tabs()).toEqual([]);
    expect(openPage).not.toHaveBeenCalled();
    expect(actionHandlers).not.toHaveBeenCalled();
    expect(runAction).not.toHaveBeenCalled();
  });

  it('shows the message once a later scan drops the repo, and asks main nothing more', async () => {
    const { openPage, send } = await renderApp({ enabled: [pagePlugin(PLUGIN_A, [{ id: 'a1', title: 'Alpha' }])] });
    await openFromName();
    expect(openPage).toHaveBeenCalledOnce();
    await send({ type: 'scanStarted', roots: ['/code'], scanId: 2 });
    await send({ type: 'scanFinished' });
    expect(screen.getByText(REPO_NOT_SCANNED_MESSAGE)).toBeTruthy();
    expect(tabs()).toEqual([]);
    expect(openPage).toHaveBeenCalledOnce();
  });
});

describe('App navigation state', () => {
  it('has no repoJobs view', () => {
    expect(readFileSync('src/renderer/App.tsx', 'utf8')).not.toContain('repoJobs');
  });
});
