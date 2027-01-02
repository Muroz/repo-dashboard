// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useCallback, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroupChangeResult, GroupList } from '../../shared/types';
import { GroupsProvider, type GroupsProviderProps } from './GroupsProvider';
import { MoveToGroupDialog, type RepoRef } from './MoveToGroupDialog';
import { Button } from './patterns/Button';

afterEach(cleanup);

/** The class list a lone `Button` of `variant` renders with. */
function buttonClasses(variant: 'primary' | 'secondary'): string {
  const { container, unmount } = render(<Button variant={variant}>Sample</Button>);
  const name = container.querySelector('button')!.className;
  unmount();
  return name;
}

const WORK = { id: 'g-work', name: 'Work' };
const SIDE = { id: 'g-side', name: 'A side project' };
const REPOS: RepoRef[] = [{ realpath: '/code/a' }, { realpath: '/code/b' }, { realpath: '/code/c' }];
const PATHS = REPOS.map((repo) => repo.realpath);

const changed: GroupChangeResult = { ok: true, changeToken: null, undoMs: 0 };
const refused = (error: Extract<GroupChangeResult, { ok: false }>['error']): GroupChangeResult => ({ ok: false, error });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

/**
 * The provider's value as mocks. `stored.groups` is what main holds: `reload`
 * copies it into what the dialog shows.
 */
function fakeGroups(groups: GroupList['groups']) {
  const stored = { groups };
  const calls = {
    reload: vi.fn(),
    moveRepoToGroup: vi.fn(async (): Promise<GroupChangeResult> => changed),
    moveRepos: vi.fn(async (_realpaths: string[], _groupId: string | null): Promise<GroupChangeResult> => changed),
    createGroup: vi.fn(async (): Promise<GroupChangeResult> => changed),
    createGroupWithMembers: vi.fn(async (_name: string, _realpaths: string[]): Promise<GroupChangeResult> => changed),
    deleteGroup: vi.fn(async (): Promise<GroupChangeResult> => changed),
    renameGroup: vi.fn(async () => ({ ok: true as const })),
    moveGroup: vi.fn(async () => ({ ok: true as const })),
    undoGroupChange: vi.fn(async () => ({ ok: true as const })),
  };
  return { stored, calls };
}

type Fake = ReturnType<typeof fakeGroups>;

function Harness({ fake, repos, onOpenChange }: { fake: Fake; repos: RepoRef[]; onOpenChange: (open: boolean) => void }) {
  const [groups, setGroups] = useState(fake.stored.groups);
  const [open, setOpen] = useState(true);
  const reload = useCallback(async () => {
    await fake.calls.reload();
    setGroups(fake.stored.groups);
  }, [fake]);
  const value: GroupsProviderProps['value'] = { ...fake.calls, groups, members: [], reload };
  return (
    <GroupsProvider value={value}>
      <button type="button" data-testid="reopen" onClick={() => setOpen(true)} />
      <MoveToGroupDialog
        repos={repos}
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
      />
    </GroupsProvider>
  );
}

function renderDialog(groups: GroupList['groups'] = [WORK, SIDE], repos = REPOS) {
  const fake = fakeGroups(groups);
  const onOpenChange = vi.fn();
  render(<Harness fake={fake} repos={repos} onOpenChange={onOpenChange} />);
  return { ...fake, onOpenChange };
}

const dialog = () => screen.queryByRole('dialog');
const radios = () => within(screen.getByRole('group', { name: 'Group' })).getAllByRole('radio');
const radioNames = () => radios().map((radio) => radio.closest('label')?.textContent);
const pick = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
const nameField = () => screen.getByRole('textbox', { name: 'New group' });
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const typeName = (name: string) => fireEvent.change(nameField(), { target: { value: name } });
const moveError = () => screen.queryByTestId('move-error')?.textContent ?? null;
const nameError = () => screen.queryByTestId('new-group-error');

const noGroupsCall = (calls: Fake['calls']) => {
  for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
};

