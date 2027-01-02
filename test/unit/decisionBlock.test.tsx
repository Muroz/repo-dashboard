// @vitest-environment jsdom
// DecisionBlock draws a job's decision with the first option as the main
// button and one notes field, and confirms options that discard work
// (ADR-0058 clause 6). A click disables its buttons, also across a remount.
// They stay disabled until the job's next event if main accepts the answer or
// replies `STALE` (ADR-0058 clause 15). Any other failure, a rejected call
// included, enables them again (ADR-0064 clause 5, which amends ADR-0058
// clause 7). The job page
// holds it in its question panel and drops the panel once an answer succeeds.
// Plugin strings render only as text, and the summary and detail go through
// documentBlocks.ts (clause 2).

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  JobCallReply,
  PluginDecision,
  PluginJobRecord,
  PluginJobUpdate,
  PluginJobsApi,
  PluginsApi,
} from '../../src/shared/types';
import { Button, type ButtonProps } from '../../src/renderer/components/patterns/Button';
import { ANSWER_UNSENT_MESSAGE, DecisionBlock, answerFailureCard } from '../../src/renderer/plugins/DecisionBlock';
import { JobThreadPage, QUESTION_HEADING } from '../../src/renderer/plugins/JobThreadPage';
import { parseDocumentBlocks } from '../../src/renderer/plugins/documentBlocks';
import { createJobsStore, JobsStoreProvider, type JobPush, type JobsStore } from '../../src/renderer/store/jobsStore';

vi.mock('../../src/renderer/plugins/documentBlocks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/plugins/documentBlocks')>();
  return { ...actual, parseDocumentBlocks: vi.fn(actual.parseDocumentBlocks) };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const PLUGIN = '/plugins/alpha';
const KEY = { pluginPath: PLUGIN, jobId: 'job-1' };

const DECISION: PluginDecision = {
  type: 'decision',
  id: 'gate',
  title: 'Merge the branch?',
  summary: 'All **checks** passed.',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'drop', label: 'Drop the branch' },
    { id: 'retry', label: 'Retry with notes' },
  ],
  discards: ['drop'],
  requiresNotes: ['retry'],
};

const record = (): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId: 'job-1',
  actionId: 'build',
  input: {},
  repo: '/code/app',
  startedAt: '2026-12-01T10:00:00.000Z',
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
  store.runReplied({ ok: true, jobId: 'job-1', job: record() });
  if (open !== null) listener?.({ type: 'decision', key: KEY, decision: open });
  return { store, push: (update) => act(() => listener?.(update)) };
}

const openLink = vi.fn<PluginsApi['openLink']>().mockResolvedValue({ ok: true });

function show(store: JobsStore | null, answer: PluginJobsApi['answer'], decision: PluginDecision = DECISION) {
  const block = (
    <DecisionBlock
      pluginPath={PLUGIN}
      jobId="job-1"
      decision={decision}
      answer={answer}
      cancellable={false}
      jobState="waiting"
      done={false}
      cancel={vi.fn<PluginJobsApi['cancel']>()}
      openLink={openLink}
    />
  );
  return render(store === null ? block : <JobsStoreProvider value={store}>{block}</JobsStoreProvider>);
}

const answering = (reply: JobCallReply = { ok: true }) => vi.fn<PluginJobsApi['answer']>().mockResolvedValue(reply);
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const optionButtons = () => [...screen.getByRole('group', { name: 'Options' }).querySelectorAll('button')];
const notes = () => screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement;
const typeNotes = (value: string) => fireEvent.change(notes(), { target: { value } });
const settle = () => act(async () => {});

/** The classes a `Button` in `variant` renders with, from a container outside the document. */
function buttonClasses(variant: ButtonProps['variant']): string[] {
  const { container, unmount } = render(<Button variant={variant}>x</Button>, { container: document.createElement('div') });
  const classes = container.querySelector('button')!.className.split(' ');
  unmount();
  return classes;
}

