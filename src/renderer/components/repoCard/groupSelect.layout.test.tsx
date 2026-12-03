// The card's Group select and error line, measured in Chromium: neither the
// groups, a long group name nor an error changes the card's height or the
// select's box (ADR-0019 clauses 2, 3 and 5).

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroupResult, OpenersApi, OpenResult, RepoEntry } from '../../../shared/types';
import { NotesProvider } from '../EntryNote';
import { GroupsProvider, type GroupsProviderProps } from '../GroupsProvider';
import { INSTALL_CODE_MESSAGE, OpenersProvider } from '../OpenActions';
import * as fx from './fixtures';
import { RepoCard } from './RepoCard';

afterEach(cleanup);

const openers: OpenersApi = {
  openInVSCode: vi.fn(async (): Promise<OpenResult> => ({ ok: false, code: 'ENOENT' })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

const long = 'long-'.repeat(60);
const longEntry: RepoEntry = { ...fx.severalTypes, name: long, displayPath: `~/${long}` };
const work = { id: 'g-work', name: 'Work' };

function renderCard(entry: RepoEntry, groups: GroupsProviderProps['value']['groups'], groupId?: string) {
  const value = {
    groups,
    members: groupId === undefined ? [] : [{ realpath: entry.id, groupId }],
    moveRepoToGroup: async (): Promise<GroupResult> => ({ ok: false, error: 'unknown-group' }),
  };
  render(
    <OpenersProvider value={openers}>
      <NotesProvider value={{ status: 'ready', texts: new Map(), save: vi.fn() }}>
        <GroupsProvider value={value}>
          <RepoCard entry={entry} now={fx.NOW} />
        </GroupsProvider>
      </NotesProvider>
    </OpenersProvider>,
  );
}

const select = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Group' });
const measure = () => {
  const { x, y, width, height } = select().getBoundingClientRect();
  return { card: screen.getByTestId('repo-card').offsetHeight, select: { x, y, width, height } };
};

describe('the Group select box', () => {
  it.each([
    ['a group', [work], work.id],
    ['a long group name', [{ id: 'g-long', name: long }], 'g-long'],
  ])('is the same with no groups and with %s', (_name, groups, groupId) => {
    renderCard(fx.loading, []);
    const before = measure();
    cleanup();
    renderCard(fx.loading, groups, groupId);
    expect(measure()).toEqual(before);

    const token = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
    expect(before.select.width).toBe(token('--space-8') * 5);
    expect(before.select.height).toBe(token('--row-height-sm'));
    expect(getComputedStyle(select()).textOverflow).toBe('ellipsis');
  });
});

describe("the card's error line", () => {
  it.each<[string, RepoEntry]>([
    ['a short name', fx.cleanWithUpstream],
    ['a long name and path', longEntry],
  ])('shows a whole group error on one line next to %s, and moves nothing', async (_name, entry) => {
    renderCard(entry, [work]);
    const before = measure();
    await act(async () => {
      fireEvent.change(select(), { target: { value: work.id } });
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('That group no longer exists.');
    expect(alert.scrollWidth).toBeLessThanOrEqual(alert.clientWidth);
    expect(alert.getBoundingClientRect().bottom).toBeLessThanOrEqual(select().getBoundingClientRect().top);
    expect(measure()).toEqual(before);
  });

  it('cuts a long open error on one line, keeps the buttons whole and puts the full text in title', async () => {
    renderCard(longEntry, [work]);
    const before = measure();
    const widths = () => screen.getAllByRole('button').map((button) => button.offsetWidth);
    const buttons = widths();
    await act(async () => {
      fireEvent.click(screen.getByText('Open'));
    });
    const alert = screen.getByRole('alert');
    expect(alert.title).toBe(INSTALL_CODE_MESSAGE);
    expect(alert.clientWidth).toBeGreaterThan(0);
    expect(alert.getBoundingClientRect().right).toBeLessThanOrEqual(
      screen.getByTestId('repo-card').getBoundingClientRect().right,
    );
    expect(alert.getBoundingClientRect().bottom).toBeLessThanOrEqual(select().getBoundingClientRect().top);
    expect(widths()).toEqual(buttons);
    expect(measure()).toEqual(before);
  });
});
