// A card's `repo.card` slot, measured in Chromium: it is
// `--plugin-card-slot-height` tall in every state, and no state changes the
// card's height (ADR-0049 clause 9, ADR-0019 clauses 1 to 3, ADR-0062 clause 6).

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenersApi, PluginJobRecord, PluginRunErrorKind, RepoEntry } from '../../../shared/types';
import { PLUGIN_ERROR_TITLES } from '../../plugins/PluginErrorCard';
import { createJobsStore, JobsStoreProvider } from '../../store/jobsStore';
import type { PluginStore } from '../../store/pluginStore';
import { NotesProvider } from '../EntryNote';
import { FetchHelpProvider } from '../FetchHelpDialog';
import { OpenersProvider } from '../OpenActions';
import * as fx from './fixtures';
import {
  CACHED_CARD,
  PLUGIN_A,
  PLUGIN_B,
  PLUGIN_C,
  PluginStoreProvider,
  cardResult,
  decision,
  enabled,
  failed,
  jobRecord,
  jobsWith,
  okStatus,
  pluginStoreWith,
} from './pluginSlotFixtures';
import { RepoCard } from './RepoCard';

afterEach(cleanup);

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

const repo = fx.cleanWithUpstream.id;
const long = (word: string) => `${word} `.repeat(60).trim();
const actions = [
  { label: long('Open the detail page'), target: { page: 'detail' } },
  { label: 'Overview', target: { page: 'overview' } },
  { label: 'Third', target: { page: 'third' } },
];

/** Each state, with the store and the entry that show it. */
const STATES: [string, () => PluginStore, RepoEntry][] = [
  ['empty', () => pluginStoreWith([enabled(PLUGIN_A)]), fx.cleanWithUpstream],
  ['loading', () => pluginStoreWith([enabled(PLUGIN_A)]), fx.loading],
  [
    'data',
    () =>
      pluginStoreWith(
        [enabled(PLUGIN_A), enabled(PLUGIN_B), enabled(PLUGIN_C)],
        [
          cardResult(PLUGIN_A, repo, okStatus(long('Badge'), actions)),
          cardResult(PLUGIN_B, repo, okStatus('Bravo')),
          cardResult(PLUGIN_C, repo, okStatus('Charlie')),
        ],
      ),
    fx.cleanWithUpstream,
  ],
  [
    'error',
    () =>
      pluginStoreWith(
        [enabled(PLUGIN_A), enabled(PLUGIN_B)],
        [
          cardResult(PLUGIN_A, repo, { ...failed('EXIT', long('fatal: exit 1')), stderr: long('trace') }),
          cardResult(PLUGIN_B, repo, okStatus('Bravo')),
        ],
      ),
    fx.cleanWithUpstream,
  ],
  [
    'NEEDS_REVIEW',
    () => {
      const store = pluginStoreWith([enabled(PLUGIN_A)], [cardResult(PLUGIN_A, repo, failed('NEEDS_REVIEW', 'changed'))]);
      store.setContributions([]);
      return store;
    },
    fx.cleanWithUpstream,
  ],
  [
    'cached',
    () =>
      pluginStoreWith(
        [enabled(PLUGIN_A, [CACHED_CARD])],
        [cardResult(PLUGIN_A, repo, okStatus(long('Cached')), { viewId: 'cached', cachedAt: fx.NOW.getTime() - 60_000 })],
      ),
    fx.cleanWithUpstream,
  ],
];

function renderCard(store: PluginStore, entry: RepoEntry, wrap: (card: ReactElement) => ReactElement = (card) => card) {
  render(
    <FetchHelpProvider>
      <OpenersProvider value={openers}>
        <NotesProvider value={{ status: 'ready', texts: new Map(), save: vi.fn() }}>
          {wrap(
            <PluginStoreProvider store={store} openJob={() => {}}>
              <RepoCard entry={entry} now={fx.NOW} />
            </PluginStoreProvider>,
          )}
        </NotesProvider>
      </OpenersProvider>
    </FetchHelpProvider>,
  );
}

function measure(store: PluginStore, entry: RepoEntry) {
  renderCard(store, entry);
  const slot = screen.getByTestId('plugin-card-slot');
  const sizes = { slot: slot.offsetHeight, card: screen.getByTestId('repo-card').offsetHeight };
  cleanup();
  return sizes;
}

/** The jobs that take the slot ahead of the status badges, each with its store state. */
const JOB_STATES: [string, () => ReturnType<typeof jobsWith>][] = [
  [
    'waiting',
    () =>
      jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], {
        'job-1': decision(long('Review the generated diff'), long('Nightly release')),
      }),
  ],
  [
    'failed',
    () =>
      jobsWith([
        jobRecord(PLUGIN_A, 'job-1', repo, {
          state: 'failed',
          actionId: long('ship'),
          history: { entries: [{ actor: 'app', at: 2_000, kind: 'end', data: { outcome: 'failed' } }], dropped: 0 },
          lastOpenedAt: 1_000,
        }),
      ]),
  ],
  ['running', () => jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { actionId: long('ship') })])],
];