/** The `Button` variant whose every class `element` carries. */
function variantOf(element: Element): ButtonProps['variant'] | 'other' {
  const variants = ['primary', 'secondary', 'quiet'] as const;
  return variants.find((variant) => buttonClasses(variant).every((name) => element.classList.contains(name))) ?? 'other';
}

describe('DecisionBlock layout', () => {
  it('draws the first option as the main button, the rest as secondary buttons, and one notes field', () => {
    const { container } = show(waitingStore().store, answering());
    const main = container.querySelectorAll('[data-variant="primary"]');
    expect([...main].map((node) => node.textContent)).toEqual(['Merge']);
    const secondary = container.querySelectorAll('[data-variant="secondary"]');
    expect([...secondary].map((node) => node.textContent)).toEqual(['Drop the branch', 'Retry with notes']);
    expect(optionButtons().map(variantOf)).toEqual(['primary', 'secondary', 'secondary']);
    expect(container.querySelectorAll('textarea')).toHaveLength(1);
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });

  it('keeps the main option the only primary while the discard confirmation shows', () => {
    const { container } = show(waitingStore().store, answering());
    fireEvent.click(button('Drop the branch'));
    const confirm = screen.getByRole('group', { name: 'Confirm discarding work' });
    expect(within(confirm).getAllByRole('button').map(variantOf)).toEqual(['secondary', 'secondary']);
    const primaries = [...container.querySelectorAll('button')].filter((node) => variantOf(node) === 'primary');
    expect(primaries.map((node) => node.textContent)).toEqual(['Merge']);
  });
});

describe('an option that discards work', () => {
  it('asks first, sends nothing on cancel, and sends once on confirm', async () => {
    const answer = answering();
    show(waitingStore().store, answer);

    fireEvent.click(button('Drop the branch'));
    expect(screen.getByRole('group', { name: 'Confirm discarding work' }).textContent).toContain('Drop the branch');
    expect(answer).not.toHaveBeenCalled();
    expect(optionButtons().every((node) => node.disabled)).toBe(true);

    fireEvent.click(button('Cancel'));
    expect(screen.queryByRole('group', { name: 'Confirm discarding work' })).toBeNull();
    expect(answer).not.toHaveBeenCalled();
    expect(button('Merge').disabled).toBe(false);

    fireEvent.click(button('Drop the branch'));
    fireEvent.click(button('Confirm'));
    await settle();
    expect(answer).toHaveBeenCalledOnce();
    expect(answer).toHaveBeenCalledWith({ pluginPath: PLUGIN, jobId: 'job-1', decisionId: 'gate', choice: 'drop', notes: '' });
    expect(screen.queryByRole('group', { name: 'Confirm discarding work' })).toBeNull();
  });

  it('keeps Confirm disabled when the option also needs notes and they are cleared', () => {
    const decision = { ...DECISION, requiresNotes: ['drop'] };
    show(waitingStore(decision).store, answering(), decision);
    typeNotes('obsolete');
    fireEvent.click(button('Drop the branch'));
    expect(button('Confirm').disabled).toBe(false);
    typeNotes('  ');
    expect(button('Confirm').disabled).toBe(true);
  });

  it('sends an option not listed in discards straight away', async () => {
    const answer = answering();
    show(waitingStore().store, answer);
    fireEvent.click(button('Merge'));
    await settle();
    expect(screen.queryByRole('group', { name: 'Confirm discarding work' })).toBeNull();
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ choice: 'merge' }));
  });
});

describe('an option that requires notes', () => {
  it('stays disabled while the trimmed notes are empty, and sends the notes as typed', async () => {
    const answer = answering();
    show(waitingStore().store, answer);
    expect(button('Retry with notes').disabled).toBe(true);
    typeNotes('   ');
    expect(button('Retry with notes').disabled).toBe(true);
    expect(button('Merge').disabled).toBe(false);
    typeNotes(' use <b>main</b> ');
    expect(button('Retry with notes').disabled).toBe(false);
    fireEvent.click(button('Retry with notes'));
    await settle();
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ choice: 'retry', notes: ' use <b>main</b> ' }));
  });
});

