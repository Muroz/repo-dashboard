// @vitest-environment jsdom
// A waiting job's open decision offers the same Cancel as the progress block:
// one confirmation, one `jobs.cancel` call by plugin path and job id, the job
// shown as cancelling until a `done` event or a finished state, and a failure
// in place that re-enables nothing (ADR-0058 clauses 8 and 15). Cancel shows
// only for a cancellable action at the job's latest open decision, and its row
// keeps the block's layout the same from Cancel to Cancelling… (ADR-0019
// clause 5).

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  JobCallReply,
  PluginDecision,
  PluginJobRecord,
  PluginJobUpdate,
  PluginJobsApi,
  PluginsApi,
} from '../../src/shared/types';
import { DecisionBlock } from '../../src/renderer/plugins/DecisionBlock';
import { createJobsStore, jobKey, JobsStoreProvider, type JobPush, type JobsStore } from '../../src/renderer/store/jobsStore';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const PLUGIN = '/plugins/alpha';
const JOB = 'job-1';
const KEY = { pluginPath: PLUGIN, jobId: JOB };
const T = '2026-12-01T10:00:00.000Z';

const DECISION: PluginDecision = {
  type: 'decision',
  id: 'gate',
  title: 'Merge the branch?',
  summary: 'All checks passed.',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'drop', label: 'Drop the branch' },
  ],
  discards: ['drop'],
};

const record = (): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId: JOB,
  actionId: 'build',
  input: {},
  repo: '/code/app',
  startedAt: T,
  state: 'waiting',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
});

/** A store holding the waiting job, with `open` as its open decision. */
function waitingStore(open: PluginDecision | null = DECISION): { store: JobsStore; push: (update: JobPush) => void } {
  let listener: ((update: PluginJobUpdate) => void) | undefined;
  const store = createJobsStore({
    listJobs: async () => [],
    setVisibleJobs: async () => undefined,
    onJobUpdate: (next) => {
      listener = next;
      return () => {};
    },
  });
  store.start();
  store.runReplied({ ok: true, jobId: JOB, job: record() });
  if (open !== null) listener?.({ type: 'decision', key: KEY, decision: open });
  return { store, push: (update) => act(() => listener?.(update)) };
}

const cancelling = (reply: JobCallReply = { ok: true }) => vi.fn<PluginJobsApi['cancel']>().mockResolvedValue(reply);
const openLink = vi.fn<PluginsApi['openLink']>().mockResolvedValue({ ok: true });

/** Draws the block with the job's state and `done` read from the store, as the job thread page does. */
function Block({ store, cancel, cancellable }: { store: JobsStore; cancel: PluginJobsApi['cancel']; cancellable: boolean }) {
  const entry = useSyncExternalStore(store.subscribe, () => store.getState().jobs.get(jobKey(KEY)));
  return (
    <DecisionBlock
      pluginPath={PLUGIN}
      jobId={JOB}
      decision={DECISION}
      answer={vi.fn<PluginJobsApi['answer']>().mockResolvedValue({ ok: true })}
      cancellable={cancellable}
      jobState={entry?.job.state ?? 'waiting'}
      done={entry?.events.some((event) => event.kind === 'done') ?? false}
      cancel={cancel}
      openLink={openLink}
    />
  );
}