/** Renders the `data` state with `jobs` in the jobs store, so the job takes the slot. */
function renderJob(jobs: ReturnType<typeof jobsWith>) {
  const [, data] = STATES.find(([name]) => name === 'data')!;
  const store = createJobsStore(null, jobs);
  renderCard(data(), fx.cleanWithUpstream, (card) => <JobsStoreProvider value={store}>{card}</JobsStoreProvider>);
}

/**
 * Checks that every child of the slot a reader can see lies inside the slot's
 * box, and that all of them share one row: no child starts at or below
 * another's bottom.
 */
function expectOneRow(slot: HTMLElement) {
  const box = slot.getBoundingClientRect();
  const children = [...slot.querySelectorAll('*')]
    .map((child) => child.getBoundingClientRect())
    .filter(({ width, height }) => width > 0 && height > 0);
  for (const child of children) {
    expect(child.top).toBeGreaterThanOrEqual(box.top);
    expect(child.bottom).toBeLessThanOrEqual(box.bottom);
    expect(child.left).toBeGreaterThanOrEqual(box.left);
    expect(child.right).toBeLessThanOrEqual(box.right);
  }
  for (const a of children) for (const b of children) expect(a.top).toBeLessThan(b.bottom);
  return children.length;
}

/** Checks that `element` shows its whole label inside `box`, with nothing cut. */
function expectWhole(element: HTMLElement, box: DOMRect) {
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
  const { left, right, top, bottom } = element.getBoundingClientRect();
  expect(left).toBeGreaterThanOrEqual(box.left);
  expect(right).toBeLessThanOrEqual(box.right);
  expect(top).toBeGreaterThanOrEqual(box.top);
  expect(bottom).toBeLessThanOrEqual(box.bottom);
}

/** Checks that `element` holds its text on one line, cut with an ellipsis. */
function expectCut(element: HTMLElement) {
  expect(element.scrollWidth).toBeGreaterThan(element.clientWidth);
  expect(getComputedStyle(element).textOverflow).toBe('ellipsis');
  expect(getComputedStyle(element).whiteSpace).toBe('nowrap');
}

/** Checks that every button in the slot and the card's Jobs (N) control show in full. */
function expectButtonsWhole(slot: HTMLElement) {
  const box = slot.getBoundingClientRect();
  const buttons = within(slot).getAllByRole('button');
  expect(buttons.some((button) => /^\d+ more$/.test(button.textContent ?? ''))).toBe(true);
  for (const button of buttons) expectWhole(button, box);
  const jobs = screen.getByTestId('repo-jobs');
  expect(jobs.textContent).toMatch(/^Jobs \(\d+\)$/);
  expectWhole(jobs, screen.getByTestId('repo-card').getBoundingClientRect());
}

const slotToken = () =>
  parseFloat(getComputedStyle(screen.getByTestId('plugin-card-slot')).getPropertyValue('height'));