describe('a sent answer', () => {
  it('disables every button from the click, through a remount, until the job next has an event', async () => {
    const { store, push } = waitingStore();
    const answer = answering();
    const first = show(store, answer);
    fireEvent.click(button('Merge'));
    expect(optionButtons().every((node) => node.disabled)).toBe(true);
    expect(notes().disabled).toBe(true);
    await settle();
    first.unmount();

    show(store, answer);
    expect(optionButtons()).toHaveLength(3);
    expect(optionButtons().every((node) => node.disabled)).toBe(true);

    push({ type: 'events', key: KEY, events: [{ seq: 1, time: '2026-12-01T10:00:02.000Z', jobId: 'job-1', kind: 'log', line: 'still here' }], state: 'waiting' });
    expect(button('Merge').disabled).toBe(false);
    expect(notes().disabled).toBe(false);
    expect(answer).toHaveBeenCalledOnce();
  });

  it('stays disabled until the answer call returns, then enables again on a failure', async () => {
    let reply: (value: JobCallReply) => void = () => {};
    const answer = vi.fn<PluginJobsApi['answer']>(() => new Promise((resolve) => (reply = resolve)));
    show(waitingStore().store, answer);
    fireEvent.click(button('Merge'));
    await settle();
    expect(optionButtons().every((node) => node.disabled)).toBe(true);
    await act(async () => reply({ ok: false, kind: 'REFUSED', message: 'Not now.' }));
    expect(button('Merge').disabled).toBe(false);
    expect(notes().disabled).toBe(false);
  });

  it('enables again when the next event arrives before the answer call returns, and ignores the late reply', async () => {
    const { store, push } = waitingStore();
    let reply: (value: JobCallReply) => void = () => {};
    show(store, vi.fn<PluginJobsApi['answer']>(() => new Promise((resolve) => (reply = resolve))));
    fireEvent.click(button('Merge'));
    expect(button('Merge').disabled).toBe(true);
    push({ type: 'events', key: KEY, events: [{ seq: 1, time: '2026-12-01T10:00:02.000Z', jobId: 'job-1', kind: 'log', line: 'still here' }], state: 'waiting' });
    expect(button('Merge').disabled).toBe(false);
    await act(async () => reply({ ok: false, kind: 'STALE', message: 'late' }));
    expect(button('Merge').disabled).toBe(false);
    expect(screen.queryByRole('group', { name: 'Plugin view is out of date' })).toBeNull();
  });

  it.each<[string, JobCallReply]>([
    ['OK', { ok: true }],
    ['REFUSED', { ok: false, kind: 'REFUSED', message: 'late' }],
    ['STALE', { ok: false, kind: 'STALE', message: 'late' }],
  ])('keeps a second send of the same decision disabled when the first send gets a late %s reply', async (_name, late) => {
    const { store, push } = waitingStore();
    const replies: ((value: JobCallReply) => void)[] = [];
    show(store, vi.fn<PluginJobsApi['answer']>(() => new Promise((resolve) => replies.push(resolve))));
    fireEvent.click(button('Merge'));
    push({ type: 'events', key: KEY, events: [{ seq: 1, time: '2026-12-01T10:00:02.000Z', jobId: 'job-1', kind: 'decision', decision: DECISION }], state: 'waiting' });
    fireEvent.click(button('Merge'));
    expect(replies).toHaveLength(2);
    await act(async () => replies[0]!(late));
    expect(optionButtons().every((node) => node.disabled)).toBe(true);
    expect(screen.queryByText('late')).toBeNull();
    // The second send's own failure still enables the buttons again.
    await act(async () => replies[1]!({ ok: false, kind: 'REFUSED', message: 'second' }));
    expect(button('Merge').disabled).toBe(false);
  });

  it('stays disabled after main accepts the answer, until the next event', async () => {
    const { store, push } = waitingStore();
    show(store, answering());
    fireEvent.click(button('Merge'));
    await settle();
    expect(optionButtons().every((node) => node.disabled)).toBe(true);
    push({ type: 'events', key: KEY, events: [{ seq: 1, time: '2026-12-01T10:00:02.000Z', jobId: 'job-1', kind: 'log', line: 'next' }], state: 'waiting' });
    expect(button('Merge').disabled).toBe(false);
  });

  it('enables again and shows a fixed error card when the answer call rejects', async () => {
    show(waitingStore().store, vi.fn<PluginJobsApi['answer']>().mockRejectedValue(new Error('<b>closed</b>')));
    fireEvent.click(button('Merge'));
    await settle();
    expect(button('Merge').disabled).toBe(false);
    expect(screen.getByRole('group', { name: 'Plugin could not start' }).textContent).toContain(ANSWER_UNSENT_MESSAGE);
    expect(screen.queryByText('<b>closed</b>')).toBeNull();
  });

  // The store records no send when it no longer holds the job, for example
  // one dropped between the render and the click. The block then sends nothing.
  it.each<[string, () => void, string]>([
    ['an option', () => {}, 'Merge'],
    ['a confirmed discarding option', () => fireEvent.click(button('Drop the branch')), 'Confirm'],
  ])('sends nothing and changes no button for %s when the store records no send', async (_name, open, last) => {
    const { store } = waitingStore();
    const answer = answering();
    show({ ...store, markAnswerSent: () => null }, answer);
    open();
    const states = () => screen.getAllByRole('button').map((node) => [node.textContent, (node as HTMLButtonElement).disabled]);
    const before = states();
    fireEvent.click(button(last));
    await settle();
    expect(answer).not.toHaveBeenCalled();
    expect(states()).toEqual(before);
    expect(notes().disabled).toBe(false);
  });
});

