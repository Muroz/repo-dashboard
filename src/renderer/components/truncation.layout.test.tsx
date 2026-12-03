// ADR-0019 clauses 2 and 4, measured in Chromium: long repo text cuts on one
// line with the full text in `title`, and Refresh keeps its box when busy.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostCountsMessage, OpenersApi, RepoEntry } from '../../shared/types';
import type { NotesState } from '../hooks/useNotes';
import { CommitList } from './CommitListDisclosure';
import { NotesProvider } from './EntryNote';
import { FetchHelpProvider } from './FetchHelpDialog';
import { OpenersProvider } from './OpenActions';
import { RefreshButton } from './RefreshButton';
import * as fx from './repoCard/fixtures';
import { HostCountsProvider, RepoCard } from './repoCard/RepoCard';
import { FastForwardProvider, FILTERS_NOTE } from './UpdateButton';

afterEach(cleanup);

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

const long = (prefix: string) => `${prefix}${'long-'.repeat(60)}end`;

const path = `${fx.HOME}/Coding/${long('repo-')}`;
const worktreePath = `${fx.HOME}/Coding/${long('wt-')}`;
const upstreamName = `origin/${long('upstream-')}`;
const updateError = long('fast-forward failed: ');
const entry: RepoEntry = {
  ...fx.cleanWithUpstream,
  id: path,
  name: long('name-'),
  path,
  displayPath: `~${path.slice(fx.HOME.length)}`,
  details: {
    ...fx.cleanWithUpstream.details!,
    head: { kind: 'branch', name: long('branch-') },
    // Only behind, so the Update button shows.
    upstream: { name: upstreamName, ahead: 0, behind: 1 },
    fetchError: long('git fetch failed: '),
    lastCommit: { subject: long('subject-'), author: long('author-'), date: '2026-11-26T12:00:00Z' },
    remoteUrl: `https://example.com/${long('remote-')}.git`,
    worktrees: [{ path: worktreePath, branch: long('wt-branch-'), prunable: false, missing: false }],
  },
  worktreeSummaries: new Map([
    [
      worktreePath,
      {
        summary: {
          head: { kind: 'branch', name: long('wt-branch-') },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
        },
      },
    ],
  ]),
};
const details = entry.details!;
const noteLine = long('note-');

const notes: NotesState = {
  status: 'ready',
  texts: new Map([[path, `${noteLine}\nsecond line`]]),
  save: vi.fn(async () => ({ ok: true as const, note: null })),
};

const fastForward = {
  api: { fastForward: vi.fn(async () => ({ ok: false as const, code: 'FAILED' as const, message: updateError })) },
  enabled: true,
  onUpdated: vi.fn(),
};

function renderCard(shown: RepoEntry = entry) {
  render(
    <FetchHelpProvider>
      <OpenersProvider value={openers}>
        <NotesProvider value={notes}>
          <FastForwardProvider value={fastForward}>
            <RepoCard entry={shown} now={fx.NOW} />
          </FastForwardProvider>
        </NotesProvider>
      </OpenersProvider>
    </FetchHelpProvider>,
  );
  const card = screen.getByTestId('repo-card');
  // Open the worktree section, so the worktree path renders.
  fireEvent.click(within(card).getByTestId('worktrees-toggle'));
  return card;
}

const rowHeight = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-height-sm'));

/** Asserts that `element` cuts `fullText` on one line and holds it in `title`. */
function expectTruncated(element: HTMLElement, fullText: string) {
  expect(element.title).toBe(fullText);
  const style = getComputedStyle(element);
  expect(style.whiteSpace).toBe('nowrap');
  expect(style.overflow).toBe('hidden');
  expect(style.textOverflow).toBe('ellipsis');
  // It is actually cut, not just styled to be, and stays one row.
  expect(element.scrollWidth).toBeGreaterThan(element.clientWidth);
  expect(element.getBoundingClientRect().height).toBeLessThanOrEqual(rowHeight());
}

const byTestId = (testId: string) => (card: HTMLElement) => within(card).getByTestId(testId);

