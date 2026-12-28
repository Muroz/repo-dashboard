// @vitest-environment jsdom
// The job list pages, the Jobs view and the job thread page: list order and
// action buttons, the Jobs entry points in the header and the card slot, the
// Jobs view's groups and rows, the thread built from the jobs store's events,
// the record-only view, STALE, a disabled plugin's job, and the visible-job
// reports (ADR-0056 clauses 6 and 7, ADR-0057 clauses 7, 9, 12 and 15,
// ADR-0058 clauses 7, 13, 14 and 15, ADR-0064 clauses 1 to 3).

import '../../src/renderer/notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type {
  OpenJobResult,
  PluginAction,
  PluginDecision,
  PluginJobEvent,
  PluginJobRecord,
  PluginJobsApi,
  PluginRunResult,
  PluginsApi,
  PluginStatus,
  RepoDashboardApi,
  ScanEvent,
} from '../../src/shared/types';
import type { ListPrimitive } from '../../src/shared/pluginViews';
import { App } from '../../src/renderer/App';
import { JobListPage, scopeActions } from '../../src/renderer/plugins/JobListPage';
import { selectJobGroups } from '../../src/renderer/selectors/jobList';
import { jobDetailText, jobRepoText, NO_REPO_LABEL } from '../../src/renderer/views/JobRow';
import { JobsView } from '../../src/renderer/views/JobsView';
import {
  buildJobThread,
  JOB_UNREACHABLE_MESSAGE,
  JobThreadPage,
  NEEDS_REVIEW_LABEL,
  shownStartTime,
} from '../../src/renderer/plugins/JobThreadPage';
import { PLUGIN_ERROR_TITLES } from '../../src/renderer/plugins/PluginErrorCard';
import { SENDER_LABELS } from '../../src/renderer/plugins/ThreadBlock';
import {
  answerAccepted,
  applyPush,
  createJobsStore,
  initialJobsState,
  jobKey,
  jobOpened,
  jobsLoaded,
  JobsStoreProvider,
  type JobsState,
  type JobsStore,
} from '../../src/renderer/store/jobsStore';
import {
  applyResult,
  createPluginStore,
  initialPluginState,
  setContributions,
  type EnabledPlugin,
  type PluginState,
} from '../../src/renderer/store/pluginStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const PLUGIN = '/plugins/flow';
const REPO = '/code/app';
const OTHER_REPO = '/code/other';
const pending = () => new Promise<never>(() => {});
const settle = () => act(async () => {});

const ACTIONS: PluginAction[] = [
  { id: 'build', label: 'Build', scope: 'repo', cancellable: true },
  { id: 'sync', label: 'Sync all', scope: 'none' },
];

const FLOW: EnabledPlugin = { path: PLUGIN, contributions: [], actions: ACTIONS };

const record = (jobId: string, over: Partial<PluginJobRecord> = {}): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId,
  actionId: 'build',
  input: { branch: 'main' },
  repo: REPO,
  startedAt: '2026-12-01T10:00:00.000Z',
  state: 'running',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...over,
});

const RECORDS: PluginJobRecord[] = [
  record('job-old-done', { state: 'done', startedAt: '2026-12-01T08:00:00.000Z' }),
  record('job-run-old', { state: 'running', startedAt: '2026-12-01T09:00:00.000Z' }),
  record('job-wait-new', { state: 'waiting', startedAt: '2026-12-01T11:00:00.000Z' }),
  record('job-failed', { state: 'failed', startedAt: '2026-12-01T10:00:00.000Z' }),
  record('job-elsewhere', { repo: OTHER_REPO }),
  record('job-free-run', { repo: null, actionId: 'sync', startedAt: '2026-12-01T07:00:00.000Z' }),
  record('job-free-done', { repo: null, actionId: 'sync', state: 'done', startedAt: '2026-12-01T12:00:00.000Z' }),
];

type JobsMocks = { [K in keyof PluginJobsApi]: Mock<PluginJobsApi[K]> };

function jobsApi(over: Partial<JobsMocks> = {}): JobsMocks {
  return {
    runAction: vi.fn<PluginJobsApi['runAction']>(pending),
    answer: vi.fn<PluginJobsApi['answer']>(async () => ({ ok: true })),
    cancel: vi.fn<PluginJobsApi['cancel']>(async () => ({ ok: true })),
    message: vi.fn<PluginJobsApi['message']>(async () => ({ ok: true })),
    openJob: vi.fn<PluginJobsApi['openJob']>(pending),
    listJobs: vi.fn<PluginJobsApi['listJobs']>(async () => []),
    setVisibleJobs: vi.fn<PluginJobsApi['setVisibleJobs']>(async () => undefined),
    markJobOpened: vi.fn<PluginJobsApi['markJobOpened']>(async () => 'OK'),
    onJobUpdate: vi.fn<PluginJobsApi['onJobUpdate']>(() => () => {}),
    ...over,
  };
}
type JobsMock = JobsMocks;

/** The mocked calls other than `openJob` and `setVisibleJobs` that a test made. None of them may run here. */
const sendingCalls = (api: JobsMock) =>
  (['runAction', 'answer', 'cancel', 'message', 'listJobs'] as const).filter((name) => api[name].mock.calls.length > 0);

const pluginState = (enabled: readonly EnabledPlugin[] = [FLOW]): PluginState => setContributions(initialPluginState, enabled);

const storeWith = (api: JobsMock, state: JobsState): JobsStore => createJobsStore(api, state);

const provide = (store: JobsStore, children: ReactNode) => <JobsStoreProvider value={store}>{children}</JobsStoreProvider>;

const rowTexts = () => screen.queryAllByTestId('job-row').map((row) => row.textContent);