describe('a decision that is not the latest open one', () => {
  it.each<[string, () => JobsStore | null]>([
    ['another decision is open', () => waitingStore({ ...DECISION, id: 'later' }).store],
    ['no decision is open', () => waitingStore(null).store],
    ['there is no jobs store', () => null],
  ])('has no enabled buttons when %s', (_name, makeStore) => {
    show(makeStore(), answering());
    expect(screen.getAllByRole('button').filter((node) => !(node as HTMLButtonElement).disabled)).toEqual([]);
    expect(notes().disabled).toBe(true);
  });

  it('goes inactive when the job stops waiting, and drops an open confirmation', () => {
    const { store, push } = waitingStore();
    show(store, answering());
    fireEvent.click(button('Drop the branch'));
    expect(button('Confirm').disabled).toBe(false);
    push({ type: 'state', key: KEY, state: 'running' });
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    expect(screen.getAllByRole('button').every((node) => (node as HTMLButtonElement).disabled)).toBe(true);
  });

  it('ignores a failed cancel or message when no answer to it is pending', () => {
    const { store } = waitingStore();
    act(() => store.callReplied(PLUGIN, 'job-1', { ok: false, kind: 'STALE', message: 'cancel was stale' }));
    show(store, answering());
    expect(screen.queryByRole('group', { name: 'Plugin view is out of date' })).toBeNull();
    expect(button('Merge').disabled).toBe(false);
  });
});

