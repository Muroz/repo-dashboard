// @vitest-environment jsdom

// With no plugin enabled, or only version 0 plugins and no job records, the
// app renders no job UI except the header's Jobs entry, the Jobs view it
// opens and each card's "Jobs (N)" control, never calls the run, answer,
// cancel or message job IPC methods, and the `repo.card` slot looks as it did
// before version 1 (ADR-0047 clause 16, ADR-0057 clause 15, ADR-0062 clause 5,
// ADR-0064 clauses 1 and 2).

import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PluginCardResult,
  PluginContributions,
  PluginJobRecord,
  PluginJobsApi,
  PluginRecord,
  PluginsApi,
  RepoDashboardApi,
  ScanEvent,
} from '../../shared/types';
import { App } from '../App';
import { slotLinkClassName } from '../plugins/PluginCardSlot';

const pending = () => new Promise<never>(() => {});

const REPO = '/code/app';
const PLUGIN = '/plugins/lint';

const v0Record: PluginRecord = { path: PLUGIN, kind: 'folder', enabled: true, approvedHashes: { command: 'c1', manifest: 'm1' } };
const v0Contributions: PluginContributions = {
  path: PLUGIN,
  contributions: [
    { kind: 'repo.card', id: 'card', title: 'Lint', view: 'card' },
    { kind: 'repo.page', id: 'details', title: 'Lint details', view: 'details' },
  ],
};

interface ApiOptions {
  records?: PluginRecord[];
  contributions?: PluginContributions[];
  /** The job records main already holds, which `listJobs` returns. */
  jobs?: PluginJobRecord[];
}

/**
 * A full preload API with no network and no real IPC (ADR-0002 clause 2). Every
 * call this file doesn't answer stays pending. The four job calls a user's
 * press starts are spies, so a test can prove nothing called them.
 */