describe('the plugin card slot', () => {
  it('is one row high: its height is --row-height-sm', () => {
    renderCard(pluginStoreWith([enabled(PLUGIN_A)]), fx.cleanWithUpstream);
    const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-height-sm'));
    expect(token).toBeGreaterThan(0);
    expect(slotToken()).toBe(token);
    expect(screen.getByTestId('plugin-card-slot').offsetHeight).toBe(token);
  });

  it.each(STATES)('keeps the slot and the card at the same height in the %s state', (name, store, entry) => {
    const expected = measure(pluginStoreWith([enabled(PLUGIN_A)]), fx.cleanWithUpstream);
    renderCard(store(), entry);
    const slot = screen.getByTestId('plugin-card-slot');
    // Each state shows what its name says, so the heights compare real states.
    const shown = {
      empty: () => slot.textContent === '',
      loading: () => within(slot).queryByRole('status', { name: 'Loading plugin' }) !== null,
      data: () => within(slot).queryByRole('button', { name: '2 more' }) !== null,
      error: () => slot.querySelector('[data-kind="EXIT"]') !== null,
      NEEDS_REVIEW: () => slot.querySelector('[data-kind="NEEDS_REVIEW"]') !== null,
      cached: () => within(slot).queryByTestId('plugin-card-age') !== null,
    }[name];
    expect(shown?.()).toBe(true);
    cleanup();
    expect(measure(store(), entry)).toEqual(expected);
  });

  it.each(STATES)('draws everything in the %s state inside the slot box, unclipped', (_name, store, entry) => {
    renderCard(store(), entry);
    const slot = screen.getByTestId('plugin-card-slot').getBoundingClientRect();
    for (const child of screen.getByTestId('plugin-card-slot').querySelectorAll('*')) {
      const box = child.getBoundingClientRect();
      if (box.height === 0) continue;
      expect(box.top).toBeGreaterThanOrEqual(slot.top);
      expect(box.bottom).toBeLessThanOrEqual(slot.bottom);
    }
  });

  it.each(STATES)('draws everything in the %s state on one row inside the slot box', (name, store, entry) => {
    renderCard(store(), entry);
    const drawn = expectOneRow(screen.getByTestId('plugin-card-slot'));
    // Every state has at least the slot's inner box, and all but empty draw more inside it.
    expect(drawn).toBeGreaterThan(name === 'empty' ? 0 : 1);
  });

  it.each(JOB_STATES)('draws everything with a %s job on one row inside the slot box', (kind, jobs) => {
    renderJob(jobs());
    const slot = screen.getByTestId('plugin-card-slot');
    expect(slot.getAttribute('data-slot-kind')).toBe(kind);
    expect(expectOneRow(slot)).toBeGreaterThan(0);
  });

  it('leaves no more space below a one-line badge than above it', () => {
    renderCard(pluginStoreWith([enabled(PLUGIN_A)], [cardResult(PLUGIN_A, repo, okStatus('Bravo'))]), fx.cleanWithUpstream);
    const slot = screen.getByTestId('plugin-card-slot');
    const box = slot.getBoundingClientRect();
    const badge = (slot.querySelector('[data-tone]') as HTMLElement).getBoundingClientRect();
    expect(badge.height).toBeGreaterThan(0);
    expect(box.bottom - badge.bottom).toBeLessThanOrEqual(badge.top - box.top);
  });

  it('cuts a long badge beside version 1 buttons, and keeps every button, N more and Jobs (N) whole', () => {
    const buttons = [
      { label: 'Open', target: { page: 'detail' } },
      { label: 'Overview', target: { page: 'overview' } },
    ];
    renderCard(
      pluginStoreWith(
        [enabled(PLUGIN_A), enabled(PLUGIN_B)],
        [cardResult(PLUGIN_A, repo, okStatus(long('Badge'), buttons, 1)), cardResult(PLUGIN_B, repo, okStatus('Bravo'))],
      ),
      fx.cleanWithUpstream,
    );
    const slot = screen.getByTestId('plugin-card-slot');
    expectCut(within(slot).getByTitle(long('Badge')));
    expect(within(slot).getByRole('button', { name: 'Open' })).toBeTruthy();
    expect(within(slot).getByRole('button', { name: 'Overview' })).toBeTruthy();
    expectButtonsWhole(slot);
  });

  it.each(JOB_STATES)('cuts a long %s job line, and keeps its button, N more and Jobs (N) whole', (kind, jobs) => {
    renderJob(jobs());
    const slot = screen.getByTestId('plugin-card-slot');
    const row = within(slot).getByTestId(`${kind}-job`);
    const text = kind === 'running' ? within(row).getByTitle(long('ship')) : (row.querySelector('[data-tone]') as HTMLElement);
    expectCut(text);
    expect(within(row).getByRole('button', { name: new RegExp(`^${{ waiting: 'Answer', failed: 'Open', running: 'Watch' }[kind]} `) })).toBeTruthy();
    expectButtonsWhole(slot);
  });

  // Every kind, because each has its own fixed title and the longest must still fit whole.
  it.each(Object.entries(PLUGIN_ERROR_TITLES) as [PluginRunErrorKind, string][])(
    'cuts a long %s error message on the error card row, and keeps its title, N more and Jobs (N) whole',
    (kind, title) => {
      renderCard(
        pluginStoreWith(
          [enabled(PLUGIN_A), enabled(PLUGIN_B)],
          [cardResult(PLUGIN_A, repo, failed(kind, long('fatal: exit 1'))), cardResult(PLUGIN_B, repo, okStatus('Bravo'))],
        ),
        fx.cleanWithUpstream,
      );
      const slot = screen.getByTestId('plugin-card-slot');
      const card = slot.querySelector(`[data-kind="${kind}"]`) as HTMLElement;
      // NEEDS_REVIEW shows the app's own short message in place of the plugin's, so it has nothing to cut.
      const message = card.querySelector('p[title]') as HTMLElement;
      if (kind === 'NEEDS_REVIEW') expect(getComputedStyle(message).whiteSpace).toBe('nowrap');
      else {
        expect(message.title).toBe(long('fatal: exit 1'));
        expectCut(message);
      }
      expectWhole(within(slot).getByText(title), slot.getBoundingClientRect());
      expectButtonsWhole(slot);
    },
  );

  it('cuts a long badge, action and error message on one line with an ellipsis', () => {
    const [, data] = STATES.find(([name]) => name === 'data')!;
    renderCard(data(), fx.cleanWithUpstream);
    const slot = screen.getByTestId('plugin-card-slot');
    const badge = within(slot).getByTitle(long('Badge'));
    expect(badge.scrollWidth).toBeGreaterThan(badge.clientWidth);
    expect(getComputedStyle(badge).textOverflow).toBe('ellipsis');
    const action = within(slot).getByTitle(actions[0]!.label);
    expect(getComputedStyle(action).textOverflow).toBe('ellipsis');
    cleanup();

    const [, error] = STATES.find(([name]) => name === 'error')!;
    renderCard(error(), fx.cleanWithUpstream);
    const message = screen.getByTitle(long('fatal: exit 1'));
    expect(message.scrollWidth).toBeGreaterThan(message.clientWidth);
    expect(getComputedStyle(message).textOverflow).toBe('ellipsis');
  });

  it('keeps the slot and the card at the same height with a waiting job ahead of the status badges', () => {
    const [, data] = STATES.find(([name]) => name === 'data')!;
    const expected = measure(data(), fx.cleanWithUpstream);
    const jobs = jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], {
      'job-1': decision(long('Review the generated diff'), long('Nightly release')),
    });
    const store = createJobsStore(null, jobs);
    const renderWaiting = () =>
      renderCard(data(), fx.cleanWithUpstream, (card) => <JobsStoreProvider value={store}>{card}</JobsStoreProvider>);

    renderWaiting();
    const slot = screen.getByTestId('plugin-card-slot');
    const badge = within(slot).getByTestId('waiting-job').querySelector('[data-tone]') as HTMLElement;
    expect(badge.textContent).toBe(`ship waits at ${long('Review the generated diff')}`);
    expect(badge.scrollWidth).toBeGreaterThan(badge.clientWidth);
    expect(getComputedStyle(badge).textOverflow).toBe('ellipsis');
    expect(within(slot).getByRole('button', { name: '3 more' })).toBeTruthy();
    const sizes = { slot: slot.offsetHeight, card: screen.getByTestId('repo-card').offsetHeight };
    expect(sizes).toEqual(expected);
    const box = slot.getBoundingClientRect();
    for (const child of slot.querySelectorAll('*')) {
      const { top, bottom, height } = child.getBoundingClientRect();
      if (height === 0) continue;
      expect(top).toBeGreaterThanOrEqual(box.top);
      expect(bottom).toBeLessThanOrEqual(box.bottom);
    }
  });

  it.each<[string, PluginJobRecord]>([
    ['failed', jobRecord(PLUGIN_A, 'job-1', repo, {
      state: 'failed',
      actionId: long('ship'),
      history: { entries: [{ actor: 'app', at: 2_000, kind: 'end', data: { outcome: 'failed' } }], dropped: 0 },
      lastOpenedAt: 1_000,
    })],
    ['running', jobRecord(PLUGIN_A, 'job-1', repo, { actionId: long('ship') })],
  ])('keeps the slot and the card at the same height with a %s job ahead of the status badges', (kind, record) => {
    const [, data] = STATES.find(([name]) => name === 'data')!;
    const expected = measure(data(), fx.cleanWithUpstream);
    const store = createJobsStore(null, jobsWith([record]));
    renderCard(data(), fx.cleanWithUpstream, (card) => <JobsStoreProvider value={store}>{card}</JobsStoreProvider>);
    const slot = screen.getByTestId('plugin-card-slot');
    expect(slot.getAttribute('data-slot-kind')).toBe(kind);
    // The action is no longer declared, so its long id names the job, cut with an ellipsis.
    const label = within(slot).getByTitle(long('ship'));
    expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
    expect(getComputedStyle(label).textOverflow).toBe('ellipsis');
    expect({ slot: slot.offsetHeight, card: screen.getByTestId('repo-card').offsetHeight }).toEqual(expected);
    const box = slot.getBoundingClientRect();
    for (const child of slot.querySelectorAll('*')) {
      const { top, bottom, height } = child.getBoundingClientRect();
      if (height === 0) continue;
      expect(top).toBeGreaterThanOrEqual(box.top);
      expect(bottom).toBeLessThanOrEqual(box.bottom);
    }
  });

  it('opens the "N more" dialog outside the card, so the card keeps its height', async () => {
    const [, store] = STATES.find(([name]) => name === 'data')!;
    renderCard(store(), fx.cleanWithUpstream);
    const card = screen.getByTestId('repo-card');
    const before = card.offsetHeight;
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: '2 more' })));
    const dialog = screen.getByRole('dialog');
    expect(card.contains(dialog)).toBe(false);
    expect(card.offsetHeight).toBe(before);
  });
});