describe('a failed answer', () => {
  it('shows a STALE reply as the error card in place of the block, also after a remount', async () => {
    const { store } = waitingStore();
    const stale: JobCallReply = { ok: false, kind: 'STALE', message: "That is not the job's latest open decision." };
    const first = show(store, answering(stale));
    fireEvent.click(button('Merge'));
    await settle();
    expect(screen.getByRole('group', { name: 'Plugin view is out of date' }).textContent).toContain(
      "That is not the job's latest open decision.",
    );
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryByText('Merge the branch?')).toBeNull();
    first.unmount();

    show(store, answering());
    expect(screen.getByRole('group', { name: 'Plugin view is out of date' })).toBeTruthy();
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('shows any other failure under the options, which enable again, until the next send', async () => {
    const failure: JobCallReply = { ok: false, kind: 'FAILED', error: { ok: false, kind: 'TIMEOUT', message: 'slow', stderr: '' } };
    const answer = answering(failure);
    show(waitingStore().store, answer);
    fireEvent.click(button('Merge'));
    await settle();
    expect(screen.getByRole('group', { name: 'Plugin timed out' })).toBeTruthy();
    expect(screen.getByText('Merge the branch?')).toBeTruthy();
    expect(button('Merge').disabled).toBe(false);
    expect(button('Drop the branch').disabled).toBe(false);

    answer.mockReturnValue(new Promise(() => {}));
    fireEvent.click(button('Merge'));
    expect(screen.queryByRole('group', { name: 'Plugin timed out' })).toBeNull();
    expect(button('Merge').disabled).toBe(true);
  });

  it.each<[Extract<JobCallReply, { ok: false }>, string]>([
    [{ ok: false, kind: 'REFUSED', message: 'This choice needs notes.' }, 'REFUSED'],
    [{ ok: false, kind: 'NEEDS_REVIEW', message: 'review' }, 'NEEDS_REVIEW'],
    [{ ok: false, kind: 'DUPLICATE', jobId: 'job-2', message: 'dup' }, 'REFUSED'],
    [{ ok: false, kind: 'FAILED', error: { ok: false, kind: 'EXIT', message: 'exit 1', stderr: 'boom' } }, 'EXIT'],
  ])('maps a %o reply to a card of kind %s', (reply, kind) => {
    expect(answerFailureCard(reply).kind).toBe(kind);
  });
});

describe('the job page question panel (ADR-0064 clause 5)', () => {
  function showPage(store: JobsStore, answer: PluginJobsApi['answer'], cancellable = false) {
    const jobs = {
      openJob: vi.fn<PluginJobsApi['openJob']>(() => new Promise(() => {})),
      markJobOpened: vi.fn<PluginJobsApi['markJobOpened']>(async () => 'OK'),
      answer,
      cancel: vi.fn<PluginJobsApi['cancel']>(),
      runAction: vi.fn<PluginJobsApi['runAction']>(),
    };
    render(
      <JobsStoreProvider value={store}>
        <JobThreadPage
          {...KEY}
          actions={[{ id: 'build', label: 'Build', scope: 'repo', cancellable }]}
          needsReview={false}
          jobs={jobs}
          openLink={openLink}
          onOpenJob={vi.fn()}
          openPage={vi.fn()}
          origin="repos"
          repoName={() => 'app'}
          onOpenRepos={vi.fn()}
          onOpenJobs={vi.fn()}
          onOpenRepo={vi.fn()}
        />
      </JobsStoreProvider>,
    );
  }
  const panel = () => screen.queryByRole('region', { name: QUESTION_HEADING });

  it('holds DecisionBlock in a panel headed "Waiting for your answer" while the job waits', async () => {
    showPage(waitingStore().store, answering());
    await settle();
    expect(within(panel()!).getByRole('heading', { level: 2, name: QUESTION_HEADING })).toBeTruthy();
    expect(within(panel()!).getByRole('region', { name: 'Merge the branch?' })).toBeTruthy();
    expect(within(panel()!).getByRole<HTMLButtonElement>('button', { name: 'Merge' }).disabled).toBe(false);
  });

  // A waiting job may have no known decision, for example a record loaded
  // before main pushed the decision it recovered. The page then draws no
  // empty panel, and keeps the Cancel control.
  it.each<[string, PluginDecision | null, boolean]>([
    ['a known decision', DECISION, true],
    ['no known decision', null, false],
  ])('for a waiting job with %s draws the question panel: %s', async (_name, open, hasPanel) => {
    showPage(waitingStore(open).store, answering(), true);
    await settle();
    expect(panel() !== null).toBe(hasPanel);
    const main = screen.getByTestId('job-main');
    expect(within(main).queryByRole('heading', { name: QUESTION_HEADING }) !== null).toBe(hasPanel);
    expect(within(main).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    // Without a decision, the progress block names the phase by the job state.
    expect(within(main).queryByText('Waiting') !== null).toBe(!hasPanel);
  });

  it('keeps the buttons disabled until the answer call returns, then removes the panel on success', async () => {
    let reply: (value: JobCallReply) => void = () => {};
    const answer = vi.fn<PluginJobsApi['answer']>(() => new Promise((resolve) => (reply = resolve)));
    showPage(waitingStore().store, answer);
    await settle();
    fireEvent.click(button('Merge'));
    await settle();
    expect(optionButtons().every((node) => node.disabled)).toBe(true);
    await act(async () => reply({ ok: true }));
    expect(panel()).toBeNull();
    // The job still waits until main's next push, but the progress block
    // already names the phase Running.
    const main = screen.getByTestId('job-main');
    expect(within(main).getByText('Running')).toBeTruthy();
    expect(within(main).queryByText('Waiting')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Options' })).toBeNull();
    expect(screen.queryAllByRole('button').filter((node) => (node as HTMLButtonElement).disabled)).toEqual([]);
  });

  it('keeps the panel, enables its buttons again and shows the error on a failure other than STALE', async () => {
    showPage(waitingStore().store, answering({ ok: false, kind: 'REFUSED', message: 'This choice needs notes.' }));
    await settle();
    fireEvent.click(button('Merge'));
    await settle();
    expect(panel()).not.toBeNull();
    expect(button('Merge').disabled).toBe(false);
    expect(within(panel()!).getByText('This choice needs notes.')).toBeTruthy();
  });

  it('shows PluginErrorCard in the panel on STALE and enables nothing', async () => {
    showPage(waitingStore().store, answering({ ok: false, kind: 'STALE', message: 'Not the open decision.' }));
    await settle();
    fireEvent.click(button('Merge'));
    await settle();
    const card = within(panel()!).getByRole('group', { name: 'Plugin view is out of date' });
    expect(card.textContent).toContain('Not the open decision.');
    expect(within(panel()!).queryAllByRole('button').filter((node) => !(node as HTMLButtonElement).disabled)).toEqual([]);
  });
});

describe('plugin strings', () => {
  it('renders a title, option label and summary holding HTML as literal text', () => {
    const decision: PluginDecision = {
      ...DECISION,
      title: '<b>x</b>',
      summary: '<b>x</b>',
      options: [{ id: 'merge', label: '<b>x</b>' }],
      discards: [],
      requiresNotes: [],
    };
    const { container } = show(waitingStore(decision).store, answering(), decision);
    expect(screen.getByRole('heading', { name: '<b>x</b>' })).toBeTruthy();
    expect(button('<b>x</b>')).toBeTruthy();
    expect(screen.getAllByText('<b>x</b>')).toHaveLength(3);
    expect(container.querySelector('b')).toBeNull();
  });

  it('parses the summary and the detail only through documentBlocks.ts, and shows the detail title as text', () => {
    const decision: PluginDecision = {
      ...DECISION,
      detail: { type: 'document', title: '<i>Diff</i>', markdown: '- one\n- two' },
    };
    const { container } = show(waitingStore(decision).store, answering(), decision);
    expect(vi.mocked(parseDocumentBlocks).mock.calls.map(([markdown]) => markdown)).toEqual([
      'All **checks** passed.',
      '- one\n- two',
    ]);
    expect(container.querySelector('strong')?.textContent).toBe('checks');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: '<i>Diff</i>' })).toBeTruthy();
    expect(container.querySelector('i')).toBeNull();
  });

  it.each<[string, unknown]>([
    ['not an object', 'text'],
    ['an object without Markdown', { type: 'document', markdown: 7 }],
  ])('draws no detail when it is %s', (_name, detail) => {
    const decision = { ...DECISION, detail };
    show(waitingStore(decision).store, answering(), decision);
    expect(vi.mocked(parseDocumentBlocks)).toHaveBeenCalledOnce();
  });

  it('draws a detail without a title', () => {
    const decision = { ...DECISION, detail: { type: 'document', markdown: 'More.' } };
    show(waitingStore(decision).store, answering(), decision);
    expect(screen.getByText('More.')).toBeTruthy();
    expect(screen.getAllByRole('heading')).toHaveLength(1);
  });
});
