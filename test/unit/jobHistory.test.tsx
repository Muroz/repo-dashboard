// @vitest-environment jsdom
// JobHistory draws a job record's audit entries in append order, with a time,
// an actor and what happened, and keeps every plugin string as text except a
// question's summary and detail, which go through restricted Markdown
// (ADR-0063 clauses 2, 3, 7 and 11; ADR-0049 clause 3).

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobHistory as JobHistoryData, JobHistoryEntry, PluginDescribe, PluginSummary } from '../../src/shared/types';
import {
  ACTOR_LABELS,
  CANCEL_TEXT,
  droppedText,
  FALLBACK_PLUGIN_LABEL,
  JobHistory,
} from '../../src/renderer/plugins/JobHistory';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const HOSTILE = '<img src=x onerror=alert(1)>';
const PLUGIN_NAME = 'Size checker';
const YOU_AT = Date.UTC(2026, 11, 1, 10, 0, 0);
const APP_AT = Date.UTC(2026, 11, 1, 10, 30, 0);
const PLUGIN_TIME = '2026-12-01T10:05:00Z';

const DESCRIBE: PluginDescribe = {
  id: 'size-checker',
  name: PLUGIN_NAME,
  version: '1.0.0',
  protocolVersion: 1,
  contributions: [],
  settingsFields: [],
  capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: false },
};

// A bare executable: no `dashboard-plugin.json`, so its name comes only from
// the describe main validated after running it.
const BARE: PluginSummary = {
  path: '/plugins/size-checker',
  kind: 'executable',
  enabled: true,
  status: 'Enabled',
  name: PLUGIN_NAME,
  version: '1.0.0',
  describe: DESCRIBE,
};

const you = (rest: Omit<JobHistoryEntry, 'actor' | 'at' | 'pluginTime'>, at = YOU_AT) =>
  ({ actor: 'you', at, ...rest }) as JobHistoryEntry;
const fromApp = (rest: Omit<JobHistoryEntry, 'actor' | 'at' | 'pluginTime'>, at = APP_AT) =>
  ({ actor: 'app', at, ...rest }) as JobHistoryEntry;
const fromPlugin = (rest: Omit<JobHistoryEntry, 'actor' | 'at' | 'pluginTime'>, pluginTime = PLUGIN_TIME) =>
  ({ actor: 'plugin', pluginTime, ...rest }) as JobHistoryEntry;

const START = you({
  kind: 'start',
  data: {
    input: [
      { label: 'Branch', value: 'main' },
      { label: 'Dry run', value: 'Yes' },
    ],
  },
});
const LOG = fromPlugin({ kind: 'log', data: { text: 'Counting files' } });
const QUESTION = fromPlugin({
  kind: 'question',
  data: {
    decisionId: 'gate',
    title: 'Merge the branch?',
    options: [
      { id: 'merge', label: 'Merge now' },
      { id: 'drop', label: 'Drop it' },
    ],
    summary: '**All checks** passed.',
    detail: '## Plan\n\n- step one',
  },
});
const ANSWER = you({ kind: 'answer', data: { decisionId: 'gate', title: 'Merge the branch?', choice: 'merge', notes: 'Ship it' } });
const YOU_MESSAGE = you({ kind: 'message', data: { text: 'Please retry' } });
const PLUGIN_MESSAGE = fromPlugin({ kind: 'message', data: { text: 'Retrying' } });
const CANCEL = you({ kind: 'cancel', data: {} });
const END = fromApp({ kind: 'end', data: { outcome: 'done' } });

const ALL = [START, LOG, QUESTION, ANSWER, YOU_MESSAGE, PLUGIN_MESSAGE, CANCEL, END];

const history = (entries: JobHistoryEntry[], dropped = 0): JobHistoryData => ({ entries, dropped });

function show(data: JobHistoryData, describe: PluginDescribe | null = BARE.describe) {
  const openLink = vi.fn().mockResolvedValue({ ok: true });
  const view = (next: JobHistoryData) => <JobHistory history={next} describe={describe} openLink={openLink} />;
  const result = render(view(data));
  return { ...result, openLink, update: (next: JobHistoryData) => result.rerender(view(next)) };
}