describe('one-line truncation (ADR-0019 clause 2)', () => {
  it.each<[string, (card: HTMLElement) => HTMLElement | Promise<HTMLElement>, string, RepoEntry?]>([
    ['repo name', byTestId('repo-name'), entry.name],
    ['repo path', byTestId('repo-path'), entry.displayPath],
    ['branch name', byTestId('branch'), long('branch-')],
    ['upstream name', (card) => within(within(card).getByTestId('upstream')).getByText(upstreamName), upstreamName],
    ['fetch error', byTestId('fetch-error'), details.fetchError!],
    ['commit subject', byTestId('commit-subject'), long('subject-')],
    ['commit author', byTestId('commit-author'), long('author-')],
    ['remote URL', (card) => within(within(card).getByTestId('remote')).getByText(details.remoteUrl!), details.remoteUrl!],
    ['worktree path', byTestId('worktree-path'), worktreePath],
    ['worktree branch', byTestId('worktree-branch'), long('wt-branch-')],
    [
      'update error',
      async (card) => {
        fireEvent.click(within(card).getByTestId('update-button'));
        fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
        return within(card).findByTestId('update-error');
      },
      updateError,
    ],
    [
      'filter-driver note',
      byTestId('update-filters'),
      FILTERS_NOTE,
      { ...entry, details: { ...details, definesFilters: true } },
    ],
  ])('cuts the %s and puts the full text in title', async (_name, find, text, shown) => {
    const card = renderCard(shown);
    expectTruncated(await find(card), text);
  });

  it.each([
    ['subject', 'listed-commit-subject', long('subject-')],
    ['author', 'listed-commit-author', long('author-')],
  ])('cuts a listed commit %s and puts the full text in title', (_name, testId, text) => {
    const commit = { shortHash: 'abc1234', subject: long('subject-'), author: long('author-'), date: '2026-11-20T00:00:00Z' };
    render(<CommitList label="Commits" commits={[commit]} more={0} now={fx.NOW} />);
    expectTruncated(screen.getByTestId(testId), text);
  });

  it('cuts the note preview and puts the full first line in title', () => {
    const card = renderCard();
    const preview = within(card).getByTestId('note-preview');
    expect(preview.title).toBe(noteLine);
    const text = preview.lastElementChild as HTMLElement;
    const style = getComputedStyle(text);
    expect([style.whiteSpace, style.overflow, style.textOverflow]).toEqual(['nowrap', 'hidden', 'ellipsis']);
    // `notePreview` already caps the text at 80 characters, so at this width it fits.
  });

  it('keeps the note preview one row tall', () => {
    const card = renderCard();
    expect(within(card).getByTestId('note-preview').getBoundingClientRect().height).toBeLessThanOrEqual(rowHeight());
  });
});

describe('the web page link on the remote line (ADR-0019 clauses 2 and 5)', () => {
  it('stays whole and inside the row next to a long remote URL', () => {
    const card = renderCard();
    const link = within(card).getByTestId('web-page-link');
    const row = within(card).getByTestId('remote').parentElement!;
    const box = link.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    expect(rowBox.height).toBe(rowHeight());
    expect(box.height).toBeLessThanOrEqual(rowHeight());
    expect(link.scrollWidth).toBeLessThanOrEqual(link.clientWidth);
    expect(box.right).toBeLessThanOrEqual(rowBox.right + 0.5);
  });

  it('keeps the upstream row one row high when the link is out of date', async () => {
    const card = renderCard();
    const height = card.getBoundingClientRect().height;
    fireEvent.click(within(card).getByTestId('web-page-link'));
    const error = await within(card).findByTestId('web-page-error');
    expect(error.clientWidth).toBeGreaterThan(0);
    expect(within(card).getByTestId('upstream-row').getBoundingClientRect().height).toBe(rowHeight());
    expect(card.getBoundingClientRect().height).toBe(height);
  });
});

describe('the issue and pull request count slot (ADR-0043 clause 8)', () => {
  function measure(result: HostCountsMessage['result'] | undefined) {
    const message = { scanId: 1, realpath: path, remoteUrl: details.normalizedRemoteUrl };
    render(
      <FetchHelpProvider>
        <OpenersProvider value={openers}>
          <NotesProvider value={notes}>
            <HostCountsProvider value={new Map(result === undefined ? [] : [[path, { ...message, result }]])}>
              {/* Narrower than the longest counts, so they have to cut. */}
              <div style={{ width: 200 }}>
                <RepoCard entry={entry} now={fx.NOW} />
              </div>
            </HostCountsProvider>
          </NotesProvider>
        </OpenersProvider>
      </FetchHelpProvider>,
    );
    const slot = screen.getByTestId('host-counts');
    const buttons = within(slot).queryAllByRole('button');
    const cut = buttons.filter((button) => button.scrollWidth > button.clientWidth).map((button) => button.title);
    const inside = buttons.every((button) => button.offsetHeight <= slot.offsetHeight);
    const heights = [slot.getBoundingClientRect().height, screen.getByTestId('repo-card').getBoundingClientRect().height];
    cleanup();
    return { heights, cut, inside };
  }

  it('takes its height from --size-host-counts, whatever it holds', () => {
    const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-host-counts'));
    const empty = measure(undefined);
    expect(empty.heights[0]).toBe(token);
    expect(measure({ kind: 'UNSUPPORTED' }).heights).toEqual(empty.heights);
    expect(measure({ kind: 'UNAVAILABLE' }).heights).toEqual(empty.heights);
    expect(measure({ kind: 'OK', issues: 1, pulls: 2 }).heights).toEqual(empty.heights);

    const huge = Number.MAX_SAFE_INTEGER;
    const longest = measure({ kind: 'OK', issues: huge, pulls: huge });
    expect(longest).toEqual({ heights: empty.heights, cut: [`Issues ${huge}`, `Pull requests ${huge}`], inside: true });
  });
});