function makeApi({ records = [], contributions = [], jobs: heldJobs = [] }: ApiOptions = {}) {
  let sendScan: (event: ScanEvent) => void = () => {};
  let sendCard: (result: PluginCardResult) => void = () => {};
  const jobSpies = {
    runAction: vi.fn<PluginJobsApi['runAction']>(pending),
    answer: vi.fn<PluginJobsApi['answer']>(pending),
    cancel: vi.fn<PluginJobsApi['cancel']>(pending),
    message: vi.fn<PluginJobsApi['message']>(pending),
  };
  const listJobs = vi.fn<PluginJobsApi['listJobs']>(async () => heldJobs);
  const jobs: PluginJobsApi = {
    ...jobSpies,
    openJob: pending,
    listJobs,
    setVisibleJobs: async () => undefined,
    markJobOpened: pending,
    onJobUpdate: () => () => {},
  };
  const plugins: PluginsApi = {
    list: async () => records,
    summaries: pending,
    pick: pending,
    review: pending,
    confirmWarning: pending,
    approve: pending,
    disable: pending,
    remove: pending,
    openLink: pending,
    openPage: pending,
    cachedPage: pending,
    contributions: async () => contributions,
    onCardResult: (listener) => {
      sendCard = listener;
      return () => {};
    },
  };
  const answers: Partial<RepoDashboardApi> = {
    onScanEvent: (listener) => {
      sendScan = listener;
      return () => {};
    },
    onHostCounts: () => () => {},
    startScan: () => {},
    plugins,
    jobs,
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
    onNavigateBack: () => () => {},
  };
  const api = new Proxy({} as RepoDashboardApi, {
    get: (_target, name) => Reflect.get(answers, name) ?? pending,
  });
  return {
    api,
    jobSpies,
    listJobs,
    /** Runs one scan that finds `REPO`, sending `card` as its plugin result when given. */
    scan: async (card?: Omit<PluginCardResult, 'scanId'>) => {
      // Lets the mount's `list()` and `contributions()` answers reach the plugin
      // store first, as the store drops a result for a plugin it doesn't hold.
      await act(async () => {});
      await act(async () => {
        sendScan({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
        sendScan({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: REPO, maybeWorktree: false });
        sendScan({
          type: 'repoDetails',
          scanId: 1,
          id: REPO,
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
        if (card !== undefined) sendCard({ scanId: 1, ...card });
        sendScan({ type: 'discoveryFinished' });
        sendScan({ type: 'scanFinished' });
      });
    },
  };
}

const v0CardResult: Omit<PluginCardResult, 'scanId'> = {
  pluginPath: PLUGIN,
  viewId: 'card',
  repoRealpath: REPO,
  result: {
    ok: true,
    value: {
      protocolVersion: 0,
      primitives: [{ type: 'badge', label: 'Lint clean', tone: 'success' }],
      actions: [{ label: 'Details', target: { page: 'details' } }],
    },
  },
};

/** Puts the API where the preload puts it, then renders `AppComponent` from it as `renderer.ts` does. */
function renderApp(AppComponent: typeof App, api: RepoDashboardApi) {
  Object.assign(window, { repoDashboard: api });
  return render(<AppComponent api={window.repoDashboard} />);
}

const card = () => screen.getByTestId('repo-card');

/** The card's Jobs control, which shows whatever plugins are enabled (ADR-0062 clause 5). */
const cardJobs = () => within(card()).getByRole('button', { name: /^Jobs \(\d+\)$/ });

const JOBS_NAME_ROLES = ['button', 'link', 'tab', 'menuitem', 'navigation', 'region', 'group', 'list', 'listitem', 'heading'];

/** The header's Jobs nav entry, which shows whatever plugins are enabled (ADR-0064 clause 1). */
const jobsEntry = () => within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Jobs' });

/**
 * Throws if `root` holds anything named 'Jobs' other than `allowed`, a job
 * row, a job in the card slot or behind its "N more" control, or an Open-job
 * control.
 */
function expectNoJobUi(root: HTMLElement = document.body, allowed: HTMLElement | null = null) {
  const q = within(root);
  const others = (found: HTMLElement[]) => found.filter((element) => element !== allowed);
  for (const role of JOBS_NAME_ROLES) expect(others(q.queryAllByRole(role, { name: 'Jobs' })), role).toEqual([]);
  expect(others(q.queryAllByLabelText('Jobs'))).toEqual([]);
  expect(others(q.queryAllByTitle('Jobs'))).toEqual([]);
  expect(others(q.queryAllByText('Jobs'))).toEqual([]);
  expect(q.queryByTestId('job-row')).toBeNull();
  for (const testId of ['waiting-job', 'failed-job', 'running-job', 'more-job']) expect(q.queryByTestId(testId), testId).toBeNull();
  // The card's editor opener also reads "Open"; any other Open control is a job's.
  const openControls = [...q.queryAllByRole('button'), ...q.queryAllByRole('link')].filter(
    (control) => control.textContent === 'Open' && control.getAttribute('aria-label') !== 'Open app in VS Code',
  );
  expect(openControls).toEqual([]);
}

function expectNoJobCalls(jobSpies: ReturnType<typeof makeApi>['jobSpies']) {
  for (const spy of Object.values(jobSpies)) expect(spy).toHaveBeenCalledTimes(0);
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  cleanup();
  vi.doUnmock('../store/jobsStore');
});

describe('expectNoJobUi', () => {
  it.each([
    ['a link', <a href="#jobs">Jobs</a>],
    ['a tab', <div role="tab">Jobs</div>],
    ['a navigation landmark', <nav aria-label="Jobs" />],
    ['a labelled region', <section aria-label="Jobs" />],
    ['a labelled input', <input aria-label="Jobs" />],
    ['an aria-labelledby name', <><span id="jobs-name">Jobs</span><div role="group" aria-labelledby="jobs-name" /></>],
    ['an icon button with only a title', <button type="button" title="Jobs" />],
    ['an Open-job button', <button type="button" aria-label="Open Needs a decision">Open</button>],
    ['an Open-job link', <a href="#job" aria-label="Open job 1">Open</a>],
  ])('catches %s', (_name, markup) => {
    const { container } = render(markup);
    expect(() => expectNoJobUi(container)).toThrow();
  });

  it('passes ordinary card controls, including the editor opener and Open Terminal', () => {
    const { container } = render(
      <>
        <button type="button" aria-label="Open app in VS Code">Open</button>
        <button type="button" aria-label="Open Terminal" />
        <button type="button">Details</button>
        <nav aria-label="Plugin pages" />
      </>,
    );
    expect(() => expectNoJobUi(container)).not.toThrow();
  });

  it('passes the one allowed Jobs entry, and catches a second one', () => {
    const { container } = render(
      <>
        <button type="button">Jobs</button>
        <button type="button">Jobs</button>
      </>,
    );
    const [first, second] = within(container).getAllByRole('button');
    second!.remove();
    expect(() => expectNoJobUi(container, first!)).not.toThrow();
    container.append(second!);
    expect(() => expectNoJobUi(container, first!)).toThrow();
  });
});

describe('plugin protocol version 0 compatibility', () => {
  it('no plugin enabled: renders the Jobs entry and the card Jobs (0) control but no other job UI or plugin slot, and calls no job IPC', async () => {
    const { api, jobSpies, listJobs, scan } = makeApi();
    renderApp(App, api);
    await scan();

    expect(card()).toBeTruthy();
    expect(listJobs).toHaveBeenCalledTimes(1);
    expect(cardJobs().textContent).toBe('Jobs (0)');
    expectNoJobUi(document.body, jobsEntry());
    expect(screen.queryByTestId('plugin-card-slot')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Plugin pages' })).toBeNull();
    expectNoJobCalls(jobSpies);
  });

  it('only a version 0 plugin enabled: the card shows its badge, page action and Jobs (0), the header its Jobs entry, and no other job UI or job IPC', async () => {
    const { api, jobSpies, scan } = makeApi({ records: [v0Record], contributions: [v0Contributions] });
    renderApp(App, api);
    await scan(v0CardResult);

    const slot = within(card()).getByTestId('plugin-card-slot');
    expect(within(slot).getByText('Lint clean')).toBeTruthy();
    expect(within(slot).getAllByRole('button').map((button) => button.textContent)).toEqual(['Details']);
    // A version 0 action keeps the link look, not the bordered main button of a version 1 badge.
    expect(within(slot).getByRole('button', { name: 'Details' }).className).toBe(slotLinkClassName());
    expect(slot.contains(cardJobs())).toBe(false);
    expect(cardJobs().textContent).toBe('Jobs (0)');
    expectNoJobUi(slot);
    expectNoJobUi(document.body, jobsEntry());
    expectNoJobCalls(jobSpies);
  });

  it.each<[string, ApiOptions]>([
    ['no plugin', {}],
    ['only a version 0 plugin', { records: [v0Record], contributions: [v0Contributions] }],
  ])('%s enabled: the card counts the job records the app already holds, and shows no other job UI', async (_name, options) => {
    // Records of a plugin that is no longer enabled: one on this repo, one elsewhere.
    const held = (jobId: string, repo: string, state: PluginJobRecord['state']): PluginJobRecord => ({
      pluginPath: '/plugins/gone',
      jobId,
      actionId: 'ship',
      input: {},
      repo,
      startedAt: '2026-12-01T09:00:00.000Z',
      state,
      history: { entries: [], dropped: 0 },
      lastOpenedAt: null,
    });
    const { api, jobSpies, scan } = makeApi({
      ...options,
      jobs: [held('one', REPO, 'running'), held('two', REPO, 'done'), held('three', '/code/other', 'done')],
    });
    renderApp(App, api);
    await scan(options.contributions === undefined ? undefined : v0CardResult);

    expect(cardJobs().textContent).toBe('Jobs (2)');
    expectNoJobUi(document.body, jobsEntry());
    if (options.contributions === undefined) expect(screen.queryByTestId('plugin-card-slot')).toBeNull();
    else expect(within(card()).getByTestId('plugin-card-slot').getAttribute('data-slot-kind')).toBe('badge');
    expectNoJobCalls(jobSpies);
  });

  it.each<[string, ApiOptions]>([
    ['no plugin', {}],
    ['only a version 0 plugin', { records: [v0Record], contributions: [v0Contributions] }],
  ])('%s enabled: opening the Jobs view shows its empty groups and calls no job IPC', async (_name, options) => {
    const { api, jobSpies, scan } = makeApi(options);
    renderApp(App, api);
    await scan(options.contributions === undefined ? undefined : v0CardResult);

    await act(async () => void jobsEntry().click());
    expect(jobsEntry().getAttribute('aria-current')).toBe('page');
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Waiting for you',
      'Running',
      'Finished',
    ]);
    expect(screen.queryByTestId('job-row')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Actions' })).toBeNull();
    expectNoJobCalls(jobSpies);
  });

  it('version 0 card with a page action: the slot markup is the same with an empty jobs store as with the jobs store module mocked out', async () => {
    const withStore = makeApi({ records: [v0Record], contributions: [v0Contributions] });
    renderApp(App, withStore.api);
    await withStore.scan(v0CardResult);
    const emptyStoreMarkup = within(card()).getByTestId('plugin-card-slot').outerHTML;
    cleanup();

    vi.doMock('../store/jobsStore', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../store/jobsStore')>();
      const { createContext } = await import('react');
      const inert: import('../store/jobsStore').JobsStore = {
        getState: () => actual.initialJobsState,
        start: () => () => {},
        runReplied: () => {},
        markAnswerSent: () => null,
        answerReplied: () => {},
        answerAccepted: () => {},
        jobOpened: () => {},
        markCancelling: () => {},
        callReplied: () => {},
        markOpened: async () => null,
        reportVisible: () => () => {},
        subscribe: () => () => {},
      };
      return {
        ...actual,
        createJobsStore: () => inert,
        JobsStoreProvider: createContext<import('../store/jobsStore').JobsStore | null>(null).Provider,
        useJobsStore: () => null,
        useReportVisibleJob: () => {},
      };
    });
    const { App: AppWithoutJobs } = await import('../App');
    const withoutStore = makeApi({ records: [v0Record], contributions: [v0Contributions] });
    renderApp(AppWithoutJobs, withoutStore.api);
    await withoutStore.scan(v0CardResult);

    // The stub never asks main for records, which shows the mock took effect.
    expect(withoutStore.listJobs).toHaveBeenCalledTimes(0);
    expect(within(card()).getByTestId('plugin-card-slot').outerHTML).toBe(emptyStoreMarkup);
    expect(emptyStoreMarkup).toContain('Lint clean');
  });
});
