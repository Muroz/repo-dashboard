// The card's Group select and error line, measured in Chromium: neither the
// groups, a long group name, the open list, the Move to group dialog nor an
// error changes the card's height or the select's box (ADR-0019 clauses 2, 3
// and 5, ADR-0045 clause 6).

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroupChangeResult, OpenersApi, OpenResult, RepoEntry } from '../../../shared/types';
import { NotesProvider } from '../EntryNote';
import { GroupsProvider, type GroupsProviderProps } from '../GroupsProvider';
import { INSTALL_CODE_MESSAGE, OpenersProvider } from '../OpenActions';
import { chooseOption, openSelect } from '../selectTesting';
import * as fx from './fixtures';
import { groupIdOf, groupOptions, NEW_GROUP_OPTION, UNGROUPED_OPTION } from './groupOptions';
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

function renderCards(entries: RepoEntry[], groups: GroupsProviderProps['value']['groups'], groupId?: string) {
  const refuse = async (): Promise<GroupChangeResult> => ({ ok: false, error: 'unknown-group' });
  const moveRepoToGroup = vi.fn(async (_realpath: string, _groupId: string | null) => refuse());
  const value: GroupsProviderProps['value'] = {
    groups,
    members: groupId === undefined ? [] : entries.map((entry) => ({ realpath: entry.id, groupId })),
    reload: async () => {},
    moveRepoToGroup,
    moveRepos: refuse,
    createGroup: refuse,
    createGroupWithMembers: refuse,
    deleteGroup: refuse,
    renameGroup: refuse,
    moveGroup: async () => ({ ok: false, error: 'unknown-group' }),
    undoGroupChange: async () => ({ ok: false, error: 'STALE' }),
  };
  render(
    <OpenersProvider value={openers}>
      <NotesProvider value={{ status: 'ready', texts: new Map(), save: vi.fn() }}>
        <GroupsProvider value={value}>
          {entries.map((entry) => (
            <RepoCard key={entry.id} entry={entry} now={fx.NOW} />
          ))}
        </GroupsProvider>
      </NotesProvider>
    </OpenersProvider>,
  );
  return { moveRepoToGroup };
}

const select = () => screen.getByRole('combobox', { name: /^Group for / });
const measure = () => {
  const { x, y, width, height } = select().getBoundingClientRect();
  return { card: screen.getByTestId('repo-card').offsetHeight, select: { x, y, width, height } };
};

describe('the Group select box', () => {
  it.each([
    ['a 3-character group name', 'Web'],
    ['a 200-character group name', 'x'.repeat(200)],
  ])('is the same with no groups and with %s', (_name, name) => {
    renderCards([fx.loading], []);
    const before = measure();
    cleanup();
    renderCards([fx.loading], [{ id: 'g-named', name }], 'g-named');
    expect(select().textContent).toBe(name);
    expect(measure()).toEqual(before);

    const token = (property: string) =>
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue(property));
    expect(before.select.width).toBe(token('--space-8') * 5);
    expect(before.select.height).toBe(token('--row-height-sm'));
    expect(getComputedStyle(screen.getByTitle(name)).textOverflow).toBe('ellipsis');
  });
});

describe('the open Group list', () => {
  it('is outside both cards, and opening and closing it changes neither height', async () => {
    renderCards([fx.cleanWithUpstream, fx.loading], [work]);
    const cards = screen.getAllByTestId('repo-card');
    const heights = () => cards.map((card) => card.getBoundingClientRect().height);
    const before = heights();
    expect(before).toHaveLength(2);

    const list = await openSelect(screen.getByRole('combobox', { name: `Group for ${fx.cleanWithUpstream.name}` }));
    expect(list.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(cards.map((card) => card.contains(list))).toEqual([false, false]);
    expect(heights()).toEqual(before);

    await act(async () => void fireEvent.keyDown(list, { key: 'Escape' }));
    expect(document.body.contains(list)).toBe(false);
    expect(heights()).toEqual(before);
  });
});

describe('the New group… item', () => {
  // Ids a hand-edited settings file could hold, chosen to look like the fixed values.
  const tricky = ['', NEW_GROUP_OPTION, UNGROUPED_OPTION, 'new-group', '__new-group__', 'group:', ':'];

  it('has an option value that no group id can give, and that differs from Ungrouped', () => {
    const options = groupOptions(tricky.map((id) => ({ id, name: `Group ${id}` })));
    expect(options.at(-1)).toEqual({ value: NEW_GROUP_OPTION, label: 'New group…' });
    expect(NEW_GROUP_OPTION).not.toBe(UNGROUPED_OPTION);
    const groupValues = options.slice(1, -1).map((option) => option.value);
    expect(groupValues).not.toContain(NEW_GROUP_OPTION);
    expect(groupValues).not.toContain(UNGROUPED_OPTION);
    expect(new Set(options.map((option) => option.value)).size).toBe(options.length);
    expect(groupValues.map(groupIdOf)).toEqual(tricky);
  });

  it("moves a group whose id is the item's own value, and opens no dialog", async () => {
    const { moveRepoToGroup } = renderCards([fx.cleanWithUpstream], [{ id: NEW_GROUP_OPTION, name: 'Clash' }]);
    await chooseOption(select(), 'Clash');
    expect(moveRepoToGroup.mock.calls).toEqual([[fx.cleanWithUpstream.id, NEW_GROUP_OPTION]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the dialog outside the card, and keeps the select box and the card height', async () => {
    renderCards([fx.cleanWithUpstream], [work], work.id);
    const before = measure();
    await chooseOption(select(), 'New group…');
    const dialog = screen.getByRole('dialog');
    expect(dialog.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(screen.getByTestId('repo-card').contains(dialog)).toBe(false);
    const trigger = () => screen.getByRole('combobox', { name: /^Group for /, hidden: true });
    expect(trigger().textContent).toBe(work.name);
    const { x, y, width, height } = trigger().getBoundingClientRect();
    expect({ card: screen.getByTestId('repo-card').offsetHeight, select: { x, y, width, height } }).toEqual(before);

    await act(async () => void fireEvent.keyDown(dialog, { key: 'Escape' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(measure()).toEqual(before);
  });
});

describe("the card's error line", () => {
  it.each<[string, RepoEntry]>([
    ['a short name', fx.cleanWithUpstream],
    ['a long name and path', longEntry],
  ])('shows a whole group error on one line next to %s, and moves nothing', async (_name, entry) => {
    renderCards([entry], [work]);
    const before = measure();
    await chooseOption(select(), work.name);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('That group no longer exists.');
    expect(alert.scrollWidth).toBeLessThanOrEqual(alert.clientWidth);
    expect(alert.getBoundingClientRect().bottom).toBeLessThanOrEqual(select().getBoundingClientRect().top);
    expect(measure()).toEqual(before);
  });

  it('cuts a long open error on one line, keeps the buttons whole and puts the full text in title', async () => {
    renderCards([longEntry], [work]);
    const before = measure();
    // The name is a button too, but it gives way to the error by design.
    const widths = () =>
      screen
        .getAllByRole('button')
        .filter((button) => button.dataset['testid'] !== 'repo-name')
        .map((button) => button.offsetWidth);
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