function show(store: JobsStore, cancel: PluginJobsApi['cancel'] = cancelling(), cancellable = true) {
  return render(
    <JobsStoreProvider value={store}>
      <Block store={store} cancel={cancel} cancellable={cancellable} />
    </JobsStoreProvider>,
  );
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const optionButtons = () => [...screen.getByRole('group', { name: 'Options' }).querySelectorAll('button')];
const notes = () => screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement;
const enabledButtons = () => screen.queryAllByRole('button').filter((node) => !(node as HTMLButtonElement).disabled);
const section = () => screen.getByRole('region', { name: 'Merge the branch?' });

const confirmCancel = async () => {
  fireEvent.click(button('Cancel'));
  await act(async () => {
    fireEvent.click(button('Cancel job'));
  });
};

const expectLocked = () => {
  expect(optionButtons().every((node) => node.disabled)).toBe(true);
  expect(notes().disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(enabledButtons()).toEqual([]);
};

describe('Cancel at a waiting decision', () => {
  it('shows Cancel next to the options of a cancellable job’s open decision', () => {
    show(waitingStore().store);
    const cancel = button('Cancel');
    expect(cancel.disabled).toBe(false);
    // The row comes straight after the options group.
    expect(screen.getByRole('group', { name: 'Options' }).nextElementSibling).toBe(cancel.parentElement);
  });

  it('asks the same confirmation, and Keep running sends nothing and leaves the options enabled', () => {
    const cancel = cancelling();
    show(waitingStore().store, cancel);
    fireEvent.click(button('Cancel'));
    expect(screen.getByText('Cancel this job?')).toBeTruthy();
    // The options wait while the confirmation is open.
    expect(optionButtons().every((node) => node.disabled)).toBe(true);

    fireEvent.click(button('Keep running'));
    expect(cancel).not.toHaveBeenCalled();
    expect(button('Merge').disabled).toBe(false);
    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('calls cancel once by plugin path and job id, then disables everything and shows Cancelling…', async () => {
    const { store } = waitingStore();
    const cancel = cancelling();
    show(store, cancel);
    await confirmCancel();

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith(KEY);
    expect(screen.getByRole('status').textContent).toBe('Cancelling…');
    expectLocked();
    expect(store.getState().jobs.get(jobKey(KEY))).toMatchObject({ cancelling: true, cancelDecisionId: 'gate' });
  });

  it('keeps showing Cancelling… once main reports the cancelling state and after a remount', async () => {
    const { store, push } = waitingStore();
    const first = show(store);
    await confirmCancel();
    // Main clears the open decision once the job leaves waiting.
    push({ type: 'state', key: KEY, state: 'cancelling' });
    expect(screen.getByRole('status').textContent).toBe('Cancelling…');
    expectLocked();
    first.unmount();

    show(store);
    expect(screen.getByRole('status').textContent).toBe('Cancelling…');
    expectLocked();
  });

  it('drops Cancelling… when the done event arrives', async () => {
    const { store, push } = waitingStore();
    show(store);
    await confirmCancel();
    push({
      type: 'events',
      key: KEY,
      events: [{ seq: 1, time: T, jobId: JOB, kind: 'done', outcome: 'cancelled', summary: 'Stopped.' }],
      state: 'cancelled',
    });
    expect(screen.queryByText('Cancelling…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(optionButtons().every((node) => node.disabled)).toBe(true);
  });

  it('drops Cancelling… when the done event arrives before a finished state', async () => {
    const { store, push } = waitingStore();
    show(store);
    await confirmCancel();
    push({
      type: 'events',
      key: KEY,
      events: [{ seq: 1, time: T, jobId: JOB, kind: 'done', outcome: 'cancelled', summary: 'Stopped.' }],
      state: 'cancelling',
    });
    expect(screen.queryByText('Cancelling…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('drops Cancelling… when a finished state arrives without a done event', async () => {
    const { store, push } = waitingStore();
    show(store);
    await confirmCancel();
    push({ type: 'state', key: KEY, state: 'cancelled' });
    expect(screen.queryByText('Cancelling…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it.each<[string, JobCallReply, string, string]>([
    ['STALE', { ok: false, kind: 'STALE', message: '<i>gone</i>' }, 'Plugin view is out of date', '<i>gone</i>'],
    [
      'REFUSED',
      { ok: false, kind: 'REFUSED', message: '<i>not cancellable</i>' },
      'Plugin could not be reviewed',
      '<i>not cancellable</i>',
    ],
    [
      'FAILED',
      { ok: false, kind: 'FAILED', error: { ok: false, kind: 'EXIT', message: 'exited 1', stderr: 'trace' } },
      'Plugin exited with an error',
      'exited 1',
    ],
  ])('shows a %s reply as an error card in the Cancel row and re-enables nothing', async (_kind, reply, title, message) => {
    const { store } = waitingStore();
    const { container } = show(store, cancelling(reply));
    const cancelRow = button('Cancel').parentElement;
    await confirmCancel();
    const alert = screen.getByRole('alert');
    expect(alert.parentElement).toBe(cancelRow);
    const card = within(alert).getByRole('group', { name: title });
    // The one-line card: title and message only, no stderr disclosure.
    expect(card.textContent).toBe(`${title}${message}`);
    expect(container.querySelector('i')).toBeNull();
    // The Cancel row still sits straight after the options, inside the decision.
    expect(cancelRow?.previousElementSibling).toBe(screen.getByRole('group', { name: 'Options' }));
    expectLocked();
    expect(store.getState().jobs.get(jobKey(KEY))?.error).toEqual(reply);
  });

  it('shows a fixed failure when the call itself rejects', async () => {
    show(waitingStore().store, vi.fn<PluginJobsApi['cancel']>().mockRejectedValue(new Error('<b>ipc</b>')));
    await confirmCancel();
    expect(screen.getByRole('alert').textContent).toBe('Cancel failed: The app could not reach the job.');
    expectLocked();
  });

  it('keeps the same rows from the first render through the confirmation, Cancelling… and a failure', async () => {
    const { store } = waitingStore();
    show(store, cancelling({ ok: false, kind: 'STALE', message: 'gone' }));
    const rows = [...section().children];
    const cancelRow = button('Cancel').parentElement;

    fireEvent.click(button('Cancel'));
    expect([...section().children]).toEqual(rows);
    expect(screen.getByText('Cancel this job?').parentElement).toBe(cancelRow);

    fireEvent.click(button('Cancel job'));
    expect([...section().children]).toEqual(rows);
    expect(screen.getByRole('status').parentElement).toBe(cancelRow);

    await act(async () => {});
    expect([...section().children]).toEqual(rows);
    expect(screen.getByRole('alert').parentElement).toBe(cancelRow);
  });
});

describe('no Cancel at a decision', () => {
  it('for an action not declared cancellable', () => {
    show(waitingStore().store, cancelling(), false);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(button('Merge').disabled).toBe(false);
  });

  it.each<[string, () => { store: JobsStore; push: (update: JobPush) => void }]>([
    ['another decision is the open one', () => waitingStore({ ...DECISION, id: 'later' })],
    ['no decision is open', () => waitingStore(null)],
  ])('when %s', (_name, makeStore) => {
    show(makeStore().store);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('once the job no longer waits', () => {
    const { store, push } = waitingStore();
    show(store);
    expect(button('Cancel')).toBeTruthy();
    push({ type: 'state', key: KEY, state: 'running' });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('when the cancel came from elsewhere, and then the options stay disabled too', () => {
    const { store } = waitingStore();
    act(() => store.markCancelling(PLUGIN, JOB));
    show(store);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByText('Cancelling…')).toBeNull();
    expect(optionButtons().every((node) => node.disabled)).toBe(true);
  });

  it('is disabled while a discarding option waits for its confirmation', () => {
    show(waitingStore().store);
    const cancelRow = button('Cancel').parentElement!;
    fireEvent.click(button('Drop the branch'));
    // The discard confirmation has a Cancel of its own, so find the job's by its row.
    const jobCancel = cancelRow.querySelector('button')!;
    expect(jobCancel.textContent).toBe('Cancel');
    expect(jobCancel.disabled).toBe(true);
  });
});
