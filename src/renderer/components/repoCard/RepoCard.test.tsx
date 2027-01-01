// @vitest-environment jsdom

import '../../notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  GroupChangeResult,
  GroupList,
  GroupResult,
  GroupsApi,
  HostCountsMessage,
  OpenersApi,
  OpenRepoPageResult,
  PluginJobsApi,
  RepoEntry,
  RepoPageApi,
} from '../../../shared/types';
import { useGroups } from '../../hooks/useGroups';
import { slotLinkClassName, type PluginCardContextValue } from '../../plugins/PluginCardSlot';
import { PLUGIN_ERROR_TITLES } from '../../plugins/PluginErrorCard';
import { createJobsStore, JobsStoreProvider, type JobsState } from '../../store/jobsStore';
import type { PluginStore } from '../../store/pluginStore';
import type { NotesState } from '../../hooks/useNotes';
import { UPSTREAM_COLORS } from '../../repo/upstreamColors';
import { UNGROUPED_ID } from '../../selectors/repoList';
import { NotesProvider } from '../EntryNote';
import { FetchHelpProvider } from '../FetchHelpDialog';
import { GroupsProvider } from '../GroupsProvider';
import { OpenersProvider } from '../OpenActions';
import { chooseOpenOption, chooseOption, openSelect } from '../selectTesting';
import { FastForwardProvider } from '../UpdateButton';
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
  type PageResult,
} from './pluginSlotFixtures';
import { HostCountsProvider, RepoCard, RepoPageProvider } from './RepoCard';
import { RepoPageNavProvider, type OpenRepoPage } from './repoPageNav';

const bridgeGetter = vi.fn(() => {
  throw new Error('RepoCard must not touch the IPC bridge');
});

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

beforeEach(() => {
  bridgeGetter.mockClear();
  Object.defineProperty(window, 'repoDashboard', { configurable: true, get: bridgeGetter });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'repoDashboard');
});

const notes: NotesState = {
  status: 'ready',
  texts: new Map([[fx.cleanWithUpstream.id, 'Release on Friday\nthen tag it']]),
  save: vi.fn(async () => ({ ok: true as const, note: null })),
};

const renderWithOpeners = (ui: ReactElement) =>
  render(
    <FetchHelpProvider>
      <OpenersProvider value={openers}>
        <NotesProvider value={notes}>{ui}</NotesProvider>
      </OpenersProvider>
    </FetchHelpProvider>,
  );

function renderCard(entry: RepoEntry) {
  renderWithOpeners(<RepoCard entry={entry} now={fx.NOW} />);
  return screen.getByTestId('repo-card');
}

/** Opens the card's worktree section, which starts closed. */
function openWorktrees(card: HTMLElement) {
  fireEvent.click(within(card).getByTestId('worktrees-toggle'));
  return card;
}

const text = (card: HTMLElement, testId: string) => within(card).getByTestId(testId).textContent;

/**
 * The values of the element's inline style properties, trimmed, lower-cased
 * and sorted. StyleX puts dynamic colours in inline CSS variables, so these
 * are the colours the element paints with; jsdom can't resolve computed
 * styles from StyleX classes. An element with no dynamic colour returns `[]`.
 */
function paintedColors(element: HTMLElement): string[] {
  const values: string[] = [];
  for (let i = 0; i < element.style.length; i += 1) {
    values.push(element.style.getPropertyValue(element.style.item(i)).trim().toLowerCase());
  }
  return values.sort();
}