describe('JobListPage', () => {
  it("lists a repo's jobs in jobList.ts order, each with action label, state and start time, and its repo actions", () => {
    const api = jobsApi();
    render(
      provide(
        storeWith(api, jobsLoaded(initialJobsState, RECORDS)),
        <JobListPage scope={{ repo: REPO }} plugins={pluginState()} runAction={api.runAction} onOpenJob={vi.fn()} />,
      ),
    );
    const at = (iso: string) => shownStartTime(iso);
    expect(rowTexts()).toEqual([
      `BuildWaiting${at('2026-12-01T11:00:00.000Z')}`,
      `BuildRunning${at('2026-12-01T09:00:00.000Z')}`,
      `BuildFailed${at('2026-12-01T10:00:00.000Z')}`,
      `BuildDone${at('2026-12-01T08:00:00.000Z')}`,
    ]);
    const actions = within(screen.getByRole('group', { name: 'Actions' })).getAllByRole('button');
    // A running job without inputs turns its action into Open; the title keeps the label.
    expect(actions.map((button) => button.title)).toEqual(['Build']);
    // The repo page's breadcrumb replaces Back (ADR-0064 clause 6).
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it("lists every running and waiting job but only the newest 20 finished ones on a repo's list", () => {
    const api = jobsApi();
    const finished = Array.from({ length: 22 }, (_, i) =>
      record(`done-${String(i).padStart(2, '0')}`, { state: 'done', startedAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` }),
    );
    const live = [record('run', { startedAt: '2026-10-01T00:00:00.000Z' }), record('wait', { state: 'waiting' })];
    render(
      provide(
        storeWith(api, jobsLoaded(initialJobsState, [...finished, ...live])),
        <JobListPage scope={{ repo: REPO }} plugins={pluginState()} runAction={api.runAction} onOpenJob={vi.fn()} />,
      ),
    );
    const states = rowTexts().map((text) => /Running|Waiting|Done/.exec(text ?? '')?.[0]);
    expect(states).toEqual(['Waiting', 'Running', ...Array<string>(20).fill('Done')]);
    // The two oldest finished jobs, started 1 and 2 November, are left out.
    const times = screen.getAllByTestId('job-row').map((row) => row.querySelector('time')!.getAttribute('dateTime'));
    expect(times.slice(2)).toEqual(finished.slice(2).reverse().map((job) => job.startedAt));
  });

  it('lists the no-repo jobs in jobList.ts order with the no-repo actions', () => {
    const api = jobsApi();
    render(
      provide(
        storeWith(api, jobsLoaded(initialJobsState, RECORDS)),
        <JobListPage scope={{ repo: null }} plugins={pluginState()} runAction={api.runAction} onOpenJob={vi.fn()} />,
      ),
    );
    expect(rowTexts()).toEqual([
      `Sync allRunning${shownStartTime('2026-12-01T07:00:00.000Z')}`,
      `Sync allDone${shownStartTime('2026-12-01T12:00:00.000Z')}`,
    ]);
    const actions = within(screen.getByRole('group', { name: 'Actions' })).getAllByRole('button');
    expect(actions.map((button) => button.title)).toEqual(['Sync all']);
  });

  it("starts a no-repo action with no repo through runAction", async () => {
    const api = jobsApi();
    render(
      provide(
        storeWith(api, initialJobsState),
        <JobListPage scope={{ repo: null }} plugins={pluginState()} runAction={api.runAction} onOpenJob={vi.fn()} />,
      ),
    );
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Sync all' })));
    expect(api.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'sync', repo: null, input: {} }]]);
  });

  it("marks a disabled plugin's jobs as needing review, keeps them clickable and offers none of its actions", () => {
    const api = jobsApi();
    const onOpenJob = vi.fn();
    render(
      provide(
        storeWith(api, jobsLoaded(initialJobsState, RECORDS)),
        <JobListPage scope={{ repo: REPO }} plugins={pluginState([])} runAction={api.runAction} onOpenJob={onOpenJob} />,
      ),
    );
    const rows = screen.getAllByTestId('job-row');
    expect(rows.every((row) => within(row).queryByText(NEEDS_REVIEW_LABEL) !== null)).toBe(true);
    // The plugin declares no labels now, so the rows show the action id.
    expect(rows[0]!.textContent).toContain('build');
    expect(screen.queryByRole('group', { name: 'Actions' })).toBeNull();
    fireEvent.click(within(rows[0]!).getAllByRole('button')[0]!);
    expect(onOpenJob).toHaveBeenCalledWith(PLUGIN, 'job-wait-new');
  });

  it('adds no text of its own when there are no jobs and no actions', () => {
    const api = jobsApi();
    const { container } = render(
      provide(
        storeWith(api, initialJobsState),
        <JobListPage scope={{ repo: null }} plugins={pluginState([])} runAction={api.runAction} onOpenJob={vi.fn()} />,
      ),
    );
    expect(container.textContent).toBe('Jobs');
  });

  it('reports each running job of an enabled plugin while mounted, and removes them on unmount', async () => {
    const api = jobsApi();
    const { unmount } = render(
      provide(
        storeWith(api, jobsLoaded(initialJobsState, [...RECORDS, record('job-cancelling', { state: 'cancelling' })])),
        <JobListPage scope={{ repo: REPO }} plugins={pluginState()} runAction={api.runAction} onOpenJob={vi.fn()} />,
      ),
    );
    await settle();
    expect(api.setVisibleJobs.mock.calls).toEqual([
      [{ keys: [{ pluginPath: PLUGIN, jobId: 'job-cancelling' }, { pluginPath: PLUGIN, jobId: 'job-run-old' }] }],
    ]);
    unmount();
    await settle();
    expect(api.setVisibleJobs.mock.calls.at(-1)).toEqual([{ keys: [] }]);
  });

  it("reports no job of a disabled plugin, so it sends nothing", async () => {
    const api = jobsApi();
    render(
      provide(
        storeWith(api, jobsLoaded(initialJobsState, RECORDS)),
        <JobListPage scope={{ repo: REPO }} plugins={pluginState([])} runAction={api.runAction} onOpenJob={vi.fn()} />,
      ),
    );
    await settle();
    expect(api.setVisibleJobs).not.toHaveBeenCalled();
  });
});

describe('scopeActions', () => {
  it('leaves out the actions of a plugin that a hash change disabled this session', () => {
    const state = applyResult(pluginState([{ ...FLOW, contributions: [{ kind: 'repo.card', id: 'card', view: 'card' }] }]), {
      scanId: 1,
      pluginPath: PLUGIN,
      viewId: 'card',
      repoRealpath: REPO,
      result: { ok: false, kind: 'NEEDS_REVIEW', message: 'changed', stderr: '' },
    });
    expect(state.actions.get(PLUGIN)).toEqual(ACTIONS);
    expect(scopeActions(state, null)).toEqual([]);
    expect(scopeActions(pluginState(), null)).toEqual([{ pluginPath: PLUGIN, action: ACTIONS[1] }]);
  });
});

const KEY = { pluginPath: PLUGIN, jobId: 'job-1' };
const T = '2026-12-01T10:00:00.000Z';

const DECISION: PluginDecision = {
  type: 'decision',
  id: 'gate',
  title: 'Merge the branch?',
  summary: 'All checks passed.',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'drop', label: 'Drop' },
  ],
};

const event = (seq: number, kind: PluginJobEvent['kind'], payload: Record<string, unknown>): PluginJobEvent => ({
  seq,
  time: T,
  jobId: 'job-1',
  kind,
  ...payload,
});

const badge = (label: string) => ({ type: 'badge', label, tone: 'neutral' });

const EVENTS: PluginJobEvent[] = [
  event(1, 'message', { message: { id: 'm1', from: 'plugin', time: T, body: [badge('Started')] } }),
  event(2, 'progress', { phase: 'Compiling', fraction: 0.5 }),
  event(3, 'log', { line: 'step one' }),
  event(4, 'decision', { decision: DECISION }),
  event(5, 'message', { message: { id: 'm2', from: 'plugin', time: T, body: [badge('Merged')] } }),
];
const DONE = event(6, 'done', { outcome: 'done', summary: 'All built.' });

function stateWith(job: PluginJobRecord, events: PluginJobEvent[] = [], pushState = job.state): JobsState {
  const loaded = jobsLoaded(initialJobsState, [job]);
  return events.length === 0 ? loaded : applyPush(loaded, { type: 'events', key: KEY, events, state: pushState });
}

function showThread({
  state,
  api = jobsApi(),
  needsReview = false,
  strict = false,
  openPage = vi.fn(async (_pageId: string, _repo: string | null): Promise<PluginRunResult<PluginStatus>> => ({
    ok: true,
    value: { protocolVersion: 0, primitives: [] },
  })),
}: {
  state: JobsState;
  api?: JobsMock;
  needsReview?: boolean;
  strict?: boolean;
  openPage?: Mock<(pageId: string, repo: string | null) => Promise<PluginRunResult<PluginStatus>>>;
}) {
  const store = storeWith(api, state);
  const openLink = vi.fn<PluginsApi['openLink']>(async () => ({ ok: true }));
  const onOpenJob = vi.fn();
  const page = (
    <JobThreadPage
      {...KEY}
      actions={ACTIONS}
      needsReview={needsReview}
      jobs={api}
      openLink={openLink}
      onOpenJob={onOpenJob}
      openPage={openPage}
      onBack={vi.fn()}
    />
  );
  const result = render(provide(store, strict ? <StrictMode>{page}</StrictMode> : page));
  return { ...result, api, store, openLink, onOpenJob, openPage };
}

const messageItems = () => [...screen.getByRole('list', { name: 'Messages' }).children] as HTMLElement[];

describe('JobThreadPage with events', () => {
  const running = record('job-1', { state: 'running' });
  const withAnswer = (state: JobsState) =>
    answerAccepted(state, KEY, 'gate', { choice: 'merge', notes: 'ship it', time: '2026-12-01T10:05:00.000Z' });

  it('calls openJob once and builds the thread from the events: messages, the decision at its seq with the answer under it, then progress', async () => {
    const api = jobsApi({ openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: true, job: running, events: EVENTS })) });
    showThread({ state: withAnswer(stateWith(running, EVENTS)), api, strict: true });
    await settle();
    expect(api.openJob.mock.calls).toEqual([[KEY]]);

    const items = messageItems();
    expect(items.map((item) => item.dataset.from)).toEqual(['plugin', 'plugin', 'user', 'plugin']);
    expect(within(items[0]!).getByText('Started')).toBeTruthy();
    expect(within(items[1]!).getByRole('heading', { name: 'Merge the branch?' })).toBeTruthy();
    expect(within(items[2]!).getByText(SENDER_LABELS.user)).toBeTruthy();
    expect(within(items[2]!).getByText('Merge')).toBeTruthy();
    expect(within(items[2]!).getByText('ship it')).toBeTruthy();
    expect(within(items[3]!).getByText('Merged')).toBeTruthy();

    // A running job's decision is no longer open, so its buttons stay off.
    expect(within(items[1]!).getByRole<HTMLButtonElement>('button', { name: 'Merge' }).disabled).toBe(true);
    expect(screen.getByText('Compiling')).toBeTruthy();
    expect(within(screen.getByLabelText('Log')).getByText('step one')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Outcome' })).toBeNull();
    expect(sendingCalls(api)).toEqual([]);
  });

  it('uses the job id as the thread id', () => {
    const entry = stateWith(running, EVENTS).jobs.get(jobKey(KEY))!;
    expect(buildJobThread(entry).thread.id).toBe('job-1');
  });

  it('skips a malformed message, and shows an answer by option id with no notes when the decision lacks the option', () => {
    const events = [
      event(1, 'message', { message: { id: 'm1', from: 'robot', time: T, body: [] } }),
      event(2, 'decision', { decision: DECISION }),
    ];
    const state = answerAccepted(stateWith(running, events), KEY, 'gate', { choice: 'later', notes: '  ', time: T });
    const { thread } = buildJobThread(state.jobs.get(jobKey(KEY))!);
    expect(thread.messages.map((message) => [message.from, message.body])).toEqual([
      ['plugin', [DECISION]],
      ['user', [{ type: 'list', groups: [{ items: [{ title: 'later' }] }] }]],
    ]);
  });

  it('drops the progress block once the job is done and shows the done summary last', async () => {
    showThread({ state: withAnswer(stateWith({ ...running }, [...EVENTS, DONE], 'done')) });
    await settle();
    expect(screen.queryByLabelText('Log')).toBeNull();
    const outcome = screen.getByRole('region', { name: 'Outcome' });
    expect(within(outcome).getByText('Done')).toBeTruthy();
    expect(within(outcome).getByText('All built.')).toBeTruthy();
    const thread = screen.getByRole('region', { name: 'Thread' });
    expect(thread.compareDocumentPosition(outcome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const section = outcome.closest('section[aria-labelledby]')!;
    expect(section.lastElementChild).toBe(outcome);
  });

  it("shows the user's answer under the decision once main accepts it", async () => {
    const waiting = record('job-1', { state: 'waiting' });
    const api = jobsApi();
    showThread({ state: stateWith(waiting, [EVENTS[0]!, event(2, 'decision', { decision: DECISION })]), api });
    await settle();
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'looks good' } });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Merge' })));
    expect(api.answer.mock.calls).toEqual([[{ ...KEY, decisionId: 'gate', choice: 'merge', notes: 'looks good' }]]);
    const items = messageItems();
    expect(items.map((item) => item.dataset.from)).toEqual(['plugin', 'plugin', 'user']);
    expect(within(items[2]!).getByText('Merge')).toBeTruthy();
    expect(within(items[2]!).getByText('looks good')).toBeTruthy();
  });

  it("offers Cancel at a waiting cancellable job's decision and sends it through jobs.cancel", async () => {
    const waiting = record('job-1', { state: 'waiting' });
    const api = jobsApi();
    showThread({ state: stateWith(waiting, [event(1, 'decision', { decision: DECISION })]), api });
    await settle();
    const decision = screen.getByRole('region', { name: 'Merge the branch?' });
    fireEvent.click(within(decision).getByRole('button', { name: 'Cancel' }));
    await act(async () => void fireEvent.click(within(decision).getByRole('button', { name: 'Cancel job' })));
    expect(api.cancel.mock.calls).toEqual([[KEY]]);
    expect(within(decision).getByRole('status').textContent).toBe('Cancelling…');
    expect(within(decision).getByRole<HTMLButtonElement>('button', { name: 'Merge' }).disabled).toBe(true);
  });

  it("offers no Cancel at the decision of a waiting job whose action is not cancellable", async () => {
    const waiting = record('job-1', { state: 'waiting', actionId: 'sync' });
    showThread({ state: stateWith(waiting, [event(1, 'decision', { decision: DECISION })]) });
    await settle();
    const decision = screen.getByRole('region', { name: 'Merge the branch?' });
    expect(within(decision).getByRole<HTMLButtonElement>('button', { name: 'Merge' }).disabled).toBe(false);
    expect(within(decision).queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('shows no answer when main refuses it', async () => {
    const waiting = record('job-1', { state: 'waiting' });
    const api = jobsApi({ answer: vi.fn(async () => ({ ok: false as const, kind: 'REFUSED' as const, message: 'no' })) });
    showThread({ state: stateWith(waiting, [event(1, 'decision', { decision: DECISION })]), api });
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Merge' })));
    expect(messageItems().map((item) => item.dataset.from)).toEqual(['plugin']);
  });
});

describe('JobThreadPage with no events', () => {
  it("shows a finished job's record fields and its saved outcome and summary, and asks for no events", async () => {
    const finished = record('job-1', { state: 'failed', outcome: 'failed', summary: 'Tests failed.' });
    const api = jobsApi({ openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: true, job: finished, events: [] })) });
    showThread({ state: stateWith(finished), api });
    await settle();
    const dl = screen.getByLabelText('Job record');
    expect([...dl.querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual([
      'Build',
      '{"branch":"main"}',
      'Failed',
      shownStartTime(finished.startedAt),
    ]);
    const outcome = screen.getByRole('region', { name: 'Outcome' });
    expect(within(outcome).getByText('Failed')).toBeTruthy();
    expect(within(outcome).getByText('Tests failed.')).toBeTruthy();
    expect(messageItems()).toEqual([]);
    expect(api.openJob.mock.calls).toEqual([[KEY]]);
    expect(sendingCalls(api)).toEqual([]);
  });

  it('shows a waiting job its recovered open decision, with live buttons, and asks for no events', async () => {
    const waiting = record('job-1', { state: 'waiting' });
    const api = jobsApi({ openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: true, job: waiting, events: [] })) });
    const state = applyPush(stateWith(waiting), { type: 'decision', key: KEY, decision: DECISION });
    showThread({ state, api });
    await settle();
    expect(screen.getByLabelText('Job record').textContent).toContain('Waiting');
    const [item] = messageItems();
    expect(within(item!).getByRole('heading', { name: 'Merge the branch?' })).toBeTruthy();
    expect(within(item!).getByRole<HTMLButtonElement>('button', { name: 'Merge' }).disabled).toBe(false);
    expect(sendingCalls(api)).toEqual([]);
  });

  it('draws a job the store does not hold from the openJob reply', async () => {
    const finished = record('job-1', { state: 'done', outcome: 'done', summary: 'Shipped.' });
    const api = jobsApi({ openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: true, job: finished, events: [] })) });
    showThread({ state: initialJobsState, api });
    await settle();
    expect(within(screen.getByRole('region', { name: 'Outcome' })).getByText('Shipped.')).toBeTruthy();
  });
});

describe('JobThreadPage next steps', () => {
  const STEPS = [
    { label: 'See detail', target: { page: 'detail' } },
    { label: 'Build again', target: { run: 'build' } },
    { label: 'Build dev', target: { run: 'build', input: { branch: 'dev' } } },
  ];
  const DONE_WITH_STEPS = event(6, 'done', { outcome: 'done', summary: 'All built.', nextSteps: STEPS });
  const steps = () => screen.queryByRole('group', { name: 'Next steps' });

  it("draws a live done event's next steps in order under the outcome and summary", async () => {
    const running = record('job-1', { state: 'running' });
    const { api, openPage } = showThread({ state: stateWith(running, [EVENTS[0]!, DONE_WITH_STEPS], 'done') });
    await settle();
    const outcome = screen.getByRole('region', { name: 'Outcome' });
    expect(within(outcome).getByText('All built.')).toBeTruthy();
    expect(within(steps()!).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'See detail',
      'Build again',
      'Build dev',
    ]);
    expect(outcome.compareDocumentPosition(steps()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => void fireEvent.click(within(steps()!).getByRole('button', { name: 'See detail' })));
    expect(openPage.mock.calls).toEqual([['detail', REPO]]);
    await act(async () => void fireEvent.click(within(steps()!).getByRole('button', { name: 'Build dev' })));
    // Preset input opens the dialog, so nothing runs before Run.
    expect(api.runAction).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Run' })));
    expect(api.runAction.mock.calls).toEqual([
      [{ pluginPath: PLUGIN, actionId: 'build', repo: REPO, input: {}, presetInput: { branch: 'dev' } }],
    ]);
  });

  it("draws the next steps of a done event that main's openJob reply holds from this session", async () => {
    const done = record('job-1', { state: 'done' });
    const api = jobsApi({ openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: true, job: done, events: [DONE_WITH_STEPS] })) });
    showThread({ state: initialJobsState, api });
    await settle();
    expect(within(steps()!).getAllByRole('button')).toHaveLength(3);
  });

  it('opens a no-repo job page target with no repo', async () => {
    const free = record('job-1', { state: 'running', repo: null, actionId: 'sync' });
    const { openPage } = showThread({ state: stateWith(free, [DONE_WITH_STEPS], 'done') });
    await settle();
    await act(async () => void fireEvent.click(within(steps()!).getByRole('button', { name: 'See detail' })));
    expect(openPage.mock.calls).toEqual([['detail', null]]);
  });

  it('draws no next-step buttons for a job that finished in an earlier session', async () => {
    const finished = record('job-1', { state: 'done', outcome: 'done', summary: 'All built.' });
    const api = jobsApi({ openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: true, job: finished, events: [] })) });
    showThread({ state: stateWith(finished), api });
    await settle();
    expect(screen.getByRole('region', { name: 'Outcome' })).toBeTruthy();
    expect(steps()).toBeNull();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Back']);
  });

  it('draws no next-step buttons for a done event without next steps', async () => {
    showThread({ state: stateWith(record('job-1'), [DONE], 'done') });
    await settle();
    expect(steps()).toBeNull();
  });

  it.each([
    { target: 'page', label: 'See detail', shown: ['card', 'Build again', 'Build dev'] },
    { target: 'run', label: 'Build again', shown: ['See detail', 'card', 'Build dev'] },
  ])(
    'swaps only a next step with a $target target for the error card when its request returns STALE, and starts nothing',
    async ({ label, shown }) => {
      const stale = { ok: false as const, kind: 'STALE' as const, message: 'The <b>step</b> is gone.' };
      const api = jobsApi({ runAction: vi.fn(async () => stale) });
      const openPage = vi.fn(async (): Promise<PluginRunResult<PluginStatus>> => ({ ...stale, stderr: '' }));
      const running = record('job-1', { state: 'running' });
      const { store, onOpenJob } = showThread({ state: stateWith(running, [DONE_WITH_STEPS], 'done'), api, openPage });
      await settle();
      const jobsBefore = store.getState().jobs.size;
      await act(async () => void fireEvent.click(within(steps()!).getByRole('button', { name: label })));

      const children = [...steps()!.children].map((child) =>
        child.getAttribute('aria-label') === PLUGIN_ERROR_TITLES.STALE ? 'card' : child.textContent,
      );
      expect(children).toEqual(shown);
      expect(within(steps()!).getByText('The <b>step</b> is gone.')).toBeTruthy();
      expect(openPage.mock.calls.length + api.runAction.mock.calls.length).toBe(1);
      expect(onOpenJob).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(store.getState().jobs.size).toBe(jobsBefore);
    },
  );

  it("draws no next-step buttons for a disabled plugin's job", async () => {
    showThread({ state: stateWith(record('job-1'), [DONE_WITH_STEPS], 'done'), needsReview: true });
    await settle();
    expect(screen.getByRole('region', { name: 'Outcome' })).toBeTruthy();
    expect(steps()).toBeNull();
  });
});

describe('JobThreadPage failures', () => {
  it('shows a STALE openJob reply as an error card in place of the thread', async () => {
    const api = jobsApi({
      openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: false, kind: 'STALE', message: 'No job with that key.' })),
    });
    const waiting = record('job-1', { state: 'waiting' });
    showThread({ state: applyPush(stateWith(waiting), { type: 'decision', key: KEY, decision: DECISION }), api });
    await settle();
    const card = screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
    expect(within(card).getByText('No job with that key.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Thread' })).toBeNull();
    // Nothing but Back is left to press.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Back']);
  });

  it('shows a fixed error card when openJob rejects', async () => {
    const api = jobsApi({ openJob: vi.fn(async () => Promise.reject(new Error('<b>boom</b>'))) });
    showThread({ state: stateWith(record('job-1')), api });
    await settle();
    expect(screen.getByText(JOB_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText('<b>boom</b>')).toBeNull();
  });
});

describe("JobThreadPage for a disabled plugin's job", () => {
  const isDisabled = (element: Element) =>
    (element as HTMLButtonElement).disabled || element.closest('fieldset')?.disabled === true;

  it.each([
    ['waiting at a decision', record('job-1', { state: 'waiting' }), [event(1, 'decision', { decision: DECISION })]],
    ['running a cancellable action', record('job-1', { state: 'running' }), [EVENTS[1]!, EVENTS[2]!]],
  ])('shows Needs review, disables every control and sends nothing when %s', async (_name, job, events) => {
    const api = jobsApi();
    const { openLink } = showThread({ state: stateWith(job, events), api, needsReview: true });
    await settle();
    expect(screen.getByText(NEEDS_REVIEW_LABEL)).toBeTruthy();
    const controls = [...document.querySelectorAll('button, textarea, input')].filter((c) => c.textContent !== 'Back');
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.filter((control) => !isDisabled(control))).toEqual([]);

    // jsdom still fires click handlers inside a disabled fieldset; even so,
    // nothing reaches main.
    for (const control of controls) await act(async () => void fireEvent.click(control));
    const confirm = screen.queryByRole('button', { name: 'Cancel job' });
    if (confirm !== null) await act(async () => void fireEvent.click(confirm));
    await settle();
    expect(api.openJob).not.toHaveBeenCalled();
    expect(api.setVisibleJobs).not.toHaveBeenCalled();
    expect(sendingCalls(api)).toEqual([]);
    expect(openLink).not.toHaveBeenCalled();
  });
});

describe('JobThreadPage visible-job report', () => {
  it('reports its job while mounted and removes it on unmount', async () => {
    const { api, unmount } = showThread({ state: stateWith(record('job-1')) });
    await settle();
    expect(api.setVisibleJobs.mock.calls).toEqual([[{ keys: [KEY] }]]);
    unmount();
    await settle();
    expect(api.setVisibleJobs.mock.calls.at(-1)).toEqual([{ keys: [] }]);
  });
});

describe('App job entry points', () => {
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
    contributions: pending,
    onCardResult: () => () => {},
  };

  async function renderApp({
    enabled,
    records,
    jobsOver = {},
    pluginsOver = {},
  }: {
    enabled: EnabledPlugin[];
    records: PluginJobRecord[];
    jobsOver?: Partial<JobsMocks>;
    pluginsOver?: Partial<PluginsApi>;
  }) {
    let send: (event: ScanEvent) => void = () => {};
    const jobs = jobsApi({ listJobs: vi.fn(async () => records), ...jobsOver });
    const answers: Partial<RepoDashboardApi> = {
      onScanEvent: (listener) => {
        send = listener;
        return () => {};
      },
      onHostCounts: () => () => {},
      startScan: () => {},
      getShowHostCounts: async () => false,
      listGroups: async () => ({ groups: [], members: [] }),
      getListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
      updateListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
      plugins: { ...basePlugins, ...pluginsOver },
      jobs,
    };
    const api = new Proxy({} as RepoDashboardApi, { get: (_target, name) => Reflect.get(answers, name) ?? pending });
    const plugins = createPluginStore();
    plugins.setContributions(enabled);
    render(<App api={api} plugins={plugins} />);
    await act(async () => {
      send({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
      send({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: REPO, maybeWorktree: false });
      send({
        type: 'repoDetails',
        scanId: 1,
        id: REPO,
        details: {
          head: { kind: 'branch', name: 'main' },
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
    });
    await settle();
    return { jobs, plugins };
  }

  // While jobs wait, the entry's name also gives their count.
  const jobsNav = () =>
    within(screen.getByRole('navigation', { name: 'Views' })).queryByRole('button', { name: /^Jobs(, \d+ waiting for your answer)?$/ });
  const slot = () => screen.queryByTestId('plugin-card-slot');
  const slotJobs = () => (slot() === null ? null : within(slot()!).queryByRole('button', { name: 'Jobs' }));

  it('renders the Jobs entry and no slot when no plugin is enabled and no job record exists', async () => {
    await renderApp({ enabled: [], records: [] });
    expect(jobsNav()).not.toBeNull();
    expect(slot()).toBeNull();
  });

  it('renders the Jobs entry for an enabled plugin with a no-repo action, and no slot Jobs control without records', async () => {
    await renderApp({ enabled: [{ ...FLOW, contributions: [{ kind: 'repo.card', id: 'card', view: 'card' }] }], records: [] });
    expect(jobsNav()).not.toBeNull();
    expect(slot()).not.toBeNull();
    expect(slotJobs()).toBeNull();
  });

  it('renders the Jobs entry for an enabled plugin with only repo actions and no no-repo record', async () => {
    await renderApp({ enabled: [{ ...FLOW, actions: [ACTIONS[0]!] }], records: [record('job-1')] });
    expect(jobsNav()).not.toBeNull();
    expect(slotJobs()).not.toBeNull();
  });

  it("opens a repo's jobs from its slot, lists them with the repo actions, and opens a job's thread through openJob", async () => {
    const { jobs } = await renderApp({ enabled: [FLOW], records: [record('job-1')] });
    await act(async () => void fireEvent.click(slotJobs()!));
    const rows = screen.getAllByTestId('job-row');
    expect(rows).toHaveLength(1);
    expect(within(screen.getByRole('group', { name: 'Actions' })).getByTitle('Build')).toBeTruthy();
    await act(async () => void fireEvent.click(within(rows[0]!).getByRole('button')));
    expect(jobs.openJob.mock.calls).toEqual([[KEY]]);
    expect(screen.getByRole('region', { name: 'Thread' })).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Back' })));
    expect(screen.getAllByTestId('job-row')).toHaveLength(1);
  });

  it("keeps a disabled plugin's jobs reachable as needing review when no plugin is enabled", async () => {
    const { jobs } = await renderApp({
      enabled: [],
      records: [record('job-1'), record('job-free', { repo: null, actionId: 'sync' })],
    });
    expect(jobsNav()).not.toBeNull();
    expect(slotJobs()).not.toBeNull();

    await act(async () => void fireEvent.click(jobsNav()!));
    const listed = screen.getAllByTestId('job-row');
    expect(listed).toHaveLength(2);
    for (const listedRow of listed) expect(within(listedRow).getByText(NEEDS_REVIEW_LABEL)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Actions' })).toBeNull();

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Repos' })));
    await act(async () => void fireEvent.click(slotJobs()!));
    const [row] = screen.getAllByTestId('job-row');
    expect(within(row!).getByText(NEEDS_REVIEW_LABEL)).toBeTruthy();
    await act(async () => void fireEvent.click(within(row!).getAllByRole('button')[0]!));
    expect(screen.getByRole('region', { name: 'Thread' }).closest('fieldset')?.disabled).toBe(true);
    expect(screen.getByText(NEEDS_REVIEW_LABEL)).toBeTruthy();
    await settle();
    expect(jobs.openJob).not.toHaveBeenCalled();
    expect(jobs.setVisibleJobs).not.toHaveBeenCalled();
  });

  const listHidden = () => screen.getByLabelText('Search repos').closest('[hidden]') !== null;
  const back = () => act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Back' })));

  it('opens a no-repo job from the Jobs view, and Back returns to that view', async () => {
    const { jobs } = await renderApp({ enabled: [FLOW], records: [record('job-free', { repo: null, actionId: 'sync' })] });
    await act(async () => void fireEvent.click(jobsNav()!));
    await act(async () => void fireEvent.click(within(screen.getByTestId('job-row')).getByRole('button')));
    expect(jobs.openJob.mock.calls).toEqual([[{ pluginPath: PLUGIN, jobId: 'job-free' }]]);
    expect(screen.getByRole('region', { name: 'Thread' })).toBeTruthy();

    await back();
    expect(screen.queryByRole('region', { name: 'Thread' })).toBeNull();
    expect(jobsNav()!.getAttribute('aria-current')).toBe('page');
    expect(rowCells()).toEqual([['No repo', 'Sync all', '', shownStartTime('2026-12-01T10:00:00.000Z')]]);
    expect(within(screen.getByRole('group', { name: 'Actions' })).getByTitle('Sync all')).toBeTruthy();
    expect(listHidden()).toBe(true);
  });

  const showCardAction = (plugins: Awaited<ReturnType<typeof renderApp>>['plugins']) =>
    act(() =>
      plugins.applyResult({
        scanId: 1,
        pluginPath: PLUGIN,
        viewId: 'card',
        repoRealpath: REPO,
        result: { ok: true, value: { protocolVersion: 0, primitives: [], actions: [{ label: 'Build it', target: { run: 'build' } }] } },
      }),
    );
  const CARD_FLOW: EnabledPlugin = { ...FLOW, contributions: [{ kind: 'repo.card', id: 'card', view: 'card' }] };

  it('opens the job a card action started at once, and Back returns to the repo list', async () => {
    const started = record('job-1');
    const { jobs, plugins } = await renderApp({
      enabled: [CARD_FLOW],
      records: [],
      jobsOver: { runAction: vi.fn(async () => ({ ok: true as const, jobId: 'job-1', job: started })) },
    });
    showCardAction(plugins);
    await act(async () => void fireEvent.click(within(slot()!).getByRole('button', { name: 'Build it' })));
    expect(jobs.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'build', repo: REPO, input: {} }]]);
    expect(jobs.openJob.mock.calls).toEqual([[KEY]]);
    expect(screen.getByRole('region', { name: 'Thread' })).toBeTruthy();
    expect(listHidden()).toBe(true);

    await back();
    expect(screen.queryByRole('region', { name: 'Thread' })).toBeNull();
    expect(screen.queryAllByTestId('job-row')).toEqual([]);
    expect(listHidden()).toBe(false);
  });

  it('shows the STALE error card when the job a DUPLICATE reply names is no longer in jobs.json', async () => {
    const { jobs, plugins } = await renderApp({
      enabled: [CARD_FLOW],
      records: [],
      jobsOver: {
        runAction: vi.fn(async () => ({ ok: false as const, kind: 'DUPLICATE' as const, jobId: 'job-gone', message: 'Running.' })),
        // Main finds no record for the id, so it answers STALE (ADR-0058 clause 15).
        openJob: vi.fn(async (): Promise<OpenJobResult> => ({ ok: false, kind: 'STALE', message: 'No job with that key.' })),
      },
    });
    showCardAction(plugins);
    await act(async () => void fireEvent.click(within(slot()!).getByRole('button', { name: 'Build it' })));
    await settle();
    expect(jobs.runAction).toHaveBeenCalledTimes(1);
    expect(jobs.openJob.mock.calls).toEqual([[{ pluginPath: PLUGIN, jobId: 'job-gone' }]]);
    const card = screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
    expect(within(card).getByText('No job with that key.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Thread' })).toBeNull();
    expect(listHidden()).toBe(true);
  });

  it("opens a next step's page with the job's repo, and a next step's DUPLICATE reply opens the existing job", async () => {
    const finished = record('job-1', { state: 'done' });
    const nextSteps = [
      { label: 'See detail', target: { page: 'detail' } },
      { label: 'Build again', target: { run: 'build' } },
    ];
    const openPage = vi.fn<PluginsApi['openPage']>(async () => ({
      ok: true,
      value: { protocolVersion: 0, primitives: [badge('Detail body')] },
    }));
    const { jobs } = await renderApp({
      enabled: [{ ...FLOW, contributions: [{ kind: 'repo.page', id: 'detail', title: 'Detail', view: 'detail' }] }],
      records: [finished],
      jobsOver: {
        openJob: vi.fn(async (): Promise<OpenJobResult> => ({
          ok: true,
          job: finished,
          events: [event(1, 'done', { outcome: 'done', nextSteps })],
        })),
        runAction: vi.fn(async () => ({ ok: false as const, kind: 'DUPLICATE' as const, jobId: 'job-2', message: 'Running.' })),
      },
      pluginsOver: { openPage },
    });
    await act(async () => void fireEvent.click(slotJobs()!));
    await act(async () => void fireEvent.click(within(screen.getByTestId('job-row')).getByRole('button')));
    const steps = () => screen.getByRole('group', { name: 'Next steps' });

    await act(async () => void fireEvent.click(within(steps()).getByRole('button', { name: 'Build again' })));
    expect(jobs.runAction).toHaveBeenCalledTimes(1);
    expect(jobs.openJob.mock.calls).toEqual([[KEY], [{ pluginPath: PLUGIN, jobId: 'job-2' }]]);

    await back();
    await act(async () => void fireEvent.click(within(screen.getByTestId('job-row')).getByRole('button')));
    await act(async () => void fireEvent.click(within(steps()).getByRole('button', { name: 'See detail' })));
    expect(screen.getByRole('tab', { name: 'Detail' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { level: 3, name: 'Detail' })).toBeTruthy();
    expect(screen.getByText('Detail body')).toBeTruthy();
    // The page shows the reply its button asked for, without asking again.
    expect(openPage.mock.calls).toEqual([[PLUGIN, 'detail', REPO]]);
  });

  it("keeps the Jobs view open once its plugin is disabled, and drops that plugin's no-repo actions", async () => {
    const { plugins } = await renderApp({ enabled: [FLOW], records: [] });
    await act(async () => void fireEvent.click(jobsNav()!));
    expect(screen.getByRole('group', { name: 'Actions' })).toBeTruthy();
    expect(listHidden()).toBe(true);

    act(() => plugins.setContributions([]));
    await settle();
    expect(jobsNav()!.getAttribute('aria-current')).toBe('page');
    expect(groupHeadings()).toEqual(['Waiting for you', 'Running', 'Finished']);
    expect(screen.queryByRole('group', { name: 'Actions' })).toBeNull();
    expect(listHidden()).toBe(true);
  });

  it('shows the Jobs view with the headings Waiting for you, Running and Finished, in that order, when Jobs is pressed', async () => {
    await renderApp({ enabled: [], records: [] });
    expect(screen.queryByRole('heading', { name: 'Waiting for you' })).toBeNull();
    await act(async () => void fireEvent.click(jobsNav()!));
    expect(screen.getByRole('heading', { level: 2, name: 'Jobs' })).toBeTruthy();
    expect(groupHeadings()).toEqual(['Waiting for you', 'Running', 'Finished']);
    expect(listHidden()).toBe(true);
  });

  it("names each row's repo from the scan, and opens a waiting job's page from Answer", async () => {
    const { jobs } = await renderApp({
      enabled: [FLOW],
      records: [record('job-1', { state: 'waiting' }), record('job-gone', { repo: '/code/gone', state: 'done' })],
    });
    await act(async () => void fireEvent.click(jobsNav()!));
    expect(rowCells().map(([repo]) => repo)).toEqual(['app', 'gone']);
    const [waitingRow] = screen.getAllByTestId('job-row');
    await act(async () => void fireEvent.click(within(waitingRow!).getByRole('button', { name: 'Answer' })));
    expect(jobs.openJob.mock.calls).toEqual([[KEY]]);
    expect(screen.getByRole('region', { name: 'Thread' })).toBeTruthy();
  });

  it.each(['Answer', 'Open'])(
    'shows the STALE error card and sends no answer when the job of a pressed %s button was pruned',
    async (button) => {
      const stale = vi.fn(async (): Promise<OpenJobResult> => ({ ok: false, kind: 'STALE', message: 'No job with that key.' }));
      const { jobs } = await renderApp({
        enabled: [FLOW],
        records: [record('job-1', { state: button === 'Answer' ? 'waiting' : 'running' })],
        jobsOver: { openJob: stale },
      });
      await act(async () => void fireEvent.click(jobsNav()!));
      await act(async () => void fireEvent.click(within(screen.getByTestId('job-row')).getByRole('button', { name: button })));
      await settle();
      const card = screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
      expect(within(card).getByText('No job with that key.')).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Thread' })).toBeNull();
      expect(jobs.openJob.mock.calls).toEqual([[KEY]]);
      expect(jobs.answer).not.toHaveBeenCalled();
    },
  );
});

const groupHeadings = () => screen.queryAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);

/** Each row's repo, action, detail and start time text. */
const rowCells = () =>
  screen
    .queryAllByTestId('job-row')
    .map((row) =>
      ['repo', 'action', 'detail', 'started'].map((cell) => row.querySelector(`[data-cell="${cell}"]`)?.textContent ?? null),
    );

describe('JobsView', () => {
  const GONE = '/code/gone';
  const WAITING_DECISION = record('job-ask', { state: 'waiting', startedAt: '2026-12-01T13:00:00.000Z' });
  const VIEW_RECORDS: PluginJobRecord[] = [
    ...RECORDS,
    WAITING_DECISION,
    record('job-moved', { repo: GONE, state: 'done', outcome: 'done', summary: 'Shipped.', startedAt: '2026-12-01T06:00:00.000Z' }),
    record('job-dropped', { actionId: 'retired', state: 'cancelled', startedAt: '2026-12-01T05:00:00.000Z' }),
    record('job-odd', { state: 'failed', outcome: 'flaky', startedAt: '2026-12-01T04:00:00.000Z' }),
  ];
  const withDecision = (state: JobsState) =>
    applyPush(state, { type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-ask' }, decision: DECISION });
  const NAMES = new Map([
    [REPO, 'app'],
    [OTHER_REPO, 'other'],
  ]);

  function showView({
    state = withDecision(jobsLoaded(initialJobsState, VIEW_RECORDS)),
    enabled = [FLOW],
    api = jobsApi(),
  }: { state?: JobsState; enabled?: EnabledPlugin[]; api?: JobsMock } = {}) {
    const onOpenJob = vi.fn();
    const plugins = pluginState(enabled);
    const result = render(
      provide(
        storeWith(api, state),
        <JobsView plugins={plugins} repoName={(realpath) => NAMES.get(realpath)} runAction={api.runAction} onOpenJob={onOpenJob} />,
      ),
    );
    return { ...result, api, onOpenJob, state, plugins };
  }

  const groupRows = (label: string) => {
    const group = screen.getByRole('region', { name: label });
    return within(group).queryAllByTestId('job-row');
  };

  it('shows the three group headings with no rows when the store holds no jobs', () => {
    showView({ state: initialJobsState });
    expect(groupHeadings()).toEqual(['Waiting for you', 'Running', 'Finished']);
    expect(screen.queryAllByTestId('job-row')).toEqual([]);
    expect(screen.queryAllByRole('list')).toEqual([]);
  });

  it('lists one row per job in each selectJobGroups group, in its order, for every repo and no repo', () => {
    const { state, plugins } = showView();
    const groups = selectJobGroups(state, plugins);
    expect(groups.every((group) => group.jobs.length > 0)).toBe(true);
    const jobIdOf = (row: HTMLElement) => {
      const index = screen.getAllByTestId('job-row').indexOf(row);
      return groups.flatMap((group) => group.jobs)[index]!.entry.job.jobId;
    };
    for (const group of groups) {
      expect(groupRows(group.label).map(jobIdOf)).toEqual(group.jobs.map((item) => item.entry.job.jobId));
    }
    expect(screen.getAllByTestId('job-row')).toHaveLength(VIEW_RECORDS.length);
    // The fixture holds jobs on two repos, a missing repo and no repo.
    expect(new Set(VIEW_RECORDS.map((job) => job.repo))).toEqual(new Set([REPO, OTHER_REPO, GONE, null]));
  });

  it("shows each row's repo, action, open question or result, and start time", () => {
    showView();
    const at = shownStartTime;
    expect(rowCells()).toEqual([
      ['app', 'Build', 'Merge the branch?', at('2026-12-01T13:00:00.000Z')],
      // The store holds no decision for this waiting job yet.
      ['app', 'Build', '', at('2026-12-01T11:00:00.000Z')],
      ['other', 'Build', '', at('2026-12-01T10:00:00.000Z')],
      ['app', 'Build', '', at('2026-12-01T09:00:00.000Z')],
      ['No repo', 'Sync all', '', at('2026-12-01T07:00:00.000Z')],
      ['No repo', 'Sync all', 'Done', at('2026-12-01T12:00:00.000Z')],
      ['app', 'Build', 'Failed', at('2026-12-01T10:00:00.000Z')],
      ['app', 'Build', 'Done', at('2026-12-01T08:00:00.000Z')],
      ['gone', 'Build', 'Done: Shipped.', at('2026-12-01T06:00:00.000Z')],
      ['app', 'retired', 'Cancelled', at('2026-12-01T05:00:00.000Z')],
      ['app', 'Build', 'flaky', at('2026-12-01T04:00:00.000Z')],
    ]);
    const started = screen.getAllByTestId('job-row')[0]!.querySelector('time')!;
    expect(started.getAttribute('dateTime')).toBe('2026-12-01T13:00:00.000Z');
  });

  it('shows a finished job its saved outcome and summary, and a plugin outcome as given', () => {
    showView({
      state: jobsLoaded(initialJobsState, [
        record('job-a', { state: 'failed', outcome: 'failed', summary: 'Tests failed.' }),
        record('job-b', { state: 'done', outcome: 'partial <b>run</b>', startedAt: '2026-12-01T09:00:00.000Z' }),
      ]),
    });
    expect(rowCells().map(([, , detail]) => detail)).toEqual(['Failed: Tests failed.', 'partial <b>run</b>']);
    expect(document.querySelector('b')).toBeNull();
  });

  it('shows the last path segment of a realpath missing from the scan, and "No repo" for a job with no repo', () => {
    showView({
      state: jobsLoaded(initialJobsState, [
        record('job-a', { repo: '/code/moved/away' }),
        record('job-b', { repo: null, startedAt: '2026-12-01T09:00:00.000Z' }),
      ]),
    });
    expect(rowCells().map(([repo]) => repo)).toEqual(['away', 'No repo']);
    expect(screen.getAllByTestId('job-row')[0]!.querySelector('[data-cell="repo"]')!.getAttribute('title')).toBe(
      '/code/moved/away',
    );
  });

  it("shows the action id when the plugin no longer declares the job's action, or holds no actions", () => {
    showView({ state: jobsLoaded(initialJobsState, [record('job-a', { actionId: 'retired' })]) });
    expect(rowCells()[0]![1]).toBe('retired');
    cleanup();
    showView({ state: jobsLoaded(initialJobsState, [record('job-a')]), enabled: [] });
    expect(rowCells()[0]![1]).toBe('build');
    expect(within(screen.getByTestId('job-row')).getByText(NEEDS_REVIEW_LABEL)).toBeTruthy();
  });

  it('gives each row exactly one button, Answer for a waiting job and Open for any other, which opens that job', () => {
    const { onOpenJob, state, plugins } = showView();
    const rows = screen.getAllByTestId('job-row');
    const items = selectJobGroups(state, plugins).flatMap((group) => group.jobs);
    rows.forEach((row, index) => {
      const buttons = within(row).getAllByRole('button');
      expect(buttons).toHaveLength(1);
      const { jobId, state: jobState } = items[index]!.entry.job;
      expect(buttons[0]!.textContent).toBe(jobState === 'waiting' ? 'Answer' : 'Open');
      fireEvent.click(buttons[0]!);
      expect(onOpenJob).toHaveBeenLastCalledWith(PLUGIN, jobId);
    });
    expect(onOpenJob).toHaveBeenCalledTimes(rows.length);
  });

  it("names each row's button by its action label too", () => {
    showView({ state: jobsLoaded(initialJobsState, [record('job-a')]) });
    expect(screen.getByRole('button', { name: 'Open', description: 'Build' })).toBeTruthy();
  });

  it('shows the no-repo action buttons below the Finished group, and none without an enabled plugin', () => {
    showView();
    const actions = screen.getByRole('group', { name: 'Actions' });
    expect(within(actions).getAllByRole('button').map((button) => button.title)).toEqual(['Sync all']);
    const finished = screen.getByRole('region', { name: 'Finished' });
    expect(finished.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(finished.contains(actions)).toBe(false);
    cleanup();
    showView({ enabled: [] });
    expect(screen.queryByRole('group', { name: 'Actions' })).toBeNull();
  });

  it('makes no job call and reports no job as on screen, even with running jobs listed', async () => {
    const { api } = showView();
    await settle();
    expect(sendingCalls(api)).toEqual([]);
    expect(api.openJob).not.toHaveBeenCalled();
    expect(api.setVisibleJobs).not.toHaveBeenCalled();
  });
});

describe('jobRepoText and jobDetailText', () => {
  it.each<[string | null, string | undefined, string]>([
    [REPO, 'app', 'app'],
    ['/code/gone', undefined, 'gone'],
    ['/code/gone/', undefined, 'gone'],
    ['/', undefined, '/'],
    [null, undefined, NO_REPO_LABEL],
  ])('reads %s with scan name %s as %s', (repo, name, expected) => {
    expect(jobRepoText(repo, name)).toBe(expected);
  });

  it.each<[Partial<PluginJobRecord>, string]>([
    [{ state: 'running' }, ''],
    [{ state: 'cancelling' }, ''],
    [{ state: 'waiting' }, ''],
    [{ state: 'cancelled' }, 'Cancelled'],
    [{ state: 'done', summary: 'Only a summary.' }, 'Done: Only a summary.'],
    [{ state: 'failed', outcome: 'done', summary: 'Mixed.' }, 'Done: Mixed.'],
  ])('describes a job %o as %s', (over, expected) => {
    const entry = jobsLoaded(initialJobsState, [record('job-a', over)]).jobs.get(jobKey({ pluginPath: PLUGIN, jobId: 'job-a' }))!;
    expect(jobDetailText(entry)).toBe(expected);
  });
});

describe('answers in the job thread', () => {
  const waiting = () => stateWith(record('job-1', { state: 'waiting' }));
  const ask = (seq: number) => (state: JobsState) =>
    applyPush(state, { type: 'events', key: KEY, events: [event(seq, 'decision', { decision: DECISION })], state: 'waiting' });
  const recover = (state: JobsState) => applyPush(state, { type: 'decision', key: KEY, decision: DECISION });
  const answer = (notes: string) => (state: JobsState) =>
    answerAccepted(state, KEY, 'gate', { choice: 'merge', notes, time: T });
  const say = (seq: number) => (state: JobsState) =>
    applyPush(state, {
      type: 'events',
      key: KEY,
      events: [event(seq, 'message', { message: { id: `m${seq}`, from: 'plugin', time: T, body: [badge('Hi')] } })],
      state: 'waiting',
    });
  const resume = (state: JobsState) => applyPush(state, { type: 'state', key: KEY, state: 'running' });

  // Each user message shows as its id, its label and its notes.
  const shown = (state: JobsState) =>
    buildJobThread(state.jobs.get(jobKey(KEY))!).thread.messages.map((message) => {
      if (message.from !== 'user') return message.id;
      const [item] = (message.body as ListPrimitive[])[0]!.groups[0]!.items;
      return `${message.id}=${item!.title}/${item!.detail}`;
    });

  it.each<[string, ((state: JobsState) => JobsState)[], string[]]>([
    ['asked once and answered', [ask(2), answer('first')], ['decision:2', 'answer:2=Merge/first']],
    ['answered twice at the same occurrence', [ask(2), answer('first'), answer('second')], ['decision:2', 'answer:2=Merge/second']],
    ['asked again after the answer', [ask(2), answer('first'), ask(5)], ['decision:2', 'answer:2=Merge/first', 'decision:5']],
    [
      'asked again and answered each time',
      [ask(2), answer('first'), ask(5), answer('second')],
      ['decision:2', 'answer:2=Merge/first', 'decision:5', 'answer:5=Merge/second'],
    ],
    ['recovered and answered', [recover, answer('first')], ['decision:open', 'answer:open:gate=Merge/first']],
    [
      'recovered and answered twice',
      [recover, answer('first'), answer('second')],
      ['decision:open', 'answer:open:gate=Merge/second'],
    ],
    [
      'recovered, answered, then asked by an event',
      [recover, answer('first'), ask(7)],
      ['answer:open:gate=Merge/first', 'decision:7'],
    ],
    [
      'recovered, answered, asked by an event and answered again',
      [recover, answer('first'), ask(7), answer('second')],
      ['answer:open:gate=Merge/first', 'decision:7', 'answer:7=Merge/second'],
    ],
    ['recovered, answered, then no longer waiting', [recover, answer('first'), resume], ['answer:open:gate=Merge/first']],
    [
      'recovered after a held event, answered, then later events replay the decision',
      [say(1), recover, answer('first'), ask(4), say(5)],
      ['m1', 'answer:open:gate=Merge/first', 'decision:4', 'm5'],
    ],
  ])('shows each answer only under the decision it answered when %s', (_name, steps, expected) => {
    expect(shown(steps.reduce((state, step) => step(state), waiting()))).toEqual(expected);
  });
});

describe('jobOpened', () => {
  const opened = (held: PluginJobRecord['state'] | null, replied: PluginJobRecord['state']) => {
    const start = held === null ? initialJobsState : stateWith(record('job-1', { state: held }));
    const reply: OpenJobResult = { ok: true, job: record('job-1', { state: replied }), events: [EVENTS[0]!] };
    return jobOpened(start, reply).jobs.get(jobKey(KEY))!;
  };

  it.each<[PluginJobRecord['state'] | null, PluginJobRecord['state'], PluginJobRecord['state']]>([
    ['done', 'running', 'done'],
    ['failed', 'waiting', 'failed'],
    ['cancelled', 'cancelling', 'cancelled'],
    ['done', 'failed', 'failed'],
    ['running', 'done', 'done'],
    ['running', 'waiting', 'waiting'],
    ['waiting', 'running', 'running'],
    [null, 'running', 'running'],
  ])('holding %s, a reply of %s leaves the job %s and still adds its events', (held, replied, expected) => {
    const entry = opened(held, replied);
    expect(entry.job.state).toBe(expected);
    expect(entry.events).toEqual([EVENTS[0]]);
  });
});