describe('MoveToGroupDialog', () => {
  it('lists Ungrouped first, then every group in stored order, and starts with nothing picked', () => {
    renderDialog([SIDE, WORK]);
    expect(radioNames()).toEqual(['Ungrouped', 'A side project', 'Work']);
    expect(radios().map((radio) => (radio as HTMLInputElement).checked)).toEqual([false, false, false]);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Move' }).disabled).toBe(true);
  });

  it.each([
    [REPOS, 'Move 3 repos to a group'],
    [REPOS.slice(0, 1), 'Move 1 repo to a group'],
  ])('puts the count of repos in its title', (repos, title) => {
    renderDialog([WORK], repos);
    expect(screen.getByRole('dialog', { name: title })).not.toBeNull();
  });

  it('shows a group name as plain text', () => {
    const name = '<img src=x>';
    renderDialog([{ id: 'g-x', name }]);
    const label = within(screen.getByRole('radio', { name }).closest('label')!).getByText(name);
    expect([...label.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
    expect(document.querySelector('img')).toBeNull();
  });

  it.each([
    ['a group', SIDE.name, SIDE.id],
    // `null`, never a stand-in id (ADR-0045 clause 8).
    ['Ungrouped', 'Ungrouped', null],
  ])('moves every repo to %s in one call, then closes', async (_name, choice, groupId) => {
    const { calls, onOpenChange } = renderDialog();
    pick(choice);
    await press('Move');
    expect(calls.moveRepos.mock.calls).toEqual([[PATHS, groupId]]);
    expect(calls.createGroupWithMembers).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(dialog()).toBeNull();
  });

  it('creates the named group with every repo in one call, then closes', async () => {
    const { calls, onOpenChange } = renderDialog();
    typeName('Clients');
    await press('Create and move');
    expect(calls.createGroupWithMembers.mock.calls).toEqual([['Clients', PATHS]]);
    expect(calls.moveRepos).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(dialog()).toBeNull();
  });

  it('offers Create and move only once the name has text', () => {
    renderDialog();
    const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create and move' });
    expect(create.disabled).toBe(true);
    typeName('   ');
    expect(create.disabled).toBe(true);
    typeName('x');
    expect(create.disabled).toBe(false);
  });

  it.each([
    ['duplicate-name', 'A group with that name already exists.'],
    ['invalid-name', 'Enter a name of 1 to 60 characters.'],
    ['limit', 'You can have at most 100 groups.'],
  ] as const)('stays open and shows a %s refusal under the New group field', async (error, message) => {
    const { calls, onOpenChange } = renderDialog();
    calls.createGroupWithMembers.mockResolvedValueOnce(refused(error));
    typeName('Work');
    await press('Create and move');
    const shown = nameError();
    expect(shown?.textContent).toBe(message);
    expect(nameField().getAttribute('aria-describedby')).toBe(shown?.id);
    expect(nameField().closest('form')?.contains(shown!)).toBe(true);
    expect(nameField().compareDocumentPosition(shown!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(moveError()).toBeNull();
    expect(dialog()).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(calls.reload).not.toHaveBeenCalled();

    typeName('Work 2');
    expect(nameError()).toBeNull();
  });

  describe.each([
    ['Move', 'moveRepos'],
    ['Create and move', 'createGroupWithMembers'],
  ] as const)('when %s is refused because the list is out of date', (button, call) => {
    const start = () => {
      if (call === 'moveRepos') pick(SIDE.name);
      else typeName('Clients');
      return press(button);
    };

    it.each([
      ['unknown-repo', 'A repo is no longer in the scan.'],
      ['unknown-group', 'That group no longer exists.'],
    ] as const)('stays open on %s, shows the error and loads the groups again', async (error, message) => {
      const fake = renderDialog();
      fake.calls[call].mockResolvedValueOnce(refused(error));
      fake.stored.groups = [WORK];
      await start();
      expect(fake.calls[call]).toHaveBeenCalledTimes(1);
      expect(moveError()).toBe(message);
      expect(nameError()).toBeNull();
      expect(fake.calls.reload).toHaveBeenCalledTimes(1);
      expect(radioNames()).toEqual(['Ungrouped', 'Work']);
      expect(dialog()).not.toBeNull();
      expect(fake.onOpenChange).not.toHaveBeenCalled();
    });

    it.each([
      ['unknown-repo', 'A repo is no longer in the scan.'],
      ['unknown-group', 'That group no longer exists.'],
    ] as const)('keeps the %s refusal and stays open when the reload after it fails', async (refusal, message) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const fake = renderDialog();
      fake.calls[call].mockResolvedValueOnce(refused(refusal));
      fake.calls.reload.mockRejectedValueOnce(new Error('ipc down'));
      await start();
      expect(fake.calls.reload).toHaveBeenCalledTimes(1);
      expect(moveError()).toBe(message);
      expect(nameError()).toBeNull();
      expect(dialog()).not.toBeNull();
      expect(fake.onOpenChange).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith('Could not load the repo groups', expect.any(Error));
      expect(screen.getByRole<HTMLButtonElement>('button', { name: button }).disabled).toBe(false);
      error.mockRestore();
    });

    it('sends nothing from either button until the reload settles', async () => {
      const fake = renderDialog();
      const reloaded = deferred<void>();
      fake.calls.reload.mockReturnValueOnce(reloaded.promise);
      fake.calls[call].mockResolvedValueOnce(refused('unknown-group'));
      await start();
      expect(fake.calls.reload).toHaveBeenCalledTimes(1);

      pick(WORK.name);
      typeName('Clients');
      const move = screen.getByRole<HTMLButtonElement>('button', { name: 'Move' });
      const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create and move' });
      expect([move.disabled, create.disabled]).toEqual([true, true]);
      await act(async () => {
        fireEvent.submit(move.form!);
        fireEvent.submit(create.form!);
      });
      expect(fake.calls.moveRepos.mock.calls.length + fake.calls.createGroupWithMembers.mock.calls.length).toBe(1);

      await act(async () => reloaded.resolve());
      expect([move.disabled, create.disabled]).toEqual([false, false]);
      await press(button);
      expect(fake.calls[call]).toHaveBeenCalledTimes(2);
    });
  });

  it('shows any other Move refusal above the buttons, not under the New group field, and reloads nothing', async () => {
    const { calls, onOpenChange } = renderDialog();
    calls.moveRepos.mockResolvedValueOnce(refused('limit'));
    pick(WORK.name);
    await press('Move');
    expect(moveError()).toBe('You can have at most 100 groups.');
    expect(nameError()).toBeNull();
    expect(calls.reload).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('has nothing to move once a reload drops the picked group', async () => {
    const { calls, stored } = renderDialog();
    pick(SIDE.name);
    calls.moveRepos.mockResolvedValueOnce(refused('unknown-repo'));
    stored.groups = [WORK];
    await press('Move');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Move' }).disabled).toBe(true);
    expect(radios().map((radio) => (radio as HTMLInputElement).checked)).toEqual([false, false]);
  });

  describe.each([
    ['Move', 'moveRepos'],
    ['Create and move', 'createGroupWithMembers'],
  ] as const)('%s', (button, call) => {
    const fill = () => (call === 'moveRepos' ? pick(WORK.name) : typeName('Clients'));

    it('stays open and says the change failed when the call rejects', async () => {
      const { calls, onOpenChange } = renderDialog();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      calls[call].mockRejectedValueOnce(new Error('disk full'));
      fill();
      await press(button);
      expect(moveError()).toBe('Could not change the group. Try again.');
      expect(nameError()).toBeNull();
      expect(calls.reload).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByRole<HTMLButtonElement>('button', { name: button }).disabled).toBe(false);
      vi.mocked(console.error).mockRestore();
    });

    it('makes one call while the first is waiting for main', async () => {
      const { calls } = renderDialog();
      const reply = deferred<GroupChangeResult>();
      calls[call].mockReturnValueOnce(reply.promise);
      fill();
      const target = screen.getByRole('button', { name: button });
      await act(async () => {
        fireEvent.click(target);
        fireEvent.click(target);
      });
      expect(calls[call]).toHaveBeenCalledTimes(1);
      await act(async () => reply.resolve(changed));
    });

    it('makes no second call when it is closed and opened again while the first waits', async () => {
      const { calls } = renderDialog();
      const reply = deferred<GroupChangeResult>();
      calls[call].mockReturnValueOnce(reply.promise);
      fill();
      await press(button);
      await press('Cancel');
      fireEvent.click(screen.getByTestId('reopen'));
      expect(dialog()).not.toBeNull();
      fill();
      const target = screen.getByRole<HTMLButtonElement>('button', { name: button });
      expect(target.disabled).toBe(true);
      await act(async () => void fireEvent.click(target));
      expect(calls[call]).toHaveBeenCalledTimes(1);

      // Once the first reply lands, the reopened dialog can send.
      await act(async () => reply.resolve(refused('limit')));
      expect(target.disabled).toBe(false);
      await press(button);
      expect(calls[call]).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ['Cancel', () => press('Cancel')],
    ['Escape', () => act(async () => void fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }))],
  ])('closes on %s and makes no groups call', async (_name, close) => {
    const { calls, onOpenChange } = renderDialog();
    pick(WORK.name);
    typeName('Clients');
    await close();
    expect(dialog()).toBeNull();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    noGroupsCall(calls);
  });

  it('renders its buttons through Button, with Move the one primary, and Cancel closes it', async () => {
    const primary = buttonClasses('primary');
    const secondary = buttonClasses('secondary');
    const { onOpenChange } = renderDialog();
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Create and move', 'Cancel', 'Move']);
    expect(buttons.map((button) => button.className)).toEqual([secondary, secondary, primary]);
    // The Dialog.Close rendered its Button child, not a button of its own.
    const cancel = buttons[1]!;
    expect(within(cancel).queryAllByRole('button')).toEqual([]);
    await act(async () => void fireEvent.click(cancel));
    expect(dialog()).toBeNull();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });

  it('ignores a reply that arrives after Cancel', async () => {
    const { calls, onOpenChange } = renderDialog();
    const reply = deferred<GroupChangeResult>();
    calls.moveRepos.mockReturnValueOnce(reply.promise);
    pick(WORK.name);
    await press('Move');
    await press('Cancel');
    await act(async () => reply.resolve(refused('unknown-group')));
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(calls.reload).not.toHaveBeenCalled();
  });
});
