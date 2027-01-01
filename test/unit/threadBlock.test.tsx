// @vitest-environment jsdom
// ThreadBlock draws a job's thread as a timeline of plugin and user messages,
// keeps what the user reads in place as messages arrive below, and shows a
// reply box only when the thread accepts text (ADR-0058 clauses 10, 11, 15
// and 16).

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThreadMessage, ThreadPrimitive } from '../../src/shared/pluginViews';
import type { JobCallReply, PluginDecision, PluginJobRecord, PluginJobUpdate, PluginJobsApi } from '../../src/shared/types';
import type { PluginViewJob } from '../../src/renderer/plugins/PluginView';
import { REPLY_UNREACHABLE_MESSAGE, SENDER_LABELS, ThreadBlock } from '../../src/renderer/plugins/ThreadBlock';
import { PLUGIN_ERROR_TITLES } from '../../src/renderer/plugins/PluginErrorCard';
import { createJobsStore, jobKey, JobsStoreProvider, type JobsStore } from '../../src/renderer/store/jobsStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const PLUGIN = '/plugins/alpha';
const KEY = { pluginPath: PLUGIN, jobId: 'job-1' };
const HOSTILE = '<img src=x onerror=alert(1)>';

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

const record = (): PluginJobRecord => ({
  ...KEY,
  actionId: 'build',
  input: {},
  repo: '/code/app',
  startedAt: '2026-12-01T10:00:00.000Z',
  state: 'waiting',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
});

/** A store holding the waiting job, with `DECISION` as its open decision. */
function waitingStore(): JobsStore {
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
  listener?.({ type: 'decision', key: KEY, decision: DECISION });
  return store;
}

function makeJob(message: PluginJobsApi['message'] = vi.fn().mockResolvedValue({ ok: true })): PluginViewJob {
  return {
    ...KEY,
    repo: null,
    state: 'waiting',
    done: false,
    cancellable: false,
    jobs: { answer: vi.fn().mockResolvedValue({ ok: true }), cancel: vi.fn().mockResolvedValue({ ok: true }), message },
    openLink: vi.fn().mockResolvedValue({ ok: true }),
  };
}

const msg = (id: string, from: 'plugin' | 'user', body: unknown[], time = '2026-12-01T10:00:00Z'): ThreadMessage => ({
  id,
  from,
  time,
  body,
});

const badge = (label: string) => ({ type: 'badge', label, tone: 'neutral' });

function thread(messages: ThreadMessage[], acceptsText = false): ThreadPrimitive {
  return { type: 'thread', id: 't', acceptsText, messages };
}

function show(primitive: ThreadPrimitive, job = makeJob(), store: JobsStore | null = waitingStore()) {
  const block = (t: ThreadPrimitive) => <ThreadBlock thread={t} job={job} />;
  const wrap = (t: ThreadPrimitive) =>
    store === null ? block(t) : <JobsStoreProvider value={store}>{block(t)}</JobsStoreProvider>;
  const result = render(wrap(primitive));
  return { ...result, update: (next: ThreadPrimitive) => result.rerender(wrap(next)) };
}

const items = () => [...screen.getByRole('list', { name: 'Messages' }).children] as HTMLElement[];
const settle = () => act(async () => {});