describe('RepoCard', () => {
  it('renders every fixture without touching the IPC bridge', () => {
    for (const entry of Object.values(fx).filter((value): value is RepoEntry => typeof value === 'object' && 'id' in value)) {
      renderWithOpeners(<RepoCard entry={entry} now={fx.NOW} />);
    }
    expect(screen.getAllByTestId('repo-card').length).toBeGreaterThanOrEqual(12);
    expect(bridgeGetter).not.toHaveBeenCalled();
    expect(openers.openInVSCode).not.toHaveBeenCalled();
    expect(openers.revealInFinder).not.toHaveBeenCalled();
    expect(openers.openTerminal).not.toHaveBeenCalled();
    expect(notes.save).not.toHaveBeenCalled();
  });

  it('shows a failed fetch on the card next to the details that still loaded', () => {
    const card = renderCard(fx.fetchFailed);
    expect(text(card, 'fetch-error')).toBe(fx.fetchFailed.details!.fetchError);
    expect(text(card, 'branch')).toBe('main');
    expect(text(card, 'behind')).toBe('1 behind');
  });

  describe('an ssh key fetch failure (ADR-0037)', () => {
    const MESSAGE = "SSH couldn't use your key for this remote. Adding the key to ssh-agent fixes this.";

    it("shows the fixed message, with git's lines only in a closed Details disclosure", () => {
      const card = renderCard(fx.fetchSshKey);
      expect(text(card, 'fetch-error')).toBe(MESSAGE);
      expect(text(card, 'branch')).toBe('main');

      const trigger = within(card).getByTestId('fetch-error-details-button');
      const region = within(card).getByTestId('fetch-error-details');
      expect(trigger.textContent).toBe('Details');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(region.hasAttribute('data-open')).toBe(false);
      expect(region.hasAttribute('inert')).toBe(true);

      // git's lines sit only inside the closed region.
      const outside = card.cloneNode(true) as HTMLElement;
      outside.querySelector('[data-testid="fetch-error-details"]')!.remove();
      expect(outside.textContent).not.toContain('fatal: Could not read from remote repository');
      expect(outside.textContent).not.toContain('Permission denied');
    });

    it('shows each line as one text node when opened', () => {
      const card = renderCard(fx.fetchSshKey);
      fireEvent.click(within(card).getByTestId('fetch-error-details-button'));

      const region = within(card).getByTestId('fetch-error-details');
      expect(region.hasAttribute('data-open')).toBe(true);
      expect(within(region).getAllByTestId('fetch-error-line').map((line) => line.textContent)).toEqual(
        fx.fetchSshKey.details!.fetchSshKeyFailure!.stderrLines,
      );
    });

    it('shows markup and Markdown in a line as literal text', () => {
      const line = 'git@host: Permission denied (publickey). <b>x</b> **y**';
      const card = renderCard({
        ...fx.fetchSshKey,
        details: { ...fx.fetchSshKey.details!, fetchSshKeyFailure: { kind: 'SSH_KEY', stderrLines: [line] } },
      });
      fireEvent.click(within(card).getByTestId('fetch-error-details-button'));

      const shown = within(card).getByTestId('fetch-error-line');
      expect(shown.textContent).toBe(line);
      expect([...shown.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
      expect(card.querySelector('b')).toBeNull();
      expect(card.querySelector('strong')).toBeNull();
    });

    it('shows no Details disclosure for any other fetch failure', () => {
      const card = renderCard(fx.fetchFailed);
      expect(within(card).queryByTestId('fetch-error-details-button')).toBeNull();
      expect(within(card).queryByTestId('fetch-error-details')).toBeNull();
    });
  });

  describe('the help link on a fetch failure (ADR-0039)', () => {
    const withFetchError = (fetchError: string): RepoEntry => ({
      ...fx.fetchFailed,
      details: { ...fx.fetchFailed.details!, fetchError },
    });

    it.each<[string, RepoEntry, string]>([
      [
        'SSH_KEY',
        fx.fetchSshKey,
        "SSH couldn't use your key for this remote. Adding the key to ssh-agent fixes this.",
      ],
      ...(
        [
          ['HTTPS auth failure', "git fetch failed: fatal: Authentication failed for 'https://github.com/bob/app.git/'"],
          ['timeout', 'git fetch was stopped after 20 seconds'],
          ['other fetch error', "git fetch failed: fatal: unable to access 'https://github.com/bob/app.git/'"],
          [
            'git fetch skipped: refusal',
            "git fetch skipped: the repo's config sets http.sslverify, which can change how git connects",
          ],
        ] as const
      ).map(([kind, message]): [string, RepoEntry, string] => [kind, withFetchError(message), message]),
    ])('shows one link after the unchanged message: %s', (_kind, entry, message) => {
      const card = renderCard(entry);
      const link = within(card).getByTestId('fetch-help-link');
      const error = within(card).getByTestId('fetch-error');
      expect(error.textContent).toBe(message);
      expect([...within(card).getByTestId('fetch-error-box').children]).toEqual([error, link]);
    });

    it("puts the link before the SSH_KEY failure's Details disclosure", () => {
      const card = renderCard(fx.fetchSshKey);
      const link = within(card).getByTestId('fetch-help-link');
      const disclosure = within(card).getByTestId('fetch-error-details-button');
      expect(link.compareDocumentPosition(disclosure) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    });

    it('shows hostile stderr as text only, next to one link that opens the help', () => {
      const message =
        'git fetch failed: fatal: How to set up git access <a href="https://evil">x</a> Permission denied (publickey)';
      const card = renderCard(withFetchError(message));
      const error = within(card).getByTestId('fetch-error');
      expect(error.textContent).toBe(message);
      expect([...error.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
      expect(card.querySelector('a[href="https://evil"]')).toBeNull();

      fireEvent.click(within(card).getByTestId('fetch-help-link'));
      expect(screen.getByRole('dialog', { name: 'Set up git access before Fetch on refresh' })).toBeTruthy();
    });

    it.each<[string, RepoEntry]>([
      ['a read-only git error', fx.failed],
      ['a read-only git error after a scan whose fetch failed', { ...fx.failed, details: fx.fetchFailed.details! }],
      ['a successful fetch', fx.cleanWithUpstream],
    ])('shows no link for %s', (_name, entry) => {
      expect(within(renderCard(entry)).queryByTestId('fetch-help-link')).toBeNull();
    });

    it('shows no link for a fast-forward error', async () => {
      const fastForward = {
        api: { fastForward: vi.fn(async () => ({ ok: false as const, code: 'FAILED' as const, message: 'merge failed' })) },
        enabled: true,
        onUpdated: vi.fn(),
      };
      renderWithOpeners(
        <FastForwardProvider value={fastForward}>
          <RepoCard entry={fx.behindOnly} now={fx.NOW} />
        </FastForwardProvider>,
      );
      fireEvent.click(screen.getByTestId('update-button'));
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
      expect((await screen.findByTestId('update-error')).textContent).toBe('merge failed');
      expect(screen.queryByTestId('fetch-help-link')).toBeNull();
    });
  });

  it('shows no fetch error when the scan did not fetch or the fetch worked', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(within(card).queryByTestId('fetch-error')).toBeNull();
  });

  it('shows the note preview for the entry with a note, found by its realpath id', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(text(card, 'note-preview')).toBe('Release on Friday');
    cleanup();
    expect(within(renderCard(fx.noTypes)).queryByTestId('note-preview')).toBeNull();
  });

  it('shows the folder name and the path with home as ~', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(text(card, 'repo-name')).toBe('clean');
    expect(text(card, 'repo-path')).toBe('~/Coding/clean');
  });

  it('shows a path outside home in full', () => {
    expect(text(renderCard(fx.noTypes), 'repo-path')).toBe('/srv/code/no-types');
  });

  it('shows one badge per type', () => {
    const card = renderCard(fx.severalTypes);
    const badges = within(card).getAllByTestId('type-badge').map((badge) => badge.textContent);
    expect(badges).toEqual(['Node', 'Rust', 'Python', 'Go']);
  });

  it('labels the .NET and Kotlin badges and paints each with its own tokens', () => {
    const card = renderCard(fx.dotnetAndKotlin);
    const badges = within(card).getAllByTestId('type-badge');
    expect(badges.map((badge) => badge.textContent)).toEqual(['.NET', 'Kotlin']);
    expect(paintedColors(badges[0]!)).toEqual(['var(--color-badge-dotnet-bg)', 'var(--color-badge-dotnet-fg)']);
    expect(paintedColors(badges[1]!)).toEqual(['var(--color-badge-kotlin-bg)', 'var(--color-badge-kotlin-fg)']);
  });

  it('shows no badge row when the repo has no types', () => {
    expect(within(renderCard(fx.noTypes)).queryByTestId('type-badges')).toBeNull();
  });

  it('shows the branch name', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(text(card, 'branch')).toBe('main');
    expect(within(card).queryByTestId('detached')).toBeNull();
  });

  it('shows Detached and the short hash for a detached HEAD', () => {
    const card = renderCard(fx.detached);
    expect(text(card, 'detached')).toBe('Detached abc1234');
    expect(within(card).queryByTestId('branch')).toBeNull();
  });

  it('shows staged, modified and untracked counts separately', () => {
    const card = renderCard(fx.dirty);
    expect(text(card, 'staged')).toBe('3 staged');
    expect(text(card, 'modified')).toBe('0 modified');
    expect(text(card, 'untracked')).toBe('5 untracked');
    expect(within(card).queryByTestId('clean')).toBeNull();
  });

  it.each([
    ['stagedOnly', fx.stagedOnly, ['1 staged', '0 modified', '0 untracked']],
    ['modifiedOnly', fx.modifiedOnly, ['0 staged', '2 modified', '0 untracked']],
    ['untrackedOnly', fx.untrackedOnly, ['0 staged', '0 modified', '4 untracked']],
  ] as const)('shows counts and no Clean when only one count is non-zero: %s', (_name, entry, expected) => {
    const card = renderCard(entry);
    expect(['staged', 'modified', 'untracked'].map((id) => text(card, id))).toEqual(expected);
    expect(within(card).queryByTestId('clean')).toBeNull();
  });

  it('shows Clean when every count is zero', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(text(card, 'clean')).toBe('Clean');
    expect(within(card).queryByTestId('staged')).toBeNull();
  });

  it('shows ahead and behind with an as-of-last-fetch hint', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(text(card, 'ahead')).toBe('2 ahead');
    expect(text(card, 'behind')).toBe('1 behind');
    expect(text(card, 'upstream')).toContain('origin/main');
    expect(text(card, 'upstream')).toContain('as of last fetch');
  });

  it.each([
    ['detached', fx.detached, 'none', 'No upstream'],
    ['noUpstream', fx.noUpstream, 'none', 'No upstream'],
    ['upToDate', fx.upToDate, 'upToDate', 'Up to date'],
    ['aheadOnly', fx.aheadOnly, 'ahead', '2 ahead'],
    ['behindOnly', fx.behindOnly, 'behind', '3 behind'],
    ['diverged', fx.diverged, 'diverged', '2 ahead, 3 behind'],
  ] as const)('shows the %s upstream pill as text in its state colour', (_name, entry, state, label) => {
    const card = renderCard(entry);
    const pill = within(card).getByTestId('upstream-pill');
    expect(pill.textContent).toBe(label);
    expect(pill.getAttribute('data-upstream-state')).toBe(state);
    expect(card.getAttribute('data-upstream-state')).toBe(state);
    const { bg, fg } = UPSTREAM_COLORS[state];
    expect(paintedColors(pill)).toEqual([bg, fg].sort());
  });

  it('paints behind and diverged pills in colours apart from up to date and ahead', () => {
    const calm = [UPSTREAM_COLORS.upToDate.bg, UPSTREAM_COLORS.ahead.bg];
    for (const entry of [fx.behindOnly, fx.diverged]) {
      const pill = within(renderCard(entry)).getByTestId('upstream-pill');
      for (const color of calm) expect(paintedColors(pill)).not.toContain(color);
      cleanup();
    }
  });

  it.each([
    ['behindOnly', fx.behindOnly, UPSTREAM_COLORS.behind.edge],
    ['diverged', fx.diverged, UPSTREAM_COLORS.diverged.edge],
    ['upToDate', fx.upToDate, null],
    ['aheadOnly', fx.aheadOnly, null],
    ['noUpstream', fx.noUpstream, null],
    ['detached', fx.detached, null],
  ] as const)('gives the %s card the edge colour %s', (_name, entry, edge) => {
    const card = renderCard(entry);
    expect(paintedColors(card)).toEqual(edge === null ? [] : [edge]);
  });

  it('keeps the as-of-last-fetch hint on a behind card', () => {
    expect(text(renderCard(fx.behindOnly), 'upstream')).toContain('as of last fetch');
  });

  it('shows no pill and no edge while loading or after an error', () => {
    for (const entry of [fx.loading, fx.failed]) {
      const card = renderCard(entry);
      expect(within(card).queryByTestId('upstream-pill')).toBeNull();
      expect(card.hasAttribute('data-upstream-state')).toBe(false);
      expect(paintedColors(card)).toEqual([]);
      cleanup();
    }
  });

  it('opens its commit lists and note editor inline, inside the card, with no dialog (ADR-0019 clause 6)', () => {
    const card = renderCard(fx.cleanWithUpstream);
    const triggers = [
      within(card).getByTestId('ahead-commits-button'),
      within(card).getByTestId('behind-commits-button'),
      within(card).getByRole('button', { name: 'Edit note for clean' }),
    ];
    for (const trigger of triggers) {
      fireEvent.click(trigger);
      const region = document.getElementById(trigger.getAttribute('aria-controls')!)!;
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(trigger.nextElementSibling).toBe(region);
      expect(card.contains(region)).toBe(true);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  it('still opens the full-note dialog from View note', () => {
    const card = renderCard(fx.cleanWithUpstream);
    fireEvent.click(within(card).getByRole('button', { name: 'View note for clean' }));
    const dialog = screen.getByRole('dialog', { name: 'Note for clean' });
    expect(card.contains(dialog)).toBe(false);
    expect(within(dialog).getByTestId('note-dialog-body').textContent).toContain('Release on Friday');
  });

  it('shows No upstream when there is none', () => {
    const card = renderCard(fx.noUpstream);
    expect(text(card, 'upstream')).toBe('No upstream');
    expect(within(card).queryByTestId('ahead')).toBeNull();
  });

  it('shows the commit subject, author and relative date, with the absolute date as title', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(text(card, 'commit-subject')).toBe('Add the parser');
    expect(text(card, 'commit-author')).toBe('Ada Lovelace');
    const date = within(card).getByTestId('commit-date');
    expect(date.textContent).toBe('3 days ago');
    expect(date.getAttribute('title')).toBe('2026-11-26T12:00:00Z');
    expect(date.getAttribute('datetime')).toBe('2026-11-26T12:00:00Z');
  });

  it('shows No commits yet for an empty repo', () => {
    const card = renderCard(fx.emptyRepo);
    expect(text(card, 'commit')).toBe('No commits yet');
    expect(within(card).queryByTestId('commit-date')).toBeNull();
  });

  it('shows the remote URL exactly as received', () => {
    const remote = within(renderCard(fx.cleanWithUpstream)).getByTestId('remote');
    expect(remote.querySelector('[data-term="remote"]')!.textContent).toBe('https://github.com/bob/app.git');
  });

  describe('the web page link (ADR-0042)', () => {
    const STALE_MESSAGE = 'This link is out of date. Refresh to update it.';
    const STALE: OpenRepoPageResult = { ok: false, error: 'STALE' };

    function renderWithPage(openRepoWebPage: RepoPageApi['openRepoWebPage']) {
      const ui = (entry: RepoEntry) => (
        <FetchHelpProvider>
          <OpenersProvider value={openers}>
            <NotesProvider value={notes}>
              <RepoPageProvider value={{ openRepoWebPage, openRepoHostList: vi.fn() }}>
                <RepoCard entry={entry} now={fx.NOW} />
              </RepoPageProvider>
            </NotesProvider>
          </OpenersProvider>
        </FetchHelpProvider>
      );
      const { rerender } = render(ui(fx.upToDate));
      return {
        click: () => act(async () => void fireEvent.click(screen.getByTestId('web-page-link'))),
        // A Refresh sends new details for the same repo.
        refresh: () => rerender(ui({ ...fx.upToDate, details: { ...fx.upToDate.details! } })),
      };
    }

    it('is a button in the same element as the remote URL, with the page URL as its title', () => {
      const card = renderCard(fx.cleanWithUpstream);
      const link = within(card).getByTestId('web-page-link');
      expect(link.tagName).toBe('BUTTON');
      expect(link.textContent).toBe('Open web page');
      expect(link.title).toBe('https://github.com/bob/app');
      const remote = within(card).getByTestId('remote');
      expect(link.parentElement).toBe(remote);
      expect(remote.contains(within(card).getByText('https://github.com/bob/app.git'))).toBe(true);
    });

    it.each([
      ['no remote', fx.noRemote, 'No remote'],
      ['a file:// remote', fx.fileRemote, 'file:///srv/git/app.git'],
    ])('shows no link and no placeholder for %s', (_name, entry, shown) => {
      const card = renderCard(entry);
      expect(within(card).queryByTestId('web-page-link')).toBeNull();
      const remote = within(card).getByTestId('remote');
      expect(remote.textContent).toBe(shown);
      expect(remote.childElementCount).toBe(1);
    });

    it('opens the page by realpath only, and shows no error when it opens', async () => {
      const open = vi.fn(async (): Promise<OpenRepoPageResult> => ({ ok: true }));
      const { click } = renderWithPage(open);
      expect(open).not.toHaveBeenCalled();
      await click();
      expect(open.mock.calls).toEqual([[fx.upToDate.id]]);
      expect(screen.queryByTestId('web-page-error')).toBeNull();
    });

    it.each<[string, RepoPageApi['openRepoWebPage']]>([
      ['main returns STALE', async () => STALE],
      ['the call fails', async () => Promise.reject(new Error('no handler'))],
    ])('says the link is out of date in the upstream row when %s, until a Refresh', async (_name, open) => {
      const { click, refresh } = renderWithPage(open);
      await click();
      const error = within(screen.getByTestId('upstream-row')).getByRole('alert');
      expect(error.textContent).toBe(STALE_MESSAGE);
      expect(error.title).toBe(STALE_MESSAGE);
      refresh();
      expect(screen.queryByText(STALE_MESSAGE)).toBeNull();
    });

    it('clears the message on the next click', async () => {
      const open = vi.fn(async (): Promise<OpenRepoPageResult> => ({ ok: true })).mockResolvedValueOnce(STALE);
      const { click } = renderWithPage(open);
      await click();
      expect(screen.queryByText(STALE_MESSAGE)).not.toBeNull();
      await click();
      expect(screen.queryByText(STALE_MESSAGE)).toBeNull();
    });

    it.each(['a Refresh', 'a newer click'])('ignores a late STALE from before %s', async (later) => {
      let reply: (result: OpenRepoPageResult) => void = () => {};
      const open = vi
        .fn(async (): Promise<OpenRepoPageResult> => ({ ok: true }))
        .mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
      const { click, refresh } = renderWithPage(open);
      await click();
      if (later === 'a Refresh') refresh();
      else await click();
      await act(async () => reply(STALE));
      expect(screen.queryByText(STALE_MESSAGE)).toBeNull();
    });

    it('reports the link as out of date when no RepoPageProvider is set', async () => {
      const card = renderCard(fx.upToDate);
      fireEvent.click(within(card).getByTestId('web-page-link'));
      expect((await within(card).findByTestId('web-page-error')).textContent).toBe(STALE_MESSAGE);
    });
  });

  describe('the issue and pull request counts (ADR-0043)', () => {
    const OK: HostCountsMessage['result'] = { kind: 'OK', issues: 12, pulls: 3 };

    function renderWithCounts(
      result: HostCountsMessage['result'] | undefined,
      { entry = fx.upToDate, openRepoHostList = vi.fn(async (): Promise<OpenRepoPageResult> => ({ ok: true })) } = {},
    ) {
      const { id, details } = entry;
      const message = { scanId: 1, realpath: id, remoteUrl: details?.normalizedRemoteUrl ?? null };
      renderWithOpeners(
        <RepoPageProvider value={{ openRepoWebPage: vi.fn(), openRepoHostList }}>
          <HostCountsProvider value={new Map(result === undefined ? [] : [[id, { ...message, result }]])}>
            <RepoCard entry={entry} now={fx.NOW} />
          </HostCountsProvider>
        </RepoPageProvider>,
      );
      return { slot: screen.getByTestId('host-counts'), openRepoHostList };
    }

    it('have no slot with the setting off', () => {
      expect(within(renderCard(fx.upToDate)).queryByTestId('host-counts')).toBeNull();
    });

    it.each([
      ['loading', fx.loading],
      ['loaded', fx.upToDate],
      ['failed', fx.failed],
    ])('have an empty slot on a %s card before a result arrives', (_name, entry) => {
      expect(renderWithCounts(undefined, { entry }).slot.childNodes).toHaveLength(0);
    });

    it('leave the slot empty for UNSUPPORTED', () => {
      expect(renderWithCounts({ kind: 'UNSUPPORTED' }).slot.childNodes).toHaveLength(0);
    });

    it("show 'Counts unavailable' and no button for UNAVAILABLE", () => {
      const { slot } = renderWithCounts({ kind: 'UNAVAILABLE' });
      expect(slot.textContent).toBe('Counts unavailable');
      expect(within(slot).queryByRole('button')).toBeNull();
    });

    it('show one button per count for OK', () => {
      const { slot, openRepoHostList } = renderWithCounts(OK);
      expect(within(slot).getAllByRole('button').map((button) => button.textContent)).toEqual([
        'Issues 12',
        'Pull requests 3',
      ]);
      expect(openRepoHostList).not.toHaveBeenCalled();
    });

    it.each([
      ['Issues 12', 'issues'],
      ['Pull requests 3', 'pulls'],
    ])('open the list by realpath and kind only: %s', async (name, kind) => {
      const { slot, openRepoHostList } = renderWithCounts(OK);
      await act(async () => void fireEvent.click(within(slot).getByRole('button', { name })));
      expect(openRepoHostList.mock.calls).toEqual([[fx.upToDate.id, kind]]);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it("say the link is out of date in the card's error line when main returns STALE", async () => {
      const openRepoHostList = vi.fn(async (): Promise<OpenRepoPageResult> => ({ ok: false, error: 'STALE' }));
      const { slot } = renderWithCounts(OK, { openRepoHostList });
      await act(async () => void fireEvent.click(within(slot).getByRole('button', { name: 'Issues 12' })));
      const error = within(screen.getByTestId('upstream-row')).getByRole('alert');
      expect(error.textContent).toBe('This link is out of date. Refresh to update it.');
    });

    it('report the link as out of date when no RepoPageProvider is set', async () => {
      const message: HostCountsMessage = { scanId: 1, realpath: fx.upToDate.id, remoteUrl: null, result: OK };
      renderWithOpeners(
        <HostCountsProvider value={new Map([[fx.upToDate.id, message]])}>
          <RepoCard entry={fx.upToDate} now={fx.NOW} />
        </HostCountsProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Issues 12' }));
      expect((await screen.findByTestId('web-page-error')).textContent).toContain('out of date');
    });
  });

  it('shows No remote when there is none', () => {
    expect(text(renderCard(fx.noRemote), 'remote')).toBe('No remote');
  });

  it('lists each worktree with its path, branch or Detached, and Prunable label', () => {
    const card = openWorktrees(renderCard(fx.withWorktrees));
    const rows = within(within(card).getByRole('region', { name: 'Current worktrees' })).getAllByTestId('worktree');
    expect(rows.map((row) => within(row).getByTestId('worktree-path').textContent)).toEqual([
      '~/Coding/with-worktrees-feature',
      '~/Coding/with-worktrees-detached',
      '~/Coding/with-worktrees-gone',
      '/Volumes/ext/with-worktrees-ext',
    ]);
    expect(rows.map((row) => within(row).getByTestId('worktree-branch-cell').textContent)).toEqual([
      'feature',
      'Detached',
      'old',
      'ext',
    ]);
    expect(within(rows[2]!).getByTestId('worktree-state').textContent).toBe('Prunable');
  });

  it('shows worktree paths in full when the repo is outside home', () => {
    const path = `${fx.HOME}/wt`;
    const outside: RepoEntry = {
      ...fx.noTypes,
      details: { ...fx.noTypes.details!, worktrees: [{ path, branch: 'wt', prunable: false, missing: false }] },
      worktreeSummaries: new Map([[path, { error: 'x' }]]),
    };
    expect(text(openWorktrees(renderCard(outside)), 'worktree-path')).toBe(path);
  });

  it('shows the worktree heading closed, with no rows, until the user opens it', () => {
    const card = renderCard(fx.withWorktrees);
    const toggle = within(card).getByRole('button', { name: 'Current worktrees' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.hasAttribute('aria-controls')).toBe(false);
    expect(within(card).queryAllByTestId('worktree')).toEqual([]);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const list = within(card).getAllByTestId('worktree')[0]!.parentElement!;
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
    expect(within(card).getAllByTestId('worktree')).toHaveLength(4);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(card).queryAllByTestId('worktree')).toEqual([]);
  });

  it('has no worktree section when there are no worktrees', () => {
    expect(within(renderCard(fx.noWorktrees)).queryByTestId('worktrees')).toBeNull();
  });

  describe('the Group select', () => {
    const work = { id: 'g-work', name: 'Work' };
    const side = { id: 'g-side', name: 'A side project' };
    const NEW_GROUP = 'New group…';
    const entry = fx.cleanWithUpstream;
    const inGroup = (groupId: string): GroupList['members'] => [{ realpath: entry.id, groupId }];
    const refuse = (error: 'unknown-group' | 'unknown-repo' | 'limit'): GroupChangeResult => ({ ok: false, error });

    const select = (repoName = text(screen.getByTestId('repo-card'), 'repo-name')) =>
      screen.getByRole<HTMLButtonElement>('combobox', { name: `Group for ${repoName}` });
    /** Opens the list, reads its options and closes it again. */
    const optionNames = async () => {
      const list = await openSelect(select());
      const names = within(list).getAllByRole('option').map((option) => option.textContent);
      await act(async () => void fireEvent.keyDown(list, { key: 'Escape' }));
      return names;
    };
    const shownGroup = () => select().textContent;
    const alertText = () => screen.queryByRole('alert')?.textContent ?? null;
    const settle = () => act(async () => {});
    const choose = (name: string) => chooseOption(select(), name);

    /** Takes the rendered card out of the page. Each `Card` render sets it. */
    let removeCard = () => {};

    function Card({
      api,
      remountOn,
      entries,
    }: {
      api: GroupsApi;
      remountOn: 'never' | 'groups';
      entries: RepoEntry[];
    }) {
      const groups = useGroups(api);
      const [removed, setRemoved] = useState(false);
      removeCard = () => setRemoved(true);
      return (
        <GroupsProvider value={groups}>
          {!removed &&
            entries.map((shown) => (
              <RepoCard
                key={`${shown.id}:${remountOn === 'groups' ? groups.groups.length : 0}`}
                entry={shown}
                now={fx.NOW}
              />
            ))}
        </GroupsProvider>
      );
    }

    /** Renders cards over the real groups hook. `stored.list` is what main holds. */
    async function renderGrouped(
      groups: GroupList['groups'],
      members: GroupList['members'] = [],
      remountOn: 'never' | 'groups' = 'never',
      entries: RepoEntry[] = [entry],
    ) {
      const stored: { list: GroupList } = { list: { groups, members } };
      const ok = async (): Promise<GroupResult> => ({ ok: true });
      const changed = async (): Promise<GroupChangeResult> => ({ ok: true, changeToken: 'change', undoMs: 10_000 });
      const api = {
        listGroups: vi.fn(async () => stored.list),
        createGroup: vi.fn(changed),
        renameGroup: vi.fn(ok),
        deleteGroup: vi.fn(changed),
        moveRepoToGroup: vi.fn(async (_realpath: string, _groupId: string | null) => changed()),
        moveGroup: vi.fn(async () => ({ ok: true as const })),
        moveRepos: vi.fn(changed),
        createGroupWithMembers: vi.fn(changed),
        undoGroupChange: vi.fn(async () => ({ ok: true as const })),
      } satisfies GroupsApi;
      renderWithOpeners(<Card api={api} remountOn={remountOn} entries={entries} />);
      await settle();
      return { api, stored };
    }

    it('lists Ungrouped, then every group in stored order, then New group…', async () => {
      await renderGrouped([work, side]);
      expect(await optionNames()).toEqual(['Ungrouped', 'Work', 'A side project', NEW_GROUP]);
    });

    it("leaves out a stored group that has Ungrouped's own id, as the list does", async () => {
      await renderGrouped([{ id: UNGROUPED_ID, name: 'Clash' }, work], inGroup(UNGROUPED_ID));
      expect(await optionNames()).toEqual(['Ungrouped', 'Work', NEW_GROUP]);
      expect(shownGroup()).toBe('Ungrouped');
    });

    it('takes a group whose id is empty, which a hand-edited settings file can hold', async () => {
      const { api } = await renderGrouped([{ id: '', name: 'No id' }, work], inGroup(work.id));
      await choose('No id');
      expect(api.moveRepoToGroup.mock.calls).toEqual([[entry.id, '']]);
    });

    it.each([
      ['its group', inGroup(side.id), 'A side project'],
      ['Ungrouped with no membership', [], 'Ungrouped'],
      ['Ungrouped when the group is missing', inGroup('g-gone'), 'Ungrouped'],
      ["Ungrouped when only another repo is in a group", [{ realpath: '/code/other', groupId: side.id }], 'Ungrouped'],
    ])('shows %s', async (_name, members, expected) => {
      await renderGrouped([work, side], members);
      expect(shownGroup()).toBe(expected);
    });

    it.each([
      ['no groups', [], ['Ungrouped', NEW_GROUP]],
      ['one group', [work], ['Ungrouped', 'Work', NEW_GROUP]],
    ])('is enabled with %s', async (_name, groups, options) => {
      await renderGrouped(groups);
      expect(select().disabled).toBe(false);
      expect(shownGroup()).toBe('Ungrouped');
      expect(await optionNames()).toEqual(options);
    });

    it.each([
      ['a group', [], work.id, 'Work'],
      // `null`, never the `:ungrouped` option value (ADR-0045 clause 8).
      ['Ungrouped', inGroup(work.id), null, 'Ungrouped'],
    ])('choosing %s moves the repo, then shows what main stored', async (_name, before, groupId, chosen) => {
      const { api, stored } = await renderGrouped([work, side], before);
      stored.list = { groups: [work, side], members: groupId === null ? [] : inGroup(groupId) };
      await choose(chosen);
      expect(api.moveRepoToGroup.mock.calls).toEqual([[entry.id, groupId]]);
      expect(shownGroup()).toBe(chosen);
      expect(alertText()).toBeNull();
    });

    it('closes its list and moves nothing when the card is removed while the list is open', async () => {
      const { api } = await renderGrouped([work, side], inGroup(work.id));
      const list = await openSelect(select());
      expect(document.body.contains(list)).toBe(true);
      await act(async () => removeCard());
      expect(screen.queryByTestId('repo-card')).toBeNull();
      expect(document.body.contains(list)).toBe(false);
      expect(screen.queryByRole('listbox', { hidden: true })).toBeNull();
      expect(api.moveRepoToGroup).not.toHaveBeenCalled();
    });

    it('keeps the stored group until main replies', async () => {
      const { api } = await renderGrouped([work, side], inGroup(work.id));
      api.moveRepoToGroup.mockReturnValueOnce(new Promise(() => {}));
      await choose(side.name);
      expect(shownGroup()).toBe('Work');
    });

    it('says a group deleted while the list was open no longer exists, reloads the groups and shows the stored group', async () => {
      const { api, stored } = await renderGrouped([work, side], inGroup(work.id));
      await openSelect(select());
      api.moveRepoToGroup.mockResolvedValueOnce(refuse('unknown-group'));
      stored.list = { groups: [work], members: inGroup(work.id) };
      await chooseOpenOption(side.name);
      expect(api.moveRepoToGroup.mock.calls).toEqual([[entry.id, side.id]]);
      expect(within(screen.getByTestId('open-actions')).getByRole('alert').textContent).toBe(
        'That group no longer exists.',
      );
      expect(api.listGroups).toHaveBeenCalledTimes(2);
      expect(shownGroup()).toBe('Work');
      expect(await optionNames()).toEqual(['Ungrouped', 'Work', NEW_GROUP]);
    });

    it('keeps the message when the reload remounts the card in another section', async () => {
      const { api, stored } = await renderGrouped([work], [], 'groups');
      api.moveRepoToGroup.mockResolvedValueOnce(refuse('unknown-group'));
      stored.list = { groups: [], members: [] };
      await choose(work.name);
      expect(await optionNames()).toEqual(['Ungrouped', NEW_GROUP]);
      expect(alertText()).toBe('That group no longer exists.');
    });

    it.each([
      ['unknown-repo', async () => refuse('unknown-repo'), 'This repo is no longer in the scan.'],
      ['another refusal', async () => refuse('limit'), 'Could not change the group.'],
      ['a rejected call', async () => Promise.reject(new Error('disk full')), 'Could not change the group.'],
    ])('shows a message for %s and keeps the stored group', async (_name, reply, message) => {
      const { api } = await renderGrouped([work, side], inGroup(work.id));
      api.moveRepoToGroup.mockImplementationOnce(reply);
      await choose(side.name);
      expect(alertText()).toBe(message);
      expect(shownGroup()).toBe('Work');
      expect(api.listGroups).toHaveBeenCalledTimes(1);
    });

    it('clears the message on the next move', async () => {
      const { api } = await renderGrouped([work, side]);
      api.moveRepoToGroup.mockResolvedValueOnce(refuse('unknown-repo'));
      await choose(side.name);
      expect(alertText()).not.toBeNull();
      await choose(work.name);
      expect(alertText()).toBeNull();
    });

    it('ignores a late failure of an earlier move', async () => {
      const { api } = await renderGrouped([work, side]);
      let replyLate!: (result: GroupChangeResult) => void;
      api.moveRepoToGroup.mockReturnValueOnce(new Promise((resolve) => (replyLate = resolve)));
      await choose(side.name);
      await choose(work.name);
      await act(async () => replyLate(refuse('unknown-repo')));
      expect(alertText()).toBeNull();
    });

    it('shares one error line with the open actions, and the newest result shows', async () => {
      const { api } = await renderGrouped([work, side]);
      const finder = screen.getByRole('button', { name: 'Reveal in Finder' });
      vi.mocked(openers.revealInFinder).mockResolvedValueOnce({ ok: false, code: 'FAILED' });
      fireEvent.click(finder);
      await settle();
      expect(alertText()).toBe('Could not open this folder.');

      api.moveRepoToGroup.mockResolvedValueOnce(refuse('unknown-repo'));
      await choose(side.name);
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(alertText()).toBe('This repo is no longer in the scan.');

      fireEvent.click(finder);
      await settle();
      expect(alertText()).toBeNull();
    });

    it('shows a group name as plain text', async () => {
      const name = '<img src=x>';
      await renderGrouped([{ id: 'g-x', name }], inGroup('g-x'));
      expect(shownGroup()).toBe(name);
      expect(within(select()).getByTitle(name).textContent).toBe(name);
      const list = await openSelect(select());
      const label = within(within(list).getByRole('option', { name })).getByText(name);
      expect([...label.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
      expect(document.querySelector('img')).toBeNull();
    });

    describe('its New group… item', () => {
      const other = fx.dirty;
      // The open dialog hides the rest of the page from role queries.
      const shownBehindDialog = (repoName = entry.name) =>
        screen.getByRole('combobox', { name: `Group for ${repoName}`, hidden: true }).textContent;
      const dialog = () => screen.queryByRole('dialog');
      const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
      const typeName = (name: string) =>
        fireEvent.change(screen.getByRole('textbox', { name: 'New group' }), { target: { value: name } });
      const moveCalls = (api: Awaited<ReturnType<typeof renderGrouped>>['api']) => [
        ...api.moveRepoToGroup.mock.calls,
        ...api.moveRepos.mock.calls,
        ...api.createGroupWithMembers.mock.calls,
      ];

      it("opens the Move to group dialog for this card's repo only, and moves nothing", async () => {
        const { api } = await renderGrouped([work, side], inGroup(work.id), 'never', [entry, other]);
        await chooseOption(select(entry.name), NEW_GROUP);
        expect(screen.getByRole('dialog', { name: 'Move 1 repo to a group' })).not.toBeNull();
        expect(moveCalls(api)).toEqual([]);
        expect(shownBehindDialog()).toBe('Work');

        typeName('Clients');
        await press('Create and move');
        expect(api.createGroupWithMembers.mock.calls).toEqual([['Clients', [entry.id]]]);
        expect(api.moveRepos).not.toHaveBeenCalled();
        expect(api.moveRepoToGroup).not.toHaveBeenCalled();
      });

      it("moves only this card's repo to the group picked in the dialog", async () => {
        const { api } = await renderGrouped([work, side], [], 'never', [entry, other]);
        await chooseOption(select(other.name), NEW_GROUP);
        fireEvent.click(screen.getByRole('radio', { name: side.name }));
        await press('Move');
        expect(api.moveRepos.mock.calls).toEqual([[[other.id], side.id]]);
        expect(api.moveRepoToGroup).not.toHaveBeenCalled();
      });

      // The page has one dialog, so each opening must replace the repos of the last.
      it.each([
        ['Cancel', () => press('Cancel')],
        ['Escape', () => act(async () => void fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }))],
        [
          'a move main accepts',
          async () => {
            fireEvent.click(screen.getByRole('radio', { name: work.name }));
            await press('Move');
          },
        ],
      ])('moves only the second card\'s repo after the first card\'s dialog closes on %s', async (_name, close) => {
        const { api } = await renderGrouped([work, side], [], 'never', [entry, other]);
        await chooseOption(select(entry.name), NEW_GROUP);
        await close();
        expect(dialog()).toBeNull();
        api.moveRepos.mockClear();

        await chooseOption(select(other.name), NEW_GROUP);
        expect(screen.getByRole('dialog', { name: 'Move 1 repo to a group' })).not.toBeNull();
        fireEvent.click(screen.getByRole('radio', { name: side.name }));
        await press('Move');
        expect(api.moveRepos.mock.calls).toEqual([[[other.id], side.id]]);
      });

      it('keeps the stored group until the dialog succeeds, then shows the new one', async () => {
        const { api, stored } = await renderGrouped([work], inGroup(work.id));
        let reply!: (result: GroupChangeResult) => void;
        api.createGroupWithMembers.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
        await choose(NEW_GROUP);
        typeName('Clients');
        await press('Create and move');
        expect(shownBehindDialog()).toBe('Work');
        expect(dialog()).not.toBeNull();

        const clients = { id: 'g-clients', name: 'Clients' };
        stored.list = { groups: [work, clients], members: inGroup(clients.id) };
        await act(async () => reply({ ok: true, changeToken: 'change', undoMs: 10_000 }));
        expect(dialog()).toBeNull();
        expect(shownGroup()).toBe('Clients');
      });

      it('opens the dialog from a card when no groups are stored, and creates the first group', async () => {
        const { api } = await renderGrouped([]);
        await choose(NEW_GROUP);
        expect(screen.getByRole('dialog', { name: 'Move 1 repo to a group' })).not.toBeNull();
        typeName('Clients');
        await press('Create and move');
        expect(api.createGroupWithMembers.mock.calls).toEqual([['Clients', [entry.id]]]);
      });

      it.each([
        ['Move', 'moveRepos', 'unknown-group', 'That group no longer exists.'],
        ['Create and move', 'createGroupWithMembers', 'unknown-repo', 'A repo is no longer in the scan.'],
      ] as const)(
        'keeps the dialog and its message when the reload after a refused %s remounts the card',
        async (button, call, error, message) => {
          const { api, stored } = await renderGrouped([work], [], 'groups');
          await choose(NEW_GROUP);
          const card = screen.getByTestId('repo-card');
          if (call === 'moveRepos') fireEvent.click(screen.getByRole('radio', { name: work.name }));
          else typeName('Clients');
          api[call].mockResolvedValueOnce(refuse(error));
          stored.list = { groups: [], members: [] };
          await press(button);
          // The reload dropped the only group, so the card's key changed.
          expect(document.body.contains(card)).toBe(false);
          expect(dialog()).not.toBeNull();
          expect(within(dialog()!).getByTestId('move-error').textContent).toBe(message);
        },
      );

      it('keeps the stored group when the dialog is cancelled', async () => {
        const { api } = await renderGrouped([work, side], inGroup(work.id));
        await choose(NEW_GROUP);
        await press('Cancel');
        expect(dialog()).toBeNull();
        expect(shownGroup()).toBe('Work');
        expect(moveCalls(api)).toEqual([]);
      });
    });

    it.each([fx.loading, fx.failed])('is enabled on a card with no details: $status', async (shown) => {
      await renderGrouped([work], [], 'never', [shown]);
      expect(select(shown.name).disabled).toBe(false);
    });
  });

  it('shows a loading placeholder and no details while git runs', () => {
    const card = renderCard(fx.loading);
    expect(within(card).queryByRole('status', { name: 'Loading details' })).not.toBeNull();
    expect(within(card).queryByTestId('commit')).toBeNull();
  });

  it.each<[string, RepoEntry]>([
    ['with no earlier details', fx.failed],
    ['that still holds details from an earlier scan', { ...fx.failed, details: fx.behindOnly.details! }],
  ])('shows the error, and no details or pill, for a failed entry %s', (_name, entry) => {
    const card = renderCard(entry);
    expect(within(card).getByTestId('git-details-error').textContent).toBe('git status failed: exit 128');
    expect(within(card).queryByTestId('git-details')).toBeNull();
    expect(within(card).queryByTestId('upstream-pill')).toBeNull();
    expect(card.hasAttribute('data-upstream-state')).toBe(false);
  });
});

describe('RepoCard plugin slot (ADR-0049 clauses 9 and 10)', () => {
  const repo = fx.cleanWithUpstream.id;
  const otherRepo = fx.dirty.id;
  const actions = [
    { label: 'Open detail', target: { page: 'detail' } },
    { label: 'Overview', target: { page: 'overview' } },
    { label: 'Third', target: { page: 'third' } },
  ];

  function renderSlot(
    store: PluginStore,
    { entry = fx.cleanWithUpstream, openPage }: { entry?: RepoEntry; openPage?: PluginCardContextValue['openPage'] } = {},
  ) {
    renderWithOpeners(
      <PluginStoreProvider store={store} openPage={openPage}>
        <RepoCard entry={entry} now={fx.NOW} />
      </PluginStoreProvider>,
    );
    return screen.queryByTestId('plugin-card-slot');
  }

  const errorCard = (slot: HTMLElement) => slot.querySelector('[data-kind]');

  it('renders no slot when no enabled plugin declares repo.card and none awaits review', () => {
    expect(renderSlot(pluginStoreWith([]))).toBeNull();
    cleanup();
    const navOnly = enabled(PLUGIN_A, [{ kind: 'nav.page', id: 'overview', title: 'Overview', view: 'overview' }]);
    expect(renderSlot(pluginStoreWith([navOnly]))).toBeNull();
    cleanup();
    // A card with no provider, as in tests and stories, has no slot either.
    renderCard(fx.cleanWithUpstream);
    expect(screen.queryByTestId('plugin-card-slot')).toBeNull();
    cleanup();
    // The same plugin with a repo.card contribution gets a slot, even before any result.
    expect(renderSlot(pluginStoreWith([enabled(PLUGIN_A)]))).not.toBeNull();
  });

  it('keeps the slot with a NEEDS_REVIEW error card when the only repo.card plugin awaits review', () => {
    const store = pluginStoreWith(
      [enabled(PLUGIN_A)],
      [cardResult(PLUGIN_A, otherRepo, failed('NEEDS_REVIEW', 'The command file changed.'))],
    );
    // Main lists the plugin as disabled now; the store keeps its card until the next launch.
    store.setContributions([]);
    expect(store.getState().needsReview.has(PLUGIN_A)).toBe(true);

    const slot = renderSlot(store)!;
    expect(slot).not.toBeNull();
    expect(errorCard(slot)?.getAttribute('data-kind')).toBe('NEEDS_REVIEW');
    expect(within(slot).getByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeTruthy();
  });

  it('shows the first applicable plugin in settings order, not in result order', () => {
    const store = pluginStoreWith(
      [enabled(PLUGIN_A), enabled(PLUGIN_B)],
      [cardResult(PLUGIN_B, repo, okStatus('Bravo')), cardResult(PLUGIN_A, repo, okStatus('Alpha'))],
    );
    const slot = renderSlot(store)!;
    expect(within(slot).getByTitle('Alpha').textContent).toBe('Alpha');
    expect(within(slot).queryByText('Bravo')).toBeNull();
  });

  it("skips a plugin with no result for this repo, since main ran it only where its when rule matched", () => {
    const store = pluginStoreWith(
      [enabled(PLUGIN_A), enabled(PLUGIN_B)],
      [cardResult(PLUGIN_A, otherRepo, okStatus('Alpha')), cardResult(PLUGIN_B, repo, okStatus('Bravo'))],
    );
    const slot = renderSlot(store)!;
    expect(within(slot).getByText('Bravo')).toBeTruthy();
    expect(within(slot).queryByText('Alpha')).toBeNull();
    expect(within(slot).queryByRole('button', { name: / more$/ })).toBeNull();
  });

  it('renders only the first two actions, and a click calls openPage with the plugin path, page id and realpath', async () => {
    const openPage = vi.fn<PluginCardContextValue['openPage']>();
    const store = pluginStoreWith(
      [enabled(PLUGIN_A), enabled(PLUGIN_B)],
      [cardResult(PLUGIN_A, repo, okStatus('Alpha', actions)), cardResult(PLUGIN_B, repo, okStatus('Bravo', actions))],
    );
    const slot = renderSlot(store, { openPage })!;
    const buttons = within(slot)
      .getAllByRole('button')
      .filter((button) => !button.textContent!.endsWith(' more'));
    expect(buttons.map((button) => button.textContent)).toEqual(['Open detail', 'Overview']);
    expect(buttons.map((button) => button.title)).toEqual(['Open detail', 'Overview']);

    await act(async () => void fireEvent.click(within(slot).getByRole('button', { name: 'Overview' })));
    expect(openPage.mock.calls).toEqual([[PLUGIN_A, 'overview', repo]]);
    expect(errorCard(slot)).toBeNull();
  });

  it('shows a "2 more" button, and no +N text, with three applicable plugins, which opens a dialog listing the other two badges', async () => {
    const store = pluginStoreWith(
      [enabled(PLUGIN_A), enabled(PLUGIN_B), enabled(PLUGIN_C)],
      [
        cardResult(PLUGIN_A, repo, okStatus('Alpha')),
        cardResult(PLUGIN_B, repo, okStatus('Bravo')),
        cardResult(PLUGIN_C, repo, okStatus('Charlie')),
      ],
    );
    const slot = renderSlot(store)!;
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(slot.textContent).not.toMatch(/\+\d/);
    const more = within(slot).getByRole('button', { name: '2 more' });
    expect(more.textContent).toBe('2 more');
    await act(async () => void fireEvent.click(more));

    const dialog = screen.getByRole('dialog', { name: 'More plugins' });
    expect(slot.contains(dialog)).toBe(false);
    const items = within(dialog).getAllByTestId('more-plugin');
    expect(items.map((item) => item.querySelector('[data-tone]')?.textContent)).toEqual(['Bravo', 'Charlie']);
    expect(items.map((item) => item.lastElementChild?.textContent)).toEqual([PLUGIN_B, PLUGIN_C]);
    expect(within(dialog).queryByText('Alpha')).toBeNull();
  });

  it('lists an error title or "No badge" in the dialog for a plugin with no badge to show', async () => {
    const noBadge: PageResult = { ok: true, value: { protocolVersion: 0, primitives: [] } };
    const store = pluginStoreWith(
      [enabled(PLUGIN_A), enabled(PLUGIN_B), enabled(PLUGIN_C)],
      [
        cardResult(PLUGIN_A, repo, okStatus('Alpha')),
        cardResult(PLUGIN_B, repo, failed('TIMEOUT', 'too slow')),
        cardResult(PLUGIN_C, repo, noBadge),
      ],
    );
    const slot = renderSlot(store)!;
    await act(async () => void fireEvent.click(within(slot).getByRole('button', { name: '2 more' })));
    const items = within(screen.getByRole('dialog')).getAllByTestId('more-plugin');
    expect(items.map((item) => item.firstElementChild?.textContent)).toEqual([PLUGIN_ERROR_TITLES.TIMEOUT, 'No badge']);
  });

  it("shows a cached result's age next to its badge", () => {
    const threeHoursAgo = fx.NOW.getTime() - 3 * 60 * 60 * 1000;
    const store = pluginStoreWith(
      [enabled(PLUGIN_A, [CACHED_CARD])],
      [cardResult(PLUGIN_A, repo, okStatus('Alpha'), { viewId: 'cached', cachedAt: threeHoursAgo })],
    );
    const slot = renderSlot(store)!;
    const age = within(slot).getByTestId('plugin-card-age');
    expect(age.textContent).toBe('Cached 3 hours ago');
    expect(age.previousElementSibling?.textContent).toBe('Alpha');
    expect(age.previousElementSibling?.firstElementChild?.getAttribute('data-tone')).toBe('success');
  });

  it('shows no age for a fresh result', () => {
    const store = pluginStoreWith([enabled(PLUGIN_A)], [cardResult(PLUGIN_A, repo, okStatus('Alpha'))]);
    expect(within(renderSlot(store)!).queryByTestId('plugin-card-age')).toBeNull();
  });

  it('shows an error result from the scan as a one-line PluginErrorCard with the message in title', () => {
    const message = `<img src=x>${' exit 1'.repeat(40)}`;
    const store = pluginStoreWith([enabled(PLUGIN_A)], [cardResult(PLUGIN_A, repo, { ...failed('EXIT', message), stderr: 'trace' })]);
    const slot = renderSlot(store)!;
    expect(errorCard(slot)?.getAttribute('data-kind')).toBe('EXIT');
    expect(within(slot).getByTitle(message).textContent).toBe(message);
    // The stderr disclosure would need more height than the slot has.
    expect(within(slot).queryByRole('button', { name: 'Plugin stderr' })).toBeNull();
    expect(slot.querySelector('img')).toBeNull();
  });

  it('shows a skeleton while the repo is loading and nothing once it loaded without a result', () => {
    const store = pluginStoreWith([enabled(PLUGIN_A)]);
    const loadingSlot = renderSlot(store, { entry: fx.loading })!;
    expect(within(loadingSlot).getByRole('status', { name: 'Loading plugin' })).toBeTruthy();
    cleanup();
    const loadedSlot = renderSlot(store)!;
    expect(loadedSlot.textContent).toBe('');
    expect(within(loadedSlot).queryByRole('status')).toBeNull();
  });

  it('renders plugin strings as text and skips a badge whose tone is not one of the five', () => {
    const hostile = '<script>alert(1)</script>';
    const status: PageResult = {
      ok: true,
      value: {
        protocolVersion: 0,
        primitives: [
          { type: 'badge', label: 'bad tone', tone: 'toString' },
          { type: 'badge', label: hostile, tone: 'warning' },
        ],
        actions: [{ label: hostile, target: { page: 'detail' } }],
      },
    };
    const slot = renderSlot(pluginStoreWith([enabled(PLUGIN_A)], [cardResult(PLUGIN_A, repo, status)]))!;
    expect(within(slot).queryByText('bad tone')).toBeNull();
    const badge = slot.querySelector('[data-tone]')!;
    expect(badge.getAttribute('data-tone')).toBe('warning');
    expect([...badge.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
    expect(within(slot).getByRole('button', { name: hostile }).textContent).toBe(hostile);
    expect(slot.querySelector('script')).toBeNull();
  });
});

describe('RepoCard waiting jobs and visible jobs (ADR-0058 clause 12, ADR-0057 clause 9)', () => {
  const repo = fx.cleanWithUpstream.id;
  const SHIP = { id: 'ship', label: 'Ship it', scope: 'repo' as const };
  const withShip = (path: string) => ({ ...enabled(path), actions: [SHIP] });

  function renderWithJobs(
    plugins: PluginStore,
    jobs: JobsState,
    {
      setVisibleJobs = vi.fn(async () => {}),
      withOpenJob = true,
    }: { setVisibleJobs?: PluginJobsApi['setVisibleJobs']; withOpenJob?: boolean } = {},
  ) {
    const openJob = vi.fn<NonNullable<PluginCardContextValue['openJob']>>();
    const store = createJobsStore({ listJobs: async () => [], onJobUpdate: () => () => {}, setVisibleJobs }, jobs);
    const view = renderWithOpeners(
      <JobsStoreProvider value={store}>
        <PluginStoreProvider store={plugins} openJob={withOpenJob ? openJob : undefined}>
          <RepoCard entry={fx.cleanWithUpstream} now={fx.NOW} />
        </PluginStoreProvider>
      </JobsStoreProvider>,
    );
    return { openJob, view, slot: screen.queryByTestId('plugin-card-slot') };
  }

  const waitingBadge = (slot: HTMLElement) => within(slot).getByTestId('waiting-job').querySelector('[data-tone]')!;

  it("shows the action's label and the decision's title as a warning badge, as text only", () => {
    const hostile = '<img src=x>';
    const { slot } = renderWithJobs(
      pluginStoreWith([withShip(PLUGIN_A)]),
      jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], {
        'job-1': decision(`Review ${hostile}`, 'Nightly release'),
      }),
    );
    const badge = waitingBadge(slot!);
    expect(badge.textContent).toBe(`Ship it waits at Review ${hostile}`);
    expect(badge.getAttribute('data-tone')).toBe('warning');
    expect([...badge.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
    expect(slot!.querySelector('img')).toBeNull();
  });

  it.each<[string, string | undefined]>([
    ['no jobName', undefined],
    ['an empty jobName', ''],
    ['a blank jobName', ' \t\n'],
    ['a jobName', 'Nightly'],
    ['a jobName with spaces around it', ' Nightly '],
  ])("names the job by its action's label for a decision with %s", (_case, jobName) => {
    const jobs = jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], { 'job-1': decision('Review', jobName) });
    const { slot } = renderWithJobs(pluginStoreWith([withShip(PLUGIN_A)]), jobs);
    expect(waitingBadge(slot!).textContent).toBe('Ship it waits at Review');
  });

  it.each<[string, string | undefined]>([
    ['no jobName', undefined],
    ['a jobName', 'Nightly'],
  ])('falls back to the action id when the action is no longer declared, for a decision with %s', (_case, jobName) => {
    const jobs = jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], { 'job-1': decision('Review', jobName) });
    const { slot } = renderWithJobs(pluginStoreWith([enabled(PLUGIN_A)]), jobs);
    expect(waitingBadge(slot!).textContent).toBe('ship waits at Review');
  });

  it("opens that job's page by plugin path and job id from the badge's Answer button", async () => {
    const { slot, openJob } = renderWithJobs(
      pluginStoreWith([withShip(PLUGIN_A)]),
      jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], { 'job-1': decision('Review') }),
    );
    const answer = within(slot!).getByRole('button', { name: 'Answer Ship it waits at Review' });
    expect(answer.textContent).toBe('Answer');
    await act(async () => void fireEvent.click(answer));
    expect(openJob.mock.calls).toEqual([[PLUGIN_A, 'job-1']]);
    cleanup();

    // A slot with no way to open a job shows the badge without Answer.
    const { slot: noOpen } = renderWithJobs(
      pluginStoreWith([withShip(PLUGIN_A)]),
      jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], { 'job-1': decision('Review') }),
      { withOpenJob: false },
    );
    expect(waitingBadge(noOpen!).textContent).toBe('Ship it waits at Review');
    expect(within(noOpen!).queryByRole('button', { name: /^Answer Ship it/ })).toBeNull();
  });

  it('takes the slot ahead of two status badges, which both count in "2 more"', async () => {
    const plugins = pluginStoreWith(
      [withShip(PLUGIN_A), enabled(PLUGIN_B)],
      [cardResult(PLUGIN_A, repo, okStatus('Alpha')), cardResult(PLUGIN_B, repo, okStatus('Bravo'))],
    );
    const { slot } = renderWithJobs(
      plugins,
      jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], { 'job-1': decision('Review') }),
    );
    expect(waitingBadge(slot!).textContent).toBe('Ship it waits at Review');
    expect(within(slot!).queryByText('Alpha')).toBeNull();
    expect(within(slot!).queryByText('Bravo')).toBeNull();
    await act(async () => void fireEvent.click(within(slot!).getByRole('button', { name: '2 more' })));
    const items = within(screen.getByRole('dialog', { name: 'More plugins' })).getAllByTestId('more-plugin');
    expect(items.map((item) => item.firstElementChild?.textContent)).toEqual(['Alpha', 'Bravo']);
  });

  it('shows the waiting job with the newer startedAt and lists the other behind "N more"', async () => {
    const plugins = pluginStoreWith([withShip(PLUGIN_A), enabled(PLUGIN_B)], [cardResult(PLUGIN_A, repo, okStatus('Alpha'))]);
    const { slot, openJob } = renderWithJobs(
      plugins,
      jobsWith(
        [
          jobRecord(PLUGIN_A, 'older', repo, { state: 'waiting', startedAt: '2026-12-01T08:00:00.000Z' }),
          jobRecord(PLUGIN_B, 'newer', repo, { state: 'waiting', startedAt: '2026-12-01T10:00:00.000Z' }),
        ],
        { older: decision('Old question', 'Older job'), newer: decision('New question', 'Newer job') },
      ),
    );
    expect(waitingBadge(slot!).textContent).toBe('ship waits at New question');
    await act(async () => void fireEvent.click(within(slot!).getByRole('button', { name: '2 more' })));
    const dialog = screen.getByRole('dialog', { name: 'More jobs and plugins' });
    const waiting = within(dialog).getAllByTestId('more-job');
    expect(waiting.map((item) => item.querySelector('[data-tone]')?.textContent)).toEqual(['Ship it waits at Old question']);
    expect(within(dialog).getAllByTestId('more-plugin').map((item) => item.firstElementChild?.textContent)).toEqual(['Alpha']);
    await act(async () => void fireEvent.click(within(waiting[0]!).getByRole('button', { name: 'Answer Ship it waits at Old question' })));
    expect(openJob.mock.calls).toEqual([[PLUGIN_A, 'older']]);
  });

  it('names the "N more" dialog after jobs alone when no plugin is behind it', async () => {
    const { slot } = renderWithJobs(
      pluginStoreWith([withShip(PLUGIN_A)]),
      jobsWith(
        [
          jobRecord(PLUGIN_A, 'one', repo, { state: 'waiting', startedAt: '2026-12-01T08:00:00.000Z' }),
          jobRecord(PLUGIN_A, 'two', repo, { state: 'waiting', startedAt: '2026-12-01T10:00:00.000Z' }),
        ],
        { one: decision('First'), two: decision('Second') },
      ),
    );
    await act(async () => void fireEvent.click(within(slot!).getByRole('button', { name: '1 more' })));
    expect(screen.getByRole('dialog', { name: 'More jobs' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'More plugins' })).toBeNull();
  });

  it("doesn't let a disabled or needs-review plugin's waiting job take the slot", async () => {
    const plugins = pluginStoreWith([withShip(PLUGIN_A)], [cardResult(PLUGIN_A, repo, okStatus('Alpha'))]);
    const jobs = jobsWith(
      [
        jobRecord(PLUGIN_A, 'own', repo, { state: 'waiting' }),
        jobRecord(PLUGIN_C, 'disabled', repo, { state: 'waiting', startedAt: '2026-12-01T10:00:00.000Z' }),
      ],
      { own: decision('Mine'), disabled: decision('Not mine', 'Disabled job') },
    );
    const { slot } = renderWithJobs(plugins, jobs);
    expect(waitingBadge(slot!).textContent).toBe('Ship it waits at Mine');
    // Only Alpha's status badge sits behind "1 more", not the disabled plugin's job.
    await act(async () => void fireEvent.click(within(slot!).getByRole('button', { name: '1 more' })));
    expect(screen.getByRole('dialog', { name: 'More plugins' })).toBeTruthy();
    cleanup();

    // A hash change keeps the plugin for review, which is not enabled.
    plugins.applyResult(cardResult(PLUGIN_A, repo, failed('NEEDS_REVIEW', 'changed')));
    plugins.setContributions([]);
    const { slot: reviewSlot } = renderWithJobs(plugins, jobs);
    expect(within(reviewSlot!).queryByTestId('waiting-job')).toBeNull();
    expect(reviewSlot!.querySelector('[data-kind]')?.getAttribute('data-kind')).toBe('NEEDS_REVIEW');
  });

  it("reports the repo's running jobs of enabled plugins as visible while mounted, and drops them on unmount", async () => {
    const setVisibleJobs = vi.fn<PluginJobsApi['setVisibleJobs']>(async () => {});
    const jobs = jobsWith([
      jobRecord(PLUGIN_A, 'running', repo),
      jobRecord(PLUGIN_A, 'cancelling', repo, { state: 'cancelling' }),
      jobRecord(PLUGIN_A, 'waiting', repo, { state: 'waiting' }),
      jobRecord(PLUGIN_A, 'done', repo, { state: 'done' }),
      jobRecord(PLUGIN_A, 'elsewhere', fx.dirty.id),
      jobRecord(PLUGIN_C, 'disabled', repo),
    ]);
    const { view } = renderWithJobs(pluginStoreWith([withShip(PLUGIN_A)]), jobs, { setVisibleJobs });
    await act(async () => {});
    expect(setVisibleJobs.mock.calls).toEqual([
      [
        {
          keys: [
            { pluginPath: PLUGIN_A, jobId: 'cancelling' },
            { pluginPath: PLUGIN_A, jobId: 'running' },
          ],
        },
      ],
    ]);
    view.unmount();
    await act(async () => {});
    expect(setVisibleJobs.mock.calls.at(-1)).toEqual([{ keys: [] }]);
    expect(setVisibleJobs).toHaveBeenCalledTimes(2);
  });

  it('updates the reported running jobs while the card stays mounted', async () => {
    const setVisibleJobs = vi.fn<PluginJobsApi['setVisibleJobs']>(async () => {});
    const first = jobRecord(PLUGIN_A, 'first', repo);
    let push: Parameters<PluginJobsApi['onJobUpdate']>[0] = () => {};
    const store = createJobsStore(
      {
        listJobs: async () => [first],
        onJobUpdate: (listener) => {
          push = listener;
          return () => {};
        },
        setVisibleJobs,
      },
      jobsWith([first]),
    );
    store.start();
    renderWithOpeners(
      <JobsStoreProvider value={store}>
        <PluginStoreProvider store={pluginStoreWith([withShip(PLUGIN_A)])}>
          <RepoCard entry={fx.cleanWithUpstream} now={fx.NOW} />
        </PluginStoreProvider>
      </JobsStoreProvider>,
    );
    await act(async () => {});
    expect(setVisibleJobs.mock.calls.at(-1)).toEqual([{ keys: [{ pluginPath: PLUGIN_A, jobId: 'first' }] }]);

    await act(async () => {
      push({ type: 'state', key: first, state: 'waiting' });
      store.runReplied({ ok: true, jobId: 'second', job: jobRecord(PLUGIN_A, 'second', repo) });
    });
    expect(setVisibleJobs.mock.calls.at(-1)).toEqual([{ keys: [{ pluginPath: PLUGIN_A, jobId: 'second' }] }]);

    await act(async () => void push({ type: 'state', key: { pluginPath: PLUGIN_A, jobId: 'second' }, state: 'done' }));
    expect(setVisibleJobs.mock.calls.at(-1)).toEqual([{ keys: [] }]);
  });

  it('shows the slot for a waiting job even when no enabled plugin declares repo.card', () => {
    const navOnly = { ...enabled(PLUGIN_A, [{ kind: 'nav.page' as const, id: 'overview', title: 'Overview', view: 'overview' }]), actions: [SHIP] };
    const { slot } = renderWithJobs(
      pluginStoreWith([navOnly]),
      jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], { 'job-1': decision('Review') }),
    );
    expect(waitingBadge(slot!).textContent).toBe('Ship it waits at Review');
  });

  it('shows a running job in the slot and reports it, even when no enabled plugin declares repo.card', async () => {
    const setVisibleJobs = vi.fn<PluginJobsApi['setVisibleJobs']>(async () => {});
    const navOnly = enabled(PLUGIN_A, [{ kind: 'nav.page', id: 'overview', title: 'Overview', view: 'overview' }]);
    const { slot } = renderWithJobs(pluginStoreWith([navOnly]), jobsWith([jobRecord(PLUGIN_A, 'running', repo)]), {
      setVisibleJobs,
    });
    await act(async () => {});
    expect(slot?.getAttribute('data-slot-kind')).toBe('running');
    expect(setVisibleJobs.mock.calls).toEqual([[{ keys: [{ pluginPath: PLUGIN_A, jobId: 'running' }] }]]);
  });

  it('shows no slot for a done job when no enabled plugin declares repo.card', () => {
    const navOnly = enabled(PLUGIN_A, [{ kind: 'nav.page', id: 'overview', title: 'Overview', view: 'overview' }]);
    const { slot } = renderWithJobs(pluginStoreWith([navOnly]), jobsWith([jobRecord(PLUGIN_A, 'done', repo, { state: 'done' })]));
    expect(slot).toBeNull();
  });
});