describe('closed Disclosure rows (ADR-0019 clauses 2 and 5)', () => {
  const diverged: RepoEntry = { ...entry, details: { ...details, upstream: { name: upstreamName, ahead: 3, behind: 2 } } };
  const upstreamText = (card: HTMLElement) => within(within(card).getByTestId('upstream')).getByText(upstreamName);

  // The upstream row holds its Disclosure triggers next to long text, and the
  // note bar holds only long text. Closed, each stays exactly one row high, and
  // the long text cuts rather than wraps.
  it.each<[string, RepoEntry, string, string[], ((card: HTMLElement) => HTMLElement)[]]>([
    [
      'upstream row, ahead and behind',
      diverged,
      'upstream-row',
      ['ahead-commits-button', 'behind-commits-button'],
      [upstreamText, byTestId('fetch-error')],
    ],
    ['upstream row, behind only', entry, 'upstream-row', ['behind-commits-button', 'update-button'], [upstreamText, byTestId('fetch-error')]],
    ['note bar', entry, 'note-bar', [], [byTestId('note-preview')]],
  ])('keeps the closed %s one row high', (_name, shown, rowId, triggers, texts) => {
    const card = renderCard(shown);
    const row = within(card).getByTestId(rowId);
    for (const trigger of triggers) expect(row.contains(within(card).getByTestId(trigger))).toBe(true);
    expect(row.getBoundingClientRect().height).toBe(rowHeight());
    for (const find of texts) {
      const text = find(card);
      expect(row.contains(text)).toBe(true);
      expect(text.getBoundingClientRect().height).toBeLessThanOrEqual(rowHeight());
    }
  });

  it.each([upstreamText, byTestId('fetch-error')])('cuts the long text in the diverged upstream row (%#)', (find) => {
    const text = find(renderCard(diverged));
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
  });

  it.each<[string, RepoEntry]>([
    ['diverged', diverged],
    ['behind-only', entry],
  ])('cuts a long fetch error before its help link in the %s upstream row', (_name, shown) => {
    const card = renderCard(shown);
    const link = within(card).getByTestId('fetch-help-link').getBoundingClientRect();
    const box = within(card).getByTestId('fetch-error-box').getBoundingClientRect();
    expect(within(card).getByTestId('fetch-error').clientWidth).toBeGreaterThan(0);
    expect(link.right).toBeLessThanOrEqual(box.right + 0.5);
    expect(link.right).toBeLessThanOrEqual(within(card).getByTestId('behind-commits-button').getBoundingClientRect().left);
  });
});

describe('RefreshButton (ADR-0019 clause 4)', () => {
  function measure(scanning: boolean) {
    render(<RefreshButton scanning={scanning} onRefresh={() => {}} />);
    const button = screen.getByRole('button');
    const icon = screen.getByTestId('refresh-icon');
    const result = {
      width: button.offsetWidth,
      height: button.offsetHeight,
      text: button.textContent,
      busy: button.getAttribute('aria-busy'),
      icon: [icon.offsetLeft, icon.offsetTop, icon.offsetWidth, icon.offsetHeight],
      spinner: screen.queryByRole('progressbar', { name: 'Scanning' }) === icon,
    };
    cleanup();
    return result;
  }

  it('keeps its width from --size-refresh-width, its text and its icon box when busy', () => {
    const idle = measure(false);
    const busy = measure(true);
    const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-refresh-width'));

    expect(idle.width).toBe(token);
    expect(busy.width).toBe(idle.width);
    expect(busy.height).toBe(idle.height);
    expect(idle.text).toBe('Refresh');
    expect(busy.text).toBe('Refresh');
    expect(idle.busy).toBe('false');
    expect(busy.busy).toBe('true');
    // The spinner takes the icon's place and size.
    expect(idle.spinner).toBe(false);
    expect(busy.spinner).toBe(true);
    expect(busy.icon).toEqual(idle.icon);
    expect(idle.icon[2]).toBeGreaterThan(0);
  });
});