const list = () => screen.getByRole('list', { name: 'History' });
const rows = () => [...list().querySelectorAll<HTMLElement>(':scope > li[data-kind]')];
const actorOf = (row: HTMLElement) => row.firstElementChild!.firstElementChild!.textContent;
const timeOf = (row: HTMLElement) => row.querySelector('[data-time]')!.textContent;

describe('rows', () => {
  it('draws one row per entry in append order, each with an actor, a time and what happened', () => {
    show(history(ALL));
    const shown = rows();
    expect(shown.map((row) => row.dataset.kind)).toEqual(['start', 'log', 'question', 'answer', 'message', 'message', 'cancel', 'end']);
    for (const row of shown) {
      expect(actorOf(row)).not.toBe('');
      expect(timeOf(row)).not.toBe('');
      expect(row.childElementCount).toBeGreaterThan(1);
    }
  });

  it('draws an empty list for a history with no entries', () => {
    show(history([]));
    expect(list().children).toHaveLength(0);
  });
});

describe('actors', () => {
  it('labels you as You, app as App and plugin with the name from a bare executable plugin describe', () => {
    show(history([START, LOG, END]));
    const [start, log, end] = rows();
    expect(actorOf(start!)).toBe(ACTOR_LABELS.you);
    expect(ACTOR_LABELS.you).toBe('You');
    expect(actorOf(log!)).toBe(PLUGIN_NAME);
    expect(actorOf(end!)).toBe(ACTOR_LABELS.app);
    expect(ACTOR_LABELS.app).toBe('App');
  });

  it.each([
    ['no describe', null],
    ['a describe with an empty name', { ...DESCRIBE, name: '' }],
    ['a describe whose name is not a string', { ...DESCRIBE, name: 7 }],
  ])('labels plugin entries with a fixed label for %s', (_name, describe) => {
    show(history([LOG]), describe as PluginDescribe | null);
    expect(actorOf(rows()[0]!)).toBe(FALLBACK_PLUGIN_LABEL);
  });

  it('shows a hostile plugin name as text', () => {
    const { container } = show(history([LOG]), { ...DESCRIBE, name: HOSTILE });
    expect(actorOf(rows()[0]!)).toBe(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('times', () => {
  it('shows the app-clock time of you and app entries as a local time', () => {
    show(history([START, END]));
    const [start, end] = rows();
    expect(timeOf(start!)).toBe(new Date(YOU_AT).toLocaleTimeString());
    expect(timeOf(end!)).toBe(new Date(APP_AT).toLocaleTimeString());
  });

  it.each([
    ['an ISO time', PLUGIN_TIME],
    ['text that is not a date', 'yesterday-ish'],
    ['hostile HTML', HOSTILE],
  ])('shows the plugin time as the plugin gave it, for %s', (_name, pluginTime) => {
    const { container } = show(history([fromPlugin({ kind: 'log', data: { text: 'x' } }, pluginTime)]));
    expect(timeOf(rows()[0]!)).toBe(pluginTime);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('what happened', () => {
  it('shows the start input as label and value pairs and no JSON text', () => {
    show(history([START]));
    const row = rows()[0]!;
    const terms = [...row.querySelectorAll('dt')].map((term) => term.textContent);
    const values = [...row.querySelectorAll('dd')].map((value) => value.textContent);
    expect(terms).toEqual(['Branch', 'Dry run']);
    expect(values).toEqual(['main', 'Yes']);
    expect(row.textContent).not.toMatch(/[{}[\]"]/);
  });

  it('shows a start with no input without an empty pair list', () => {
    show(history([you({ kind: 'start', data: { input: [] } })]));
    expect(rows()[0]!.querySelector('dl')).toBeNull();
    expect(rows()[0]!.textContent).toContain('Started the job');
  });

  it('shows a question title and option labels, and its summary and detail as Markdown once expanded', () => {
    show(history([QUESTION]));
    const row = rows()[0]!;
    expect(row.textContent).toContain('Merge the branch?');
    const options = within(row).getByRole('list', { name: 'Options' });
    expect([...options.children].map((option) => option.textContent)).toEqual(['Merge now', 'Drop it']);

    const trigger = within(row).getByRole('button', { name: 'Summary and detail' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const region = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    expect(region.hasAttribute('inert')).toBe(false);
    expect(region.querySelector('strong')!.textContent).toBe('All checks');
    expect(within(region).getByRole('heading', { name: 'Plan' })).toBeTruthy();
    expect(within(region).getByText('step one')).toBeTruthy();
  });

  it('shows only the summary when the question has no detail', () => {
    show(history([fromPlugin({ kind: 'question', data: { ...(QUESTION.data as object), detail: '' } } as never)]));
    const trigger = screen.getByRole('button', { name: 'Summary and detail' });
    fireEvent.click(trigger);
    const region = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    expect(region.querySelector('strong')!.textContent).toBe('All checks');
    expect(region.querySelector('h2')).toBeNull();
  });

  it('sends a link click in the summary to openLink', () => {
    const question = fromPlugin({
      kind: 'question',
      data: { ...(QUESTION.data as object), summary: '[docs](https://example.com/a)' },
    } as never);
    const { openLink } = show(history([question]));
    fireEvent.click(screen.getByRole('button', { name: 'Summary and detail' }));
    fireEvent.click(screen.getByRole('link', { name: 'docs' }));
    expect(openLink).toHaveBeenCalledWith('https://example.com/a');
  });

  it('shows an answer as the question title, the chosen option label and the notes', () => {
    show(history([QUESTION, ANSWER]));
    const row = rows()[1]!;
    expect(row.textContent).toContain('Merge the branch?');
    expect([...row.querySelectorAll('dt')].map((term) => term.textContent)).toEqual(['Choice', 'Notes']);
    expect([...row.querySelectorAll('dd')].map((value) => value.textContent)).toEqual(['Merge now', 'Ship it']);
  });

  it('takes the option label from the latest question with the same decision id', () => {
    const other = fromPlugin({
      kind: 'question',
      data: { ...(QUESTION.data as object), decisionId: 'other', options: [{ id: 'merge', label: 'Wrong one' }] },
    } as never);
    const again = fromPlugin({
      kind: 'question',
      data: { ...(QUESTION.data as object), options: [{ id: 'merge', label: 'Merge after retry' }] },
    } as never);
    show(history([QUESTION, again, other, ANSWER]));
    expect(rows()[3]!.querySelector('dd')!.textContent).toBe('Merge after retry');
  });

  it.each([
    ['no question before it', [ANSWER]],
    ['a question with no such option', [fromPlugin({ kind: 'question', data: { ...(QUESTION.data as object), options: [] } } as never), ANSWER]],
  ])('shows the choice id as text when the answer has %s', (_name, entries) => {
    show(history(entries));
    expect(rows().at(-1)!.querySelector('dd')!.textContent).toBe('merge');
  });

  it('leaves out the notes pair when the notes are empty', () => {
    show(history([QUESTION, you({ kind: 'answer', data: { ...(ANSWER.data as object), notes: '' } } as never)]));
    expect([...rows()[1]!.querySelectorAll('dt')].map((term) => term.textContent)).toEqual(['Choice']);
  });

  it('shows a you message, plugin log and message, a cancel and the App end with its outcome', () => {
    show(history(ALL));
    const shown = rows();
    expect(shown[1]!.textContent).toContain('Counting files');
    expect(actorOf(shown[4]!)).toBe('You');
    expect(shown[4]!.textContent).toContain('Please retry');
    expect(actorOf(shown[5]!)).toBe(PLUGIN_NAME);
    expect(shown[5]!.textContent).toContain('Retrying');
    expect(shown[6]!.textContent).toContain(CANCEL_TEXT);
    expect(actorOf(shown[7]!)).toBe('App');
    expect(shown[7]!.textContent).toContain('done');
  });
});

describe('dropped entries', () => {
  const notice = () => list().querySelector<HTMLElement>('[data-dropped]');

  it('shows the count directly before the first kept log or message row', () => {
    show(history([START, QUESTION, ANSWER, LOG, PLUGIN_MESSAGE], 12));
    expect(notice()!.textContent).toBe('12 older log entries were dropped');
    expect(droppedText(12)).toBe('12 older log entries were dropped');
    expect(notice()!.nextElementSibling).toBe(rows()[3]);
    expect(list().querySelectorAll('[data-dropped]')).toHaveLength(1);
  });

  it('counts a message as a kept entry too', () => {
    show(history([START, YOU_MESSAGE, LOG], 3));
    expect(notice()!.nextElementSibling).toBe(rows()[1]);
  });

  it('shows the count after the last row when no log or message is kept', () => {
    show(history([START, QUESTION, ANSWER], 4));
    expect(list().lastElementChild).toBe(notice());
    expect(notice()!.previousElementSibling).toBe(rows()[2]);
  });

  it('shows no count when nothing was dropped', () => {
    show(history(ALL, 0));
    expect(notice()).toBeNull();
    expect(screen.queryByText(/older log entries were dropped/)).toBeNull();
  });
});

describe('hostile plugin text', () => {
  it.each([
    ['a log', fromPlugin({ kind: 'log', data: { text: HOSTILE } })],
    ['a message', fromPlugin({ kind: 'message', data: { text: HOSTILE } })],
    ['an end outcome', fromApp({ kind: 'end', data: { outcome: HOSTILE } })],
    [
      'a question title and option',
      fromPlugin({ kind: 'question', data: { ...(QUESTION.data as object), title: HOSTILE, options: [{ id: 'a', label: HOSTILE }] } } as never),
    ],
    ['a start pair', you({ kind: 'start', data: { input: [{ label: HOSTILE, value: HOSTILE }] } })],
    ['an answer', you({ kind: 'answer', data: { decisionId: 'd', title: HOSTILE, choice: HOSTILE, notes: HOSTILE } })],
  ])('renders HTML in %s as text and creates no img', (_name, entry) => {
    const { container } = show(history([entry]));
    expect(rows()[0]!.textContent).toContain(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });

  it('renders HTML in a question summary and detail as Markdown text and creates no img', () => {
    const question = fromPlugin({
      kind: 'question',
      data: { ...(QUESTION.data as object), summary: HOSTILE, detail: `![x](https://example.com/x.png)\n\n${HOSTILE}` },
    } as never);
    const { container } = show(history([question]));
    fireEvent.click(screen.getByRole('button', { name: 'Summary and detail' }));
    expect(screen.getAllByText(HOSTILE)).toHaveLength(2);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('appending', () => {
  it('adds new entries below the old rows and keeps the old row elements', () => {
    const { update } = show(history([START, LOG]));
    const before = rows();
    update(history([START, LOG, QUESTION, ANSWER]));
    const after = rows();
    expect(after).toHaveLength(4);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after.map((row) => row.dataset.kind)).toEqual(['start', 'log', 'question', 'answer']);
  });

  // The store's cap drops log and message entries oldest first, so every
  // later entry moves to a lower index. Each kept row must keep its element
  // and its state. `kept` names the old row positions that stay, in order.
  const LOG_2 = fromPlugin({ kind: 'log', data: { text: 'Second log' } });
  it.each([
    ['no drop, appended entries only', [START, LOG, QUESTION], 0, [START, LOG, QUESTION, LOG_2], 0, [0, 1, 2]],
    ['a log dropped from before the question', [START, LOG, QUESTION], 0, [START, QUESTION, LOG_2], 1, [0, 2]],
    ['a message dropped before a kept log', [START, YOU_MESSAGE, QUESTION, LOG], 0, [START, QUESTION, LOG, LOG_2], 1, [0, 2, 3]],
    ['a second drop on top of an earlier one', [START, LOG, QUESTION, LOG_2], 3, [START, QUESTION, LOG_2, PLUGIN_MESSAGE], 4, [0, 2, 3]],
  ])('keeps kept rows and an expanded question as they were with %s', (_name, oldEntries, oldDropped, newEntries, newDropped, kept) => {
    const { update } = show(history(oldEntries, oldDropped));
    fireEvent.click(screen.getByRole('button', { name: 'Summary and detail' }));
    const before = rows();
    update(history(newEntries, newDropped));
    const after = rows();
    expect(after.map((row) => row.dataset.kind)).toEqual(newEntries.map((entry) => entry.kind));
    kept.forEach((oldIndex, newIndex) => expect(after[newIndex]).toBe(before[oldIndex]));
    expect(screen.getByRole('button', { name: 'Summary and detail' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the old row elements when the dropped notice moves in above a new log row', () => {
    const { update } = show(history([START, QUESTION], 2));
    const before = rows();
    update(history([START, QUESTION, LOG], 2));
    const after = rows();
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(list().querySelector('[data-dropped]')!.nextElementSibling).toBe(after[2]);
  });
});
