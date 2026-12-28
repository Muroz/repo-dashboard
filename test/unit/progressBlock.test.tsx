// @vitest-environment jsdom
// ProgressBlock shows the last 200 log lines in a fixed box that follows new
// lines only while the user is at the bottom, renders plugin text only as
// text, and offers Cancel with a confirmation for cancellable actions
// (ADR-0058 clauses 2, 8, 9, 15 and 16).

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CancelRequest, JobCallReply, PluginJobRecord } from '../../src/shared/types';
import { LOG_LINES_KEPT, ProgressBlock, type ProgressBlockProps } from '../../src/renderer/plugins/ProgressBlock';
import {
  createJobsStore,
  initialJobsState,
  jobKey,
  jobsLoaded,
  JobsStoreProvider,
  type JobsStore,
} from '../../src/renderer/store/jobsStore';

afterEach(cleanup);

const PLUGIN = '/plugins/alpha';
const JOB = 'job-1';

const okCancel = () => vi.fn<(request: CancelRequest) => Promise<JobCallReply>>().mockResolvedValue({ ok: true });

function props(overrides: Partial<ProgressBlockProps> = {}): ProgressBlockProps {
  return {
    pluginPath: PLUGIN,
    jobId: JOB,
    phase: 'Building',
    lines: [],
    cancellable: false,
    state: 'running',
    done: false,
    cancel: okCancel(),
    ...overrides,
  };
}

const numbered = (count: number): string[] => Array.from({ length: count }, (_, i) => `line ${i + 1}`);

const logBox = (): HTMLElement => screen.getByLabelText('Log');

/** Gives the log box a scroll geometry, which jsdom doesn't lay out. */
function stubGeometry(box: HTMLElement, clientHeight: number) {
  const geometry = { scrollHeight: 0, scrollTop: 0 };
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => clientHeight });
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => geometry.scrollHeight });
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get: () => geometry.scrollTop,
    set: (value: number) => {
      geometry.scrollTop = value;
    },
  });
  return geometry;
}