describe('messages', () => {
  it('shows each message with its sender, its time and its body', () => {
    show(
      thread([
        msg('a', 'plugin', [badge('Started')], '2026-12-01T10:00:00Z'),
        msg('b', 'user', [badge('Go ahead')], '2026-12-01T10:05:00Z'),
      ]),
    );
    const [first, second] = items();
    expect(within(first!).getByText(SENDER_LABELS.plugin)).toBeTruthy();
    expect(within(first!).getByText('Started')).toBeTruthy();
    expect(first!.querySelector('time')!.getAttribute('dateTime')).toBe('2026-12-01T10:00:00Z');
    expect(first!.querySelector('time')!.textContent).toBe(new Date('2026-12-01T10:00:00Z').toLocaleString());
    expect(within(second!).getByText(SENDER_LABELS.user)).toBeTruthy();
    expect(within(second!).getByText('Go ahead')).toBeTruthy();
    expect(second!.querySelector('time')!.getAttribute('dateTime')).toBe('2026-12-01T10:05:00Z');
  });

  it('shows a time that is not a date as the plugin gave it, as text', () => {
    show(thread([msg('a', 'plugin', [], HOSTILE)]));
    const time = items()[0]!.querySelector('time')!;
    expect(time.textContent).toBe(HOSTILE);
    expect(document.querySelector('img')).toBeNull();
  });

  it('labels any sender other than the user as the plugin', () => {
    show(thread([{ ...msg('a', 'plugin', []), from: 'admin' as never }]));
    expect(items()[0]!.textContent).toContain(SENDER_LABELS.plugin);
    expect(items()[0]!.textContent).not.toContain(SENDER_LABELS.user);
  });

  it('does not draw a thread inside a message body, and draws the rest of the body', () => {
    const nested = thread([msg('inner', 'plugin', [badge('Inner')])], true);
    show(thread([msg('a', 'plugin', [badge('Before'), nested, badge('After')])]));
    expect(screen.getAllByRole('list', { name: 'Messages' })).toHaveLength(1);
    expect(screen.queryByText('Inner')).toBeNull();
    expect(screen.getByText('Before')).toBeTruthy();
    expect(screen.getByText('After')).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('draws a decision in place with the user answer under it', () => {
    show(thread([msg('a', 'plugin', [DECISION]), msg('b', 'user', [badge('Merge')])]));
    const [decision, answer] = items();
    expect(within(decision!).getByRole('heading', { name: 'Merge the branch?' })).toBeTruthy();
    expect(within(answer!).getByText(SENDER_LABELS.user)).toBeTruthy();
    expect(within(answer!).getByText('Merge')).toBeTruthy();
  });
});

/**
 * Lays the list out on screen, since jsdom lays nothing out: the list's top
 * edge sits `listTop` pixels down the page, each message is `heights[i]`
 * tall (100px when unset), and scrolling moves the messages up.
 */
function fakeLayout(list: HTMLElement, clientHeight: number, listTop: number) {
  const heights: number[] = [];
  const heightOf = (index: number) => heights[index] ?? 100;
  const above = (index: number) => Array.from({ length: index }, (_, i) => heightOf(i)).reduce((a, b) => a + b, 0);
  let scrollTop = 0;
  Object.defineProperty(list, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, list.scrollHeight - clientHeight));
    },
  });
  Object.defineProperty(list, 'clientHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => above(list.children.length) });
  const real = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === list) return DOMRect.fromRect({ x: 0, y: listTop, width: 300, height: clientHeight });
    const index = [...list.children].indexOf(this);
    if (index === -1) return real.call(this);
    return DOMRect.fromRect({ x: 0, y: listTop + above(index) - scrollTop, width: 300, height: heightOf(index) });
  });
  /** The message's distance from the list's top edge, as the user sees it. */
  const shownOffset = (item: Element) => item.getBoundingClientRect().top - listTop;
  return { heights, shownOffset };
}

describe('scrolling', () => {
  const three = [msg('a', 'plugin', []), msg('b', 'plugin', []), msg('c', 'plugin', [])];
  const four = [...three, msg('d', 'plugin', [])];

  it.each([
    ['at the top of the page, with no row growing', 0, 0],
    ['below other content, with no row growing', 200, 0],
    ['at the top of the page, with a row above growing', 0, 50],
    ['below other content, with a row above growing', 200, 50],
  ])('keeps the first visible message in place when messages arrive while scrolled up: list %s', (_name, listTop, growth) => {
    const { update } = show(thread(three));
    const list = screen.getByRole('list', { name: 'Messages' });
    const layout = fakeLayout(list, 150, listTop);

    list.scrollTop = 120;
    fireEvent.scroll(list);
    expect(layout.shownOffset(items()[1]!)).toBe(-20);

    layout.heights[0] = 100 + growth;
    update(thread(four));

    expect(layout.shownOffset(items()[1]!)).toBe(-20);
    expect(list.scrollTop).toBe(120 + growth);
  });

  it('follows the newest message when the user is at the bottom', () => {
    const { update } = show(thread(three));
    const list = screen.getByRole('list', { name: 'Messages' });
    fakeLayout(list, 150, 200);

    list.scrollTop = 150;
    fireEvent.scroll(list);
    update(thread(four));

    expect(list.scrollTop).toBe(250);
  });

  it('appends new messages below the old ones and keeps the old elements', () => {
    const { update } = show(thread(three));
    const before = items();
    update(thread(four));
    const after = items();
    expect(after.slice(0, 3)).toEqual(before);
    expect(after).toHaveLength(4);
  });
});

const replyBox = () => screen.getByRole('textbox', { name: 'Reply' }) as HTMLTextAreaElement;
const sendButton = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
const typeReply = (value: string) => fireEvent.change(replyBox(), { target: { value } });