describe('RepoCard repo page links (ADR-0064 clauses 6 and 8)', () => {
  const repo = fx.cleanWithUpstream.id;

  function renderLinked(withNav = true, jobs = jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'done' })])) {
    const openRepoPage = vi.fn<OpenRepoPage>();
    const store = createJobsStore({ listJobs: async () => [], onJobUpdate: () => () => {}, setVisibleJobs: async () => {} }, jobs);
    const card = (
      <JobsStoreProvider value={store}>
        <PluginStoreProvider store={pluginStoreWith([enabled(PLUGIN_A)])}>
          <RepoCard entry={fx.cleanWithUpstream} now={fx.NOW} />
        </PluginStoreProvider>
      </JobsStoreProvider>
    );
    renderWithOpeners(withNav ? <RepoPageNavProvider value={openRepoPage}>{card}</RepoPageNavProvider> : card);
    return { openRepoPage, card: screen.getByTestId('repo-card') };
  }

  it('shows the repo name as a button named by the name, which opens the repo page for its realpath', () => {
    const { openRepoPage, card } = renderLinked();
    const name = within(card).getByRole('button', { name: fx.cleanWithUpstream.name });
    expect(name.tagName).toBe('BUTTON');
    expect(name.textContent).toBe(fx.cleanWithUpstream.name);
    fireEvent.click(name);
    expect(openRepoPage.mock.calls).toEqual([[repo]]);
  });

  it('opens the repo page on its Jobs tab from the Jobs control, which sits outside the plugin slot', () => {
    const { openRepoPage, card } = renderLinked();
    const jobs = within(card).getByRole('button', { name: 'Jobs (1)' });
    expect(within(card).getByTestId('plugin-card-slot').contains(jobs)).toBe(false);
    fireEvent.click(jobs);
    expect(openRepoPage.mock.calls).toEqual([[repo, { kind: 'jobs' }]]);
  });

  it('disables the Jobs control without a provider, keeps it with no job record, and the name button then opens nothing', () => {
    const { card } = renderLinked(false);
    expect((within(card).getByRole('button', { name: 'Jobs (1)' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(card).getByRole('button', { name: fx.cleanWithUpstream.name }));
    cleanup();

    const { card: noJobs } = renderLinked(true, jobsWith([]));
    expect((within(noJobs).getByRole('button', { name: 'Jobs (0)' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('RepoCard Jobs control (ADR-0062 clause 5)', () => {
  const repo = fx.cleanWithUpstream.id;
  const jobsStore = (jobs: JobsState) =>
    createJobsStore({ listJobs: async () => [], onJobUpdate: () => () => {}, setVisibleJobs: async () => {} }, jobs);
  const records = jobsWith([
    jobRecord(PLUGIN_A, 'running', repo),
    jobRecord(PLUGIN_A, 'done', repo, { state: 'done' }),
    // A disabled plugin's record still counts; another repo's never does.
    jobRecord(PLUGIN_C, 'cancelled', repo, { state: 'cancelled' }),
    jobRecord(PLUGIN_A, 'elsewhere', fx.dirty.id),
  ]);

  it.each<[string, PluginStore | null]>([
    ['no plugin provider', null],
    ['no plugin enabled', pluginStoreWith([])],
    ['a repo.card plugin enabled', pluginStoreWith([enabled(PLUGIN_A)])],
  ])('reads "Jobs (N)" with the repo job count with %s', (_name, plugins) => {
    const card = <RepoCard entry={fx.cleanWithUpstream} now={fx.NOW} />;
    renderWithOpeners(
      <JobsStoreProvider value={jobsStore(records)}>
        {plugins === null ? card : <PluginStoreProvider store={plugins}>{card}</PluginStoreProvider>}
      </JobsStoreProvider>,
    );
    expect(within(screen.getByTestId('repo-card')).getByTestId('repo-jobs').textContent).toBe('Jobs (3)');
  });

  it('reads "Jobs (0)" with no jobs store', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(within(card).getByTestId('repo-jobs').textContent).toBe('Jobs (0)');
  });
});

describe('RepoCard slot states (ADR-0062 clauses 2 to 6 and 11)', () => {
  const repo = fx.cleanWithUpstream.id;
  const SHIP = { id: 'ship', label: 'Ship it', scope: 'repo' as const };
  const withShip = (path: string) => ({ ...enabled(path), actions: [SHIP] });
  // Failed at app-clock time 2000, after the user last opened it at 1000.
  const failedRecord = (jobId: string) =>
    jobRecord(PLUGIN_A, jobId, repo, {
      state: 'failed',
      history: { entries: [{ actor: 'app', at: 2_000, kind: 'end', data: { outcome: 'failed' } }], dropped: 0 },
      lastOpenedAt: 1_000,
    });

  function renderState(
    plugins: PluginStore,
    jobs: JobsState,
    { entry = fx.cleanWithUpstream, runAction }: { entry?: RepoEntry; runAction?: PluginJobsApi['runAction'] } = {},
  ) {
    const openJob = vi.fn<NonNullable<PluginCardContextValue['openJob']>>();
    const store = createJobsStore({ listJobs: async () => [], onJobUpdate: () => () => {}, setVisibleJobs: async () => {} }, jobs);
    renderWithOpeners(
      <JobsStoreProvider value={store}>
        <PluginStoreProvider store={plugins} openJob={openJob} runAction={runAction}>
          <RepoCard entry={entry} now={fx.NOW} />
        </PluginStoreProvider>
      </JobsStoreProvider>,
    );
    const card = screen.getByTestId('repo-card');
    return { openJob, card, slot: within(card).getByTestId('plugin-card-slot') };
  }

  const waitingJobs = () => jobsWith([jobRecord(PLUGIN_A, 'job-1', repo, { state: 'waiting' })], { 'job-1': decision('Review') });

  it('waiting: a warning badge "<action label> waits at <decision title>" and Answer, which opens the job page', async () => {
    const { slot, openJob } = renderState(pluginStoreWith([withShip(PLUGIN_A)]), waitingJobs());
    expect(slot.getAttribute('data-slot-kind')).toBe('waiting');
    const badge = within(slot).getByTestId('waiting-job').querySelector('[data-tone]')!;
    expect(badge.textContent).toBe('Ship it waits at Review');
    expect(badge.getAttribute('data-tone')).toBe('warning');
    const answer = within(slot).getByRole('button', { name: 'Answer Ship it waits at Review' });
    expect(answer.textContent).toBe('Answer');
    await act(async () => void fireEvent.click(answer));
    expect(openJob.mock.calls).toEqual([[PLUGIN_A, 'job-1']]);
  });

  it('waiting: the card takes the edge colour a behind repo has, over its own upstream state', () => {
    renderCard(fx.behindOnly);
    const behindEdge = paintedColors(screen.getByTestId('repo-card'));
    expect(behindEdge).not.toEqual([]);
    const behindClass = screen.getByTestId('repo-card').className;
    cleanup();

    // An up-to-date repo has no edge until a job waits on it, nor for a running job.
    const upToDate = fx.upToDate.id;
    const waitingOn = (realpath: string) =>
      jobsWith([jobRecord(PLUGIN_A, 'job-1', realpath, { state: 'waiting' })], { 'job-1': decision('Review') });
    const { card: plain } = renderState(pluginStoreWith([withShip(PLUGIN_A)]), jobsWith([jobRecord(PLUGIN_A, 'job-1', upToDate)]), {
      entry: fx.upToDate,
    });
    expect(plain.getAttribute('data-slot-kind')).toBe('running');
    expect(paintedColors(plain)).toEqual([]);
    cleanup();

    const { card } = renderState(pluginStoreWith([withShip(PLUGIN_A)]), waitingOn(upToDate), { entry: fx.upToDate });
    expect(card.getAttribute('data-slot-kind')).toBe('waiting');
    expect(card.getAttribute('data-upstream-state')).toBe('upToDate');
    expect(paintedColors(card)).toEqual(behindEdge);
    expect(card.className).toBe(behindClass);
    cleanup();

    // A diverged repo, which has its own error edge, shows the warning edge while a job waits.
    const { card: divergedCard } = renderState(pluginStoreWith([withShip(PLUGIN_A)]), waitingOn(fx.diverged.id), { entry: fx.diverged });
    expect(divergedCard.getAttribute('data-upstream-state')).toBe('diverged');
    expect(paintedColors(divergedCard)).toEqual(behindEdge);
  });

  it('failed: a red badge with the action label and Open, which opens the job page', async () => {
    const { slot, openJob } = renderState(pluginStoreWith([withShip(PLUGIN_A)]), jobsWith([failedRecord('job-1')]));
    expect(slot.getAttribute('data-slot-kind')).toBe('failed');
    const badge = within(slot).getByTestId('failed-job').querySelector('[data-tone]')!;
    expect(badge.textContent).toBe('Ship it');
    expect(badge.getAttribute('data-tone')).toBe('error');
    expect((badge as HTMLElement).style.getPropertyValue('--x-backgroundColor')).toBe('var(--color-status-error-bg)');
    const open = within(slot).getByRole('button', { name: 'Open Ship it' });
    expect(open.textContent).toBe('Open');
    await act(async () => void fireEvent.click(open));
    expect(openJob.mock.calls).toEqual([[PLUGIN_A, 'job-1']]);
  });

  it('running: the action label and Watch, which opens the job page', async () => {
    const { slot, openJob } = renderState(pluginStoreWith([withShip(PLUGIN_A)]), jobsWith([jobRecord(PLUGIN_A, 'job-1', repo)]));
    expect(slot.getAttribute('data-slot-kind')).toBe('running');
    const row = within(slot).getByTestId('running-job');
    expect(row.querySelector('[data-tone]')).toBeNull();
    expect(within(row).getByTitle('Ship it').textContent).toBe('Ship it');
    const watch = within(slot).getByRole('button', { name: 'Watch Ship it' });
    expect(watch.textContent).toBe('Watch');
    await act(async () => void fireEvent.click(watch));
    expect(openJob.mock.calls).toEqual([[PLUGIN_A, 'job-1']]);
  });

  it('badge: the first card action is the main button and the second a secondary button beside it', () => {
    const plugins = pluginStoreWith(
      [withShip(PLUGIN_A)],
      [
        cardResult(
          PLUGIN_A,
          repo,
          okStatus('Alpha', [
            { label: 'Ship', target: { run: 'ship' } },
            { label: 'Details', target: { page: 'detail' } },
          ], 1),
        ),
      ],
    );
    const { slot } = renderState(plugins, jobsWith([]), { runAction: vi.fn<PluginJobsApi['runAction']>() });
    expect(slot.getAttribute('data-slot-kind')).toBe('badge');
    const buttons = within(slot).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Ship', 'Details']);
    const [main, secondary] = buttons as [HTMLElement, HTMLElement];
    // Beside each other in one row, after the badge.
    expect(main.parentElement).toBe(secondary.parentElement);
    expect(main.previousElementSibling).toBeNull();
    expect(main.parentElement?.previousElementSibling?.textContent).toBe('Alpha');
    expect(main.className).not.toBe(secondary.className);
    cleanup();

    // The same look whichever target each action has.
    const swapped = pluginStoreWith(
      [withShip(PLUGIN_A)],
      [
        cardResult(
          PLUGIN_A,
          repo,
          okStatus('Alpha', [
            { label: 'Details', target: { page: 'detail' } },
            { label: 'Ship', target: { run: 'ship' } },
          ], 1),
        ),
      ],
    );
    const { slot: swappedSlot } = renderState(swapped, jobsWith([]), { runAction: vi.fn<PluginJobsApi['runAction']>() });
    const [swappedMain, swappedSecondary] = within(swappedSlot).getAllByRole('button') as [HTMLElement, HTMLElement];
    expect(swappedMain.className).toBe(main.className);
    expect(swappedSecondary.className).toBe(secondary.className);
  });

  it('badge: a version 1 status gets a main button, while every action of a version 0 status keeps the link look', () => {
    const classes = (protocolVersion: 0 | 1) => {
      const status = okStatus(
        'Alpha',
        [
          { label: 'Details', target: { page: 'detail' } },
          { label: 'Overview', target: { page: 'overview' } },
        ],
        protocolVersion,
      );
      const { slot } = renderState(pluginStoreWith([enabled(PLUGIN_A)], [cardResult(PLUGIN_A, repo, status)]), jobsWith([]));
      const names = within(slot).getAllByRole('button').map((button) => button.className);
      cleanup();
      return names;
    };
    const [v1Main, v1Secondary] = classes(1);
    expect(v1Main).not.toBe(v1Secondary);
    expect(classes(0)).toEqual([v1Secondary, v1Secondary]);
  });

  it('badge: with one action shows only the main button', () => {
    const twoActions = okStatus(
      'Alpha',
      [
        { label: 'Details', target: { page: 'detail' } },
        { label: 'Overview', target: { page: 'overview' } },
      ],
      1,
    );
    const { slot: twoSlot } = renderState(pluginStoreWith([withShip(PLUGIN_A)], [cardResult(PLUGIN_A, repo, twoActions)]), jobsWith([]));
    const mainClass = within(twoSlot).getAllByRole('button')[0]?.className;
    cleanup();

    const plugins = pluginStoreWith(
      [withShip(PLUGIN_A)],
      [cardResult(PLUGIN_A, repo, okStatus('Alpha', [{ label: 'Details', target: { page: 'detail' } }], 1))],
    );
    const { slot } = renderState(plugins, jobsWith([]));
    const buttons = within(slot).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Details']);
    expect(buttons[0]?.className).not.toBe(slotLinkClassName());
    expect(buttons[0]?.className).toBe(mainClass);
  });

  it('"N more" lists the other jobs and plugins, with no +N text', async () => {
    const plugins = pluginStoreWith(
      [withShip(PLUGIN_A), enabled(PLUGIN_B)],
      [cardResult(PLUGIN_A, repo, okStatus('Alpha')), cardResult(PLUGIN_B, repo, okStatus('Bravo'))],
    );
    const jobs = jobsWith(
      [
        jobRecord(PLUGIN_A, 'waiting', repo, { state: 'waiting' }),
        failedRecord('failed'),
        jobRecord(PLUGIN_A, 'running', repo),
        jobRecord(PLUGIN_A, 'done', repo, { state: 'done' }),
      ],
      { waiting: decision('Review') },
    );
    const { slot, openJob } = renderState(plugins, jobs);
    expect(slot.getAttribute('data-slot-kind')).toBe('waiting');
    expect(slot.textContent).not.toMatch(/\+\d/);
    await act(async () => void fireEvent.click(within(slot).getByRole('button', { name: '4 more' })));
    const dialog = screen.getByRole('dialog', { name: 'More jobs and plugins' });
    expect(slot.contains(dialog)).toBe(false);
    const jobRows = within(dialog).getAllByTestId('more-job');
    expect(jobRows.map((row) => row.firstElementChild?.getAttribute('data-testid'))).toEqual(['failed-job', 'running-job']);
    expect(within(dialog).getAllByTestId('more-plugin').map((item) => item.firstElementChild?.textContent)).toEqual(['Alpha', 'Bravo']);
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Watch Ship it' })));
    expect(openJob.mock.calls).toEqual([[PLUGIN_A, 'running']]);
  });

  it('shows no "N more" control when nothing is behind the slot', () => {
    const { slot } = renderState(pluginStoreWith([withShip(PLUGIN_A)]), waitingJobs());
    expect(within(slot).queryByRole('button', { name: / more$/ })).toBeNull();
  });

  it("shows PluginErrorCard in the slot's container when a slot button's run returns STALE, until a new card result", async () => {
    const runAction = vi.fn<PluginJobsApi['runAction']>(async () => ({ ok: false, kind: 'STALE', message: 'The action is gone.' }));
    const declared = { id: 'ship', label: 'Ship it', scope: 'repo' as const };
    const plugins = pluginStoreWith(
      [{ ...enabled(PLUGIN_A), actions: [declared] }],
      [cardResult(PLUGIN_A, repo, okStatus('Alpha', [{ label: 'Ship', target: { run: 'ship' } }]))],
    );
    const { slot } = renderState(plugins, jobsWith([]), { runAction });
    await act(async () => void fireEvent.click(within(slot).getByRole('button', { name: 'Ship' })));
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    // The same container element, which keeps the slot height token.
    expect(screen.getByTestId('plugin-card-slot')).toBe(slot);
    const error = slot.querySelector('[data-kind]');
    expect(error?.getAttribute('data-kind')).toBe('STALE');
    expect(within(slot).queryByRole('button', { name: 'Ship' })).toBeNull();
    expect(within(slot).getByTitle('The action is gone.')).toBeTruthy();

    // A new card result for the plugin was checked again, so it shows instead.
    await act(async () => {
      plugins.scanStarted(2);
      plugins.applyResult({ ...cardResult(PLUGIN_A, repo, okStatus('Alpha again', [])), scanId: 2 });
    });
    expect(slot.querySelector('[data-kind]')).toBeNull();
    expect(within(slot).getByText('Alpha again')).toBeTruthy();
  });

  it('renders badge, waiting, failed and running in the same slot container with the slot height class', () => {
    const plugins = pluginStoreWith([withShip(PLUGIN_A)], [cardResult(PLUGIN_A, repo, okStatus('Alpha'))]);
    const ui = (jobs: JobsState) => (
      <FetchHelpProvider>
        <OpenersProvider value={openers}>
          <NotesProvider value={notes}>
            <JobsStoreProvider value={createJobsStore(null, jobs)}>
              <PluginStoreProvider store={plugins} openJob={() => {}}>
                <RepoCard entry={fx.cleanWithUpstream} now={fx.NOW} />
              </PluginStoreProvider>
            </JobsStoreProvider>
          </NotesProvider>
        </OpenersProvider>
      </FetchHelpProvider>
    );
    const view = render(ui(jobsWith([])));
    const slot = screen.getByTestId('plugin-card-slot');
    const slotClass = slot.className;
    const kinds = [];
    for (const jobs of [jobsWith([jobRecord(PLUGIN_A, 'job-1', repo)]), waitingJobs(), jobsWith([failedRecord('job-1')]), jobsWith([])]) {
      view.rerender(ui(jobs));
      expect(screen.getByTestId('plugin-card-slot')).toBe(slot);
      expect(slot.className).toBe(slotClass);
      kinds.push(slot.getAttribute('data-slot-kind'));
    }
    expect(kinds).toEqual(['running', 'waiting', 'failed', 'badge']);
  });
});