describe('ProgressBlock log', () => {
  it('keeps 200 lines', () => {
    expect(LOG_LINES_KEPT).toBe(200);
  });

  it('given 250 lines, renders exactly the last 200', () => {
    render(<ProgressBlock {...props({ lines: numbered(250) })} />);
    const rendered = [...logBox().children].map((child) => child.textContent);
    expect(rendered).toHaveLength(200);
    expect(rendered[0]).toBe('line 51');
    expect(rendered.at(-1)).toBe('line 250');
  });

  it('renders the phase, the fraction and the lines as text', () => {
    const hostile = '<script>alert(1)</script>';
    const { container } = render(
      <ProgressBlock {...props({ phase: `Phase ${hostile}`, fraction: 0.42, lines: [hostile, '<b>bold</b>'] })} />,
    );
    expect(screen.getByText(`Phase ${hostile}`)).toBeTruthy();
    expect(screen.getByText(hostile)).toBeTruthy();
    expect(screen.getByText('<b>bold</b>')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('42%')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Progress' }).getAttribute('value')).toBe('0.42');
  });

  it('shows no fraction when the plugin sent none', () => {
    render(<ProgressBlock {...props()} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('stays at the bottom when a new line arrives while at the bottom', () => {
    const view = render(<ProgressBlock {...props({ lines: numbered(10) })} />);
    const box = logBox();
    const geometry = stubGeometry(box, 100);
    geometry.scrollHeight = 500;
    geometry.scrollTop = 400;
    fireEvent.scroll(box);

    geometry.scrollHeight = 520;
    view.rerender(<ProgressBlock {...props({ lines: numbered(11) })} />);
    expect(box.scrollTop).toBe(520);
  });

  it('follows a new line before the user has scrolled at all', () => {
    const view = render(<ProgressBlock {...props({ lines: numbered(10) })} />);
    const box = logBox();
    const geometry = stubGeometry(box, 100);
    geometry.scrollHeight = 520;
    view.rerender(<ProgressBlock {...props({ lines: numbered(11) })} />);
    expect(box.scrollTop).toBe(520);
  });

  it('counts one pixel short of the bottom as at the bottom', () => {
    const view = render(<ProgressBlock {...props({ lines: numbered(10) })} />);
    const box = logBox();
    const geometry = stubGeometry(box, 100);
    geometry.scrollHeight = 500;
    geometry.scrollTop = 399;
    fireEvent.scroll(box);

    geometry.scrollHeight = 520;
    view.rerender(<ProgressBlock {...props({ lines: numbered(11) })} />);
    expect(box.scrollTop).toBe(520);
  });

  it('leaves scrollTop unchanged when a new line arrives after the user scrolled up', () => {
    const view = render(<ProgressBlock {...props({ lines: numbered(10) })} />);
    const box = logBox();
    const geometry = stubGeometry(box, 100);
    geometry.scrollHeight = 500;
    geometry.scrollTop = 398;
    fireEvent.scroll(box);

    geometry.scrollHeight = 520;
    view.rerender(<ProgressBlock {...props({ lines: numbered(11) })} />);
    expect(box.scrollTop).toBe(398);
  });

  it('follows again once the user scrolls back to the bottom', () => {
    const view = render(<ProgressBlock {...props({ lines: numbered(10) })} />);
    const box = logBox();
    const geometry = stubGeometry(box, 100);
    geometry.scrollHeight = 500;
    geometry.scrollTop = 100;
    fireEvent.scroll(box);
    geometry.scrollTop = 400;
    fireEvent.scroll(box);

    geometry.scrollHeight = 520;
    view.rerender(<ProgressBlock {...props({ lines: numbered(11) })} />);
    expect(box.scrollTop).toBe(520);
  });
});

describe('ProgressBlock cancel', () => {
  const confirm = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel job' }));
    });
  };

  it('shows no Cancel when the action is not cancellable', () => {
    render(<ProgressBlock {...props({ cancellable: false })} />);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('shows no Cancel once the job has stopped or its done event arrived', () => {
    const view = render(<ProgressBlock {...props({ cancellable: true, state: 'failed' })} />);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    view.rerender(<ProgressBlock {...props({ cancellable: true, done: true })} />);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('asks for confirmation inline, and Keep running sends nothing and returns focus to Cancel', () => {
    const cancel = okCancel();
    render(<ProgressBlock {...props({ cancellable: true, cancel })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Cancel this job?')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep running' }));

    fireEvent.click(screen.getByRole('button', { name: 'Keep running' }));
    expect(cancel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  });

  it.each<[string, boolean, Partial<ProgressBlockProps>]>([
    ['a done event', false, { done: true }],
    ['a done state', false, { state: 'done' }],
    ['a failed state', false, { state: 'failed' }],
    ['a cancelled state', false, { state: 'cancelled' }],
    ['a cancelling state from main', false, { state: 'cancelling' }],
    ['a new log line while running', true, { state: 'running', lines: ['more'] }],
    ['a waiting state', true, { state: 'waiting' }],
  ])('after %s, the open confirmation still shows: %s', (_, shown, change) => {
    const cancel = okCancel();
    const view = render(<ProgressBlock {...props({ cancellable: true, cancel })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    view.rerender(<ProgressBlock {...props({ cancellable: true, cancel, ...change })} />);
    expect(screen.queryByText('Cancel this job?') !== null).toBe(shown);
    expect(screen.queryByRole('button', { name: 'Cancel job' }) !== null).toBe(shown);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('calls cancel by plugin path and job id once confirmed, and shows Cancelling… until a done event', async () => {
    const cancel = okCancel();
    const view = render(<ProgressBlock {...props({ cancellable: true, cancel })} />);
    await confirm();

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith({ pluginPath: PLUGIN, jobId: JOB });
    expect(screen.getByText('Cancelling…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    view.rerender(<ProgressBlock {...props({ cancellable: true, cancel, lines: ['still going'] })} />);
    expect(screen.getByText('Cancelling…')).toBeTruthy();

    view.rerender(<ProgressBlock {...props({ cancellable: true, cancel, done: true })} />);
    expect(screen.queryByText('Cancelling…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('shows Cancelling… until a stopped state arrives', async () => {
    const cancel = okCancel();
    const view = render(<ProgressBlock {...props({ cancellable: true, cancel })} />);
    await confirm();
    view.rerender(<ProgressBlock {...props({ cancellable: true, cancel, state: 'cancelling' })} />);
    expect(screen.getByText('Cancelling…')).toBeTruthy();

    view.rerender(<ProgressBlock {...props({ cancellable: true, cancel, state: 'cancelled' })} />);
    expect(screen.queryByText('Cancelling…')).toBeNull();
  });

  it('shows Cancelling… for a job main already marked cancelling', () => {
    render(<ProgressBlock {...props({ cancellable: true, state: 'cancelling' })} />);
    expect(screen.getByText('Cancelling…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it.each<[string, JobCallReply, string, string]>([
    ['STALE', { ok: false, kind: 'STALE', message: '<i>gone</i>' }, 'Plugin view is out of date', '<i>gone</i>'],
    ['REFUSED', { ok: false, kind: 'REFUSED', message: '<i>no</i>' }, 'Plugin could not be reviewed', '<i>no</i>'],
    [
      'FAILED',
      { ok: false, kind: 'FAILED', error: { ok: false, kind: 'EXIT', message: 'plugin exited 1', stderr: 'x' } },
      'Plugin exited with an error',
      'plugin exited 1',
    ],
  ])('shows a %s reply as an error card in the Cancel row and re-enables nothing', async (_kind, reply, title, message) => {
    const cancel = vi.fn<(request: CancelRequest) => Promise<JobCallReply>>().mockResolvedValue(reply);
    const { container } = render(<ProgressBlock {...props({ cancellable: true, cancel })} />);
    await confirm();

    const card = within(screen.getByRole('alert')).getByRole('group', { name: title });
    expect(card.textContent).toBe(`${title}${message}`);
    expect(container.querySelector('i')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('shows a failure when the call itself rejects', async () => {
    const cancel = vi.fn<(request: CancelRequest) => Promise<JobCallReply>>().mockRejectedValue(new Error('ipc'));
    render(<ProgressBlock {...props({ cancellable: true, cancel })} />);
    await confirm();
    expect(screen.getByRole('alert').textContent).toBe('Cancel failed: The app could not reach the job.');
  });

  it('drops the failure once the job stops', async () => {
    const cancel = vi
      .fn<(request: CancelRequest) => Promise<JobCallReply>>()
      .mockResolvedValue({ ok: false, kind: 'STALE', message: 'gone' });
    const view = render(<ProgressBlock {...props({ cancellable: true, cancel })} />);
    await confirm();
    view.rerender(<ProgressBlock {...props({ cancellable: true, cancel, state: 'done' })} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('ProgressBlock with the jobs store', () => {
  const record: PluginJobRecord = {
    pluginPath: PLUGIN,
    jobId: JOB,
    actionId: 'build',
    input: {},
    repo: '/code/app',
    startedAt: '2026-12-01T10:00:00.000Z',
    state: 'running',
    history: { entries: [], dropped: 0 },
    lastOpenedAt: null,
  };
  const withStore = (store: JobsStore, children: ReactNode) => (
    <JobsStoreProvider value={store}>{children}</JobsStoreProvider>
  );
  const KEY = jobKey({ pluginPath: PLUGIN, jobId: JOB });

  it('marks the job cancelling in the store, so a remounted block still shows Cancelling…', async () => {
    const store = createJobsStore(null, jobsLoaded(initialJobsState, [record]));
    const cancel = okCancel();
    const first = render(withStore(store, <ProgressBlock {...props({ cancellable: true, cancel })} />));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel job' }));
    });
    expect(store.getState().jobs.get(KEY)?.cancelling).toBe(true);
    first.unmount();

    render(withStore(store, <ProgressBlock {...props({ cancellable: true, cancel })} />));
    expect(screen.getByText('Cancelling…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it("stores the cancel reply's failure on the job", async () => {
    const store = createJobsStore(null, jobsLoaded(initialJobsState, [record]));
    const failure: JobCallReply = { ok: false, kind: 'REFUSED', message: 'not cancellable' };
    const cancel = vi.fn<(request: CancelRequest) => Promise<JobCallReply>>().mockResolvedValue(failure);
    render(withStore(store, <ProgressBlock {...props({ cancellable: true, cancel })} />));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel job' }));
    });
    expect(store.getState().jobs.get(KEY)?.error).toEqual(failure);
  });
});