describe('the reply box', () => {
  it('sends the text through the jobs API, records the reply in the jobs store and clears the box', async () => {
    const message = vi.fn<PluginJobsApi['message']>().mockResolvedValue({ ok: true });
    const store = waitingStore();
    const callReplied = vi.spyOn(store, 'callReplied');
    show(thread([msg('a', 'plugin', [])], true), makeJob(message), store);

    typeReply('  please retry  ');
    fireEvent.click(sendButton());
    expect(sendButton().disabled).toBe(true);
    await settle();

    expect(message).toHaveBeenCalledOnce();
    expect(message).toHaveBeenCalledWith({ pluginPath: PLUGIN, jobId: 'job-1', text: '  please retry  ' });
    expect(callReplied).toHaveBeenCalledWith(PLUGIN, 'job-1', { ok: true });
    expect(replyBox().value).toBe('');
  });

  it('sits after the messages, at the bottom of the thread', () => {
    show(thread([msg('a', 'plugin', [])], true));
    const section = screen.getByRole('region', { name: 'Thread' });
    expect(section.lastElementChild!.tagName).toBe('FORM');
    expect(section.lastElementChild!.contains(replyBox())).toBe(true);
  });

  it('sends once while a reply is in flight', async () => {
    const message = vi.fn<PluginJobsApi['message']>().mockReturnValue(new Promise(() => {}));
    show(thread([], true), makeJob(message));
    typeReply('hello');
    fireEvent.submit(replyBox().closest('form')!);
    fireEvent.submit(replyBox().closest('form')!);
    await settle();
    expect(message).toHaveBeenCalledOnce();
  });

  it.each([
    ['empty', ''],
    ['whitespace only', ' \n\t '],
  ])('cannot send text that is %s', async (_name, value) => {
    const message = vi.fn<PluginJobsApi['message']>().mockResolvedValue({ ok: true });
    show(thread([], true), makeJob(message));
    typeReply(value);
    expect(sendButton().disabled).toBe(true);
    fireEvent.submit(replyBox().closest('form')!);
    await settle();
    expect(message).not.toHaveBeenCalled();
  });

  it('shows hostile reply text literally', () => {
    const { container } = show(thread([], true));
    typeReply(HOSTILE);
    expect(replyBox().value).toBe(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows a hostile message body as text', () => {
    const { container } = show(thread([msg('a', 'user', [badge(HOSTILE)])], true));
    expect(screen.getByText(HOSTILE).textContent).toBe(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });

  it('keeps the text after a refused reply, and a retry that succeeds clears the error and the box', async () => {
    const reply: JobCallReply = { ok: false, kind: 'REFUSED', message: 'No text now.' };
    const store = waitingStore();
    const message = vi.fn<PluginJobsApi['message']>().mockResolvedValueOnce(reply).mockResolvedValueOnce({ ok: true });
    show(thread([], true), makeJob(message), store);
    typeReply('hello');
    fireEvent.click(sendButton());
    await settle();
    expect(screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.REFUSED })).toBeTruthy();
    expect(replyBox().value).toBe('hello');
    expect(sendButton().disabled).toBe(false);
    expect(store.getState().jobs.get(jobKey(KEY))?.error).toEqual(reply);

    fireEvent.click(sendButton());
    await settle();
    expect(message).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('group', { name: PLUGIN_ERROR_TITLES.REFUSED })).toBeNull();
    expect(replyBox().value).toBe('');
  });

  it('re-enables nothing after a STALE reply', async () => {
    const reply: JobCallReply = { ok: false, kind: 'STALE', message: 'Gone.' };
    const message = vi.fn<PluginJobsApi['message']>().mockResolvedValue(reply);
    show(thread([], true), makeJob(message));
    typeReply('hello');
    fireEvent.click(sendButton());
    await settle();
    expect(screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE })).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    expect(replyBox().disabled).toBe(true);
    fireEvent.submit(replyBox().closest('form')!);
    await settle();
    expect(message).toHaveBeenCalledOnce();
  });

  it('shows a fixed message and offers the text again when the call rejects', async () => {
    show(thread([], true), makeJob(vi.fn().mockRejectedValue(new Error(HOSTILE))));
    typeReply('hello');
    fireEvent.click(sendButton());
    await settle();
    expect(screen.getByText(REPLY_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(HOSTILE)).toBeNull();
    expect(replyBox().value).toBe('hello');
    expect(sendButton().disabled).toBe(false);
  });

  it('sends without a jobs store, and records nothing', async () => {
    const message = vi.fn<PluginJobsApi['message']>().mockResolvedValue({ ok: true });
    show(thread([], true), makeJob(message), null);
    typeReply('hello');
    fireEvent.click(sendButton());
    await settle();
    expect(message).toHaveBeenCalledOnce();
    expect(replyBox().value).toBe('');
  });
});

describe('a thread that takes no text', () => {
  it.each([
    ['false', false],
    ['a truthy non-boolean', 'yes' as unknown as boolean],
  ])('with acceptsText %s renders no reply box', (_name, acceptsText) => {
    show(thread([msg('a', 'plugin', [badge('x')])], acceptsText));
    expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(document.querySelector('form')).toBeNull();
  });

  it('has no controls but the open decision buttons and notes field', () => {
    const { container } = show(thread([msg('a', 'plugin', [DECISION])], false));
    const controls = [...container.querySelectorAll('button, textarea, input, select, a, [tabindex]')];
    const decision = container.querySelector('section[data-testid="decision"]')!;
    expect(controls.length).toBe(3);
    expect(controls.every((control) => decision.contains(control))).toBe(true);
    expect(controls.map((control) => control.textContent || control.tagName)).toEqual(['TEXTAREA', 'Merge', 'Drop']);
    expect(controls.some((control) => (control as HTMLButtonElement).disabled)).toBe(false);
  });
});
