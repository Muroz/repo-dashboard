// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GroupList,
  GroupResult,
  GroupsApi,
  ListEditResult,
  RepoGroup,
  ScanSettings,
  SettingsApi,
  Theme,
} from '../../shared/types';
import { FetchHelpProvider } from '../components/FetchHelpDialog';
import { useGroups } from '../hooks/useGroups';
import { SettingsView, type SettingsViewProps } from './Settings';

const DEFAULTS = ['node_modules', 'dist'];

type Api = SettingsApi & GroupsApi;

function fakeApi(initial: ScanSettings = { roots: ['/code'], ignorePatterns: [], skipList: [...DEFAULTS] }) {
  const saved = {
    ...structuredClone(initial),
    fetchOnRefresh: false,
    allowFastForward: false,
    showHostCounts: false,
    theme: 'system' as Theme,
    groups: [] as RepoGroup[],
  };
  const api = {
    listGroups: vi.fn(async (): Promise<GroupList> => ({ groups: saved.groups, members: [] })),
    createGroup: vi.fn(async (name: string): Promise<GroupResult> => {
      saved.groups = [...saved.groups, { id: `new-${name}`, name }];
      return { ok: true };
    }),
    renameGroup: vi.fn(async (id: string, name: string): Promise<GroupResult> => {
      saved.groups = saved.groups.map((group) => (group.id === id ? { id, name } : group));
      return { ok: true };
    }),
    deleteGroup: vi.fn(async (id: string): Promise<GroupResult> => {
      saved.groups = saved.groups.filter((group) => group.id !== id);
      return { ok: true };
    }),
    moveRepoToGroup: vi.fn(async (): Promise<GroupResult> => ({ ok: true })),
    getTheme: vi.fn(async () => saved.theme),
    setTheme: vi.fn(async (theme: Theme) => (saved.theme = theme)),
    getFetchOnRefresh: vi.fn(async () => saved.fetchOnRefresh),
    setFetchOnRefresh: vi.fn(async (on: boolean) => (saved.fetchOnRefresh = on)),
    getAllowFastForward: vi.fn(async () => saved.allowFastForward),
    setAllowFastForward: vi.fn(async (on: boolean) => (saved.allowFastForward = on)),
    getShowHostCounts: vi.fn(async () => saved.showHostCounts),
    setShowHostCounts: vi.fn(async (on: boolean) => (saved.showHostCounts = on)),
    getScanSettings: vi.fn(async () => structuredClone(saved)),
    addRootViaPicker: vi.fn(async (): Promise<string[] | null> => null),
    removeRoot: vi.fn(async (root: string) => (saved.roots = saved.roots.filter((r) => r !== root))),
    addIgnorePattern: vi.fn(async (pattern: string): Promise<ListEditResult> => {
      if (pattern.includes('[')) return { ok: false, error: 'Invalid pattern: Missing closing: "]"' };
      saved.ignorePatterns = [...saved.ignorePatterns, pattern];
      return { ok: true, list: saved.ignorePatterns };
    }),
    removeIgnorePattern: vi.fn(
      async (pattern: string) => (saved.ignorePatterns = saved.ignorePatterns.filter((p) => p !== pattern)),
    ),
    addSkipEntry: vi.fn(async (entry: string): Promise<ListEditResult> => {
      if (entry.includes('/')) return { ok: false, error: 'Enter a single folder name.' };
      saved.skipList = [...saved.skipList, entry];
      return { ok: true, list: saved.skipList };
    }),
    removeSkipEntry: vi.fn(async (entry: string) => (saved.skipList = saved.skipList.filter((e) => e !== entry))),
    resetSkipList: vi.fn(async () => (saved.skipList = [...DEFAULTS])),
  } satisfies Api;
  return { api, saved };
}

const settle = () => act(async () => {});

type Props = Omit<SettingsViewProps, 'api' | 'groups'> & { api: Api };

/** Passes Settings the state of the real `useGroups`, as the app does. */
function SettingsWithGroups(props: Props) {
  return <SettingsView {...props} groups={useGroups(props.api)} />;
}

// The app renders Settings inside its one FetchHelpProvider, as these tests do.
const renderSettings = (props: Props) => render(<SettingsWithGroups {...props} />, { wrapper: FetchHelpProvider });

async function renderView(api: Api) {
  renderSettings({ api });
  await settle();
}

const section = (name: string) => screen.getByRole('region', { name });
const items = (name: string) =>
  within(section(name))
    .queryAllByRole('listitem')
    .map((item) => item.querySelector('span')?.textContent);

function addThrough(sectionName: string, inputName: string, value: string) {
  const area = within(section(sectionName));
  fireEvent.change(area.getByRole('textbox', { name: inputName }), { target: { value } });
  fireEvent.click(area.getByRole('button', { name: 'Add' }));
}

afterEach(cleanup);

describe('Settings view', () => {
  it('shows the saved roots, patterns and skip list', async () => {
    const { api } = fakeApi({ roots: ['/code', '/work'], ignorePatterns: ['**/archive'], skipList: [...DEFAULTS] });
    await renderView(api);
    expect(items('Roots')).toEqual(['/code', '/work']);
    expect(items('Ignore patterns')).toEqual(['**/archive']);
    expect(items('Skip list')).toEqual(DEFAULTS);
  });

  it('says it is loading until settings arrive, and reports a read failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = fakeApi();
    let reject!: (reason: unknown) => void;
    api.getScanSettings.mockImplementationOnce(() => new Promise((_resolve, r) => (reject = r)));
    renderSettings({ api });
    expect(screen.getByText('Loading settings…')).toBeTruthy();
    await act(async () => reject(new Error('ipc down')));
    expect(screen.getByRole('alert').textContent).toBe('Could not read settings.');
    error.mockRestore();
  });

  describe('roots', () => {
    it('adds the picked folder from what main returns', async () => {
      const { api } = fakeApi();
      api.addRootViaPicker.mockResolvedValueOnce(['/code', '/picked']);
      await renderView(api);
      fireEvent.click(screen.getByRole('button', { name: 'Add folder…' }));
      await settle();
      expect(api.addRootViaPicker).toHaveBeenCalledTimes(1);
      expect(items('Roots')).toEqual(['/code', '/picked']);
    });

    it('changes nothing when the picker is cancelled', async () => {
      const { api } = fakeApi();
      await renderView(api);
      fireEvent.click(screen.getByRole('button', { name: 'Add folder…' }));
      await settle();
      expect(items('Roots')).toEqual(['/code']);
      expect(within(section('Roots')).queryByRole('alert')).toBeNull();
    });

    it('removes a root and shows an empty list', async () => {
      const { api } = fakeApi();
      await renderView(api);
      fireEvent.click(screen.getByRole('button', { name: 'Remove /code' }));
      await settle();
      expect(api.removeRoot).toHaveBeenCalledWith('/code');
      expect(within(section('Roots')).getByText('No roots yet.')).toBeTruthy();
    });

    it('says so when a save fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.removeRoot.mockRejectedValueOnce(new Error('disk full'));
      await renderView(api);
      fireEvent.click(screen.getByRole('button', { name: 'Remove /code' }));
      await settle();
      expect(within(section('Roots')).getByRole('alert').textContent).toMatch(/Could not save/);
      expect(items('Roots')).toEqual(['/code']);
      error.mockRestore();
    });
  });

  describe('ignore patterns', () => {
    it('says patterns are matched relative to each root', async () => {
      await renderView(fakeApi().api);
      expect(within(section('Ignore patterns')).getByText(/Patterns are matched relative to each root\./)).toBeTruthy();
    });

    it('adds a pattern and clears the input', async () => {
      const { api } = fakeApi();
      await renderView(api);
      addThrough('Ignore patterns', 'New ignore pattern', '**/archive');
      await settle();
      expect(api.addIgnorePattern).toHaveBeenCalledWith('**/archive');
      expect(items('Ignore patterns')).toEqual(['**/archive']);
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'New ignore pattern' }).value).toBe('');
    });

    it('shows main’s rejection inline, keeps the input, and clears the error on typing', async () => {
      const { api } = fakeApi();
      await renderView(api);
      addThrough('Ignore patterns', 'New ignore pattern', '**/[oops');
      await settle();
      const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'New ignore pattern' });
      const alert = within(section('Ignore patterns')).getByRole('alert');
      expect(alert.textContent).toMatch(/Missing closing/);
      expect(input.value).toBe('**/[oops');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toBe(alert.id);
      expect(within(section('Ignore patterns')).getByText('No ignore patterns.')).toBeTruthy();

      fireEvent.change(input, { target: { value: '**/fixed' } });
      expect(within(section('Ignore patterns')).queryByRole('alert')).toBeNull();
    });

    it('shows a save failure inline', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.addIgnorePattern.mockRejectedValueOnce(new Error('disk full'));
      await renderView(api);
      addThrough('Ignore patterns', 'New ignore pattern', 'a/*');
      await settle();
      expect(within(section('Ignore patterns')).getByRole('alert').textContent).toMatch(/Could not save/);
      error.mockRestore();
    });

    it('ignores a second submit while the first is in flight', async () => {
      const { api } = fakeApi();
      let resolve!: (result: ListEditResult) => void;
      api.addIgnorePattern.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await renderView(api);
      addThrough('Ignore patterns', 'New ignore pattern', 'a/*');
      const area = within(section('Ignore patterns'));
      const button = area.getByRole<HTMLButtonElement>('button', { name: 'Add' });
      expect(button.disabled).toBe(true);
      // The disabled button blocks clicks, so submit the form itself to reach the guard.
      fireEvent.submit(button.closest('form')!);
      expect(api.addIgnorePattern).toHaveBeenCalledTimes(1);

      await act(async () => resolve({ ok: true, list: ['a/*'] }));
      expect(button.disabled).toBe(false);
      expect(items('Ignore patterns')).toEqual(['a/*']);
    });

    it('removes a pattern', async () => {
      const { api } = fakeApi({ roots: [], ignorePatterns: ['a/*', 'b/*'], skipList: [] });
      await renderView(api);
      fireEvent.click(screen.getByRole('button', { name: 'Remove a/*' }));
      await settle();
      expect(items('Ignore patterns')).toEqual(['b/*']);
    });
  });

  describe('Groups', () => {
    const WORK: RepoGroup = { id: 'g1', name: 'Work' };
    const SIDE: RepoGroup = { id: 'g2', name: 'Side' };
    const area = () => within(section('Groups'));
    const click = async (name: string) => {
      fireEvent.click(area().getByRole('button', { name }));
      await settle();
    };
    const input = (name: string) => area().getByRole<HTMLInputElement>('textbox', { name });
    const type = (name: string, value: string) => fireEvent.change(input(name), { target: { value } });
    const alertText = () => area().queryByRole('alert')?.textContent;

    async function withGroups(...groups: RepoGroup[]) {
      const fake = fakeApi();
      fake.saved.groups = groups;
      await renderView(fake.api);
      return fake;
    }

    it('lists every group by name in stored order', async () => {
      await withGroups(WORK, SIDE, { id: 'g3', name: 'Archive' });
      expect(items('Groups')).toEqual(['Work', 'Side', 'Archive']);
      expect(area().queryByText('No groups yet.')).toBeNull();
    });

    it('says there are no groups only once they have loaded', async () => {
      const { api } = fakeApi();
      let resolve!: (list: GroupList) => void;
      api.listGroups.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await renderView(api);
      expect(area().queryByText('No groups yet.')).toBeNull();
      await act(async () => resolve({ groups: [], members: [] }));
      expect(area().getByText('No groups yet.')).toBeTruthy();
    });

    it('creates a group and clears the input', async () => {
      const { api } = await withGroups(WORK);
      type('New group name', 'Side');
      await click('Add group');
      expect(api.createGroup.mock.calls).toEqual([['Side']]);
      expect(items('Groups')).toEqual(['Work', 'Side']);
      expect(input('New group name').value).toBe('');
    });

    it('renames a group by id with Save', async () => {
      const { api } = await withGroups(WORK, SIDE);
      await click('Rename Side');
      const field = input('New name for Side');
      expect(field.value).toBe('Side');
      expect(document.activeElement).toBe(field);
      type('New name for Side', 'Hobby');
      await click('Save');
      expect(api.renameGroup.mock.calls).toEqual([['g2', 'Hobby']]);
      expect(items('Groups')).toEqual(['Work', 'Hobby']);
      expect(area().queryByRole('button', { name: 'Save' })).toBeNull();
    });

    it('drops the typed name and any error with Cancel', async () => {
      const { api } = await withGroups(WORK);
      api.renameGroup.mockResolvedValueOnce({ ok: false, error: 'invalid-name' });
      await click('Rename Work');
      type('New name for Work', ' ');
      await click('Save');
      expect(alertText()).toBeTruthy();
      await click('Cancel');
      expect(alertText()).toBeUndefined();
      expect(items('Groups')).toEqual(['Work']);
      expect(api.renameGroup).toHaveBeenCalledTimes(1);
      await click('Rename Work');
      expect(input('New name for Work').value).toBe('Work');
    });

    it('deletes a group by id', async () => {
      const { api } = await withGroups(WORK, SIDE);
      await click('Delete Side');
      expect(api.deleteGroup.mock.calls).toEqual([['g2']]);
      expect(items('Groups')).toEqual(['Work']);
    });

    const ERRORS = [
      { error: 'invalid-name', message: 'Enter a name of 1 to 60 characters.' },
      { error: 'duplicate-name', message: 'A group with that name already exists.' },
      { error: 'limit', message: 'You can have at most 100 groups.' },
    ] as const;

    it.each(ERRORS)('shows the $error message from a create and keeps the list and text', async ({ error, message }) => {
      const { api } = await withGroups(WORK);
      api.createGroup.mockResolvedValueOnce({ ok: false, error });
      type('New group name', 'Typed');
      await click('Add group');
      expect(alertText()).toBe(message);
      expect(items('Groups')).toEqual(['Work']);
      expect(input('New group name').value).toBe('Typed');
      expect(api.listGroups).toHaveBeenCalledTimes(1);

      type('New group name', 'Typed again');
      expect(alertText()).toBeUndefined();
    });

    it.each(ERRORS)('shows the $error message from a rename and keeps the list and text', async ({ error, message }) => {
      const { api } = await withGroups(WORK, SIDE);
      api.renameGroup.mockResolvedValueOnce({ ok: false, error });
      await click('Rename Side');
      type('New name for Side', 'Typed');
      await click('Save');
      expect(alertText()).toBe(message);
      expect(input('New name for Side').value).toBe('Typed');
      expect(api.listGroups).toHaveBeenCalledTimes(1);

      type('New name for Side', 'Typed again');
      expect(alertText()).toBeUndefined();
      await click('Cancel');
      expect(items('Groups')).toEqual(['Work', 'Side']);
    });

    it.each(['renameGroup', 'deleteGroup'] as const)(
      'says the group is gone and reloads the list when %s returns unknown-group',
      async (method) => {
        const { api, saved } = await withGroups(WORK, SIDE);
        api[method].mockResolvedValueOnce({ ok: false, error: 'unknown-group' });
        if (method === 'renameGroup') await click('Rename Side');
        saved.groups = [WORK];
        await click(method === 'renameGroup' ? 'Save' : 'Delete Side');
        expect(api.listGroups).toHaveBeenCalledTimes(2);
        expect(items('Groups')).toEqual(['Work']);
        expect(alertText()).toBe('That group no longer exists.');
      },
    );

    it('closes the edit of a group that is gone even when the reload fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = await withGroups(WORK);
      api.renameGroup.mockResolvedValueOnce({ ok: false, error: 'unknown-group' });
      api.listGroups.mockRejectedValueOnce(new Error('ipc down'));
      await click('Rename Work');
      await click('Save');
      expect(area().queryByRole('button', { name: 'Save' })).toBeNull();
      expect(alertText()).toBe('That group no longer exists.');
      error.mockRestore();
    });

    it('keeps another row’s edit open when a delete finishes', async () => {
      await withGroups(WORK, SIDE);
      await click('Rename Work');
      type('New name for Work', 'Job');
      await click('Delete Side');
      expect(input('New name for Work').value).toBe('Job');
    });

    it('ignores a second click while the first change runs', async () => {
      const { api } = await withGroups(WORK, SIDE);
      let resolve!: (result: GroupResult) => void;
      api.deleteGroup.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await click('Delete Side');
      await click('Delete Side');
      expect(api.deleteGroup).toHaveBeenCalledTimes(1);

      await act(async () => resolve({ ok: true }));
      await click('Delete Side');
      expect(api.deleteGroup).toHaveBeenCalledTimes(2);
    });

    it('says so when a save fails, and clears that on the next change', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = await withGroups(WORK);
      api.deleteGroup.mockRejectedValueOnce(new Error('disk full'));
      await click('Delete Work');
      expect(alertText()).toBe('Could not save the change. Try again.');
      expect(items('Groups')).toEqual(['Work']);

      await click('Delete Work');
      expect(alertText()).toBeUndefined();
      expect(items('Groups')).toEqual([]);
      error.mockRestore();
    });

    it('shows a group name as literal text', async () => {
      await withGroups({ id: 'g1', name: '<b>x</b>' });
      expect(items('Groups')).toEqual(['<b>x</b>']);
      expect(section('Groups').querySelector('b')).toBeNull();
    });
  });

  describe('Fetch on refresh', () => {
    const fetchSwitch = () => screen.getByRole<HTMLInputElement>('switch', { name: 'Fetch on refresh' });

    it('shows the saved value, off by default, with a line saying it contacts each remote', async () => {
      await renderView(fakeApi().api);
      expect(fetchSwitch().checked).toBe(false);
      const help = within(section('Fetch on refresh')).getByText(
        "Contacts each repo's remote on every Refresh. Automatic scans fetch too.",
      );
      expect(fetchSwitch().getAttribute('aria-describedby')).toBe(help.id);
    });

    it('reports a read failure when the saved value cannot be read', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.getFetchOnRefresh.mockRejectedValueOnce(new Error('ipc down'));
      await renderView(api);
      expect(screen.getByRole('alert').textContent).toBe('Could not read settings.');
      expect(screen.queryByRole('switch', { name: 'Fetch on refresh' })).toBeNull();
      error.mockRestore();
    });

    it('saves a toggle and shows what main saved', async () => {
      const { api, saved } = fakeApi();
      await renderView(api);
      fireEvent.click(fetchSwitch());
      await settle();
      expect(api.setFetchOnRefresh).toHaveBeenLastCalledWith(true);
      expect(saved.fetchOnRefresh).toBe(true);
      expect(fetchSwitch().checked).toBe(true);

      fireEvent.click(fetchSwitch());
      await settle();
      expect(api.setFetchOnRefresh).toHaveBeenLastCalledWith(false);
      expect(fetchSwitch().checked).toBe(false);
    });

    it('shows a saved true after a reload', async () => {
      const { api, saved } = fakeApi();
      saved.fetchOnRefresh = true;
      await renderView(api);
      expect(fetchSwitch().checked).toBe(true);
    });

    it('stays as saved and says so when the save fails, and is disabled while saving', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      let reject!: (reason: unknown) => void;
      api.setFetchOnRefresh.mockImplementationOnce(() => new Promise((_resolve, r) => (reject = r)));
      await renderView(api);
      fireEvent.click(fetchSwitch());
      expect(fetchSwitch().disabled).toBe(true);
      await act(async () => reject(new Error('disk full')));
      expect(fetchSwitch().disabled).toBe(false);
      expect(fetchSwitch().checked).toBe(false);
      expect(within(section('Fetch on refresh')).getByRole('alert').textContent).toMatch(/Could not save/);
      error.mockRestore();
    });

    describe('git access hint (ADR-0038 clause 3)', () => {
      const HINT =
        'Fetch uses your own git credentials (SSH key or credential helper) and never prompts for a password or passphrase.';

      it.each([false, true])('shows the hint and one help link after the switch when the setting is %s', async (on) => {
        const { api, saved } = fakeApi();
        saved.fetchOnRefresh = on;
        await renderView(api);
        expect(fetchSwitch().checked).toBe(on);

        const links = screen.getAllByTestId('fetch-help-link');
        expect(links).toHaveLength(1);
        const link = links[0]!;
        const hint = link.parentElement!;
        expect(hint.textContent).toBe(`${HINT} How to set up git access`);
        expect(section('Fetch on refresh').contains(hint)).toBe(true);
        expect(fetchSwitch().compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });

      it('opens the git access help dialog from the link', async () => {
        await renderView(fakeApi().api);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByTestId('fetch-help-link'));
        expect(screen.getByRole('dialog', { name: 'Set up git access before Fetch on refresh' })).toBeTruthy();
      });
    });
  });

  describe('Allow fast-forward (ADR-0009 clause 1)', () => {
    const fastForwardSwitch = () => screen.getByRole<HTMLInputElement>('switch', { name: 'Allow fast-forward' });

    it('shows the saved value, off by default, with the line saying it changes files', async () => {
      await renderView(fakeApi().api);
      expect(fastForwardSwitch().checked).toBe(false);
      const help = within(section('Allow fast-forward')).getByText(
        'Lets you fast-forward a branch that is only behind. This changes files in the repo.',
      );
      expect(fastForwardSwitch().getAttribute('aria-describedby')).toBe(help.id);
    });

    it('shows a saved true after a reload', async () => {
      const { api, saved } = fakeApi();
      saved.allowFastForward = true;
      await renderView(api);
      expect(fastForwardSwitch().checked).toBe(true);
    });

    it('saves a toggle, shows what main saved and reports it to the app', async () => {
      const { api, saved } = fakeApi();
      const onChange = vi.fn();
      renderSettings({ api, onAllowFastForwardChange: onChange });
      await settle();
      fireEvent.click(fastForwardSwitch());
      await settle();
      expect(api.setAllowFastForward).toHaveBeenLastCalledWith(true);
      expect(saved.allowFastForward).toBe(true);
      expect(fastForwardSwitch().checked).toBe(true);
      expect(onChange).toHaveBeenLastCalledWith(true);
      expect(api.setFetchOnRefresh).not.toHaveBeenCalled();

      fireEvent.click(fastForwardSwitch());
      await settle();
      expect(onChange).toHaveBeenLastCalledWith(false);
      expect(fastForwardSwitch().checked).toBe(false);
    });

    it('stays as saved and says so when the save fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      const onChange = vi.fn();
      api.setAllowFastForward.mockRejectedValueOnce(new Error('disk full'));
      renderSettings({ api, onAllowFastForwardChange: onChange });
      await settle();
      fireEvent.click(fastForwardSwitch());
      await settle();
      expect(fastForwardSwitch().checked).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
      expect(within(section('Allow fast-forward')).getByRole('alert').textContent).toMatch(/Could not save/);
      error.mockRestore();
    });
  });

  describe('Show issue and pull request counts (ADR-0043 clause 1)', () => {
    const TITLE = 'Show issue and pull request counts';
    const countsBox = () => screen.getByRole<HTMLInputElement>('switch', { name: TITLE });

    it('shows an unchecked checkbox by default, with the line saying it contacts each host', async () => {
      await renderView(fakeApi().api);
      expect(countsBox().type).toBe('checkbox');
      expect(countsBox().checked).toBe(false);
      const help = within(section(TITLE)).getByText(
        'Contacts github.com and gitlab.com for each repo hosted there, using your own git credentials without prompting.',
      );
      expect(countsBox().getAttribute('aria-describedby')).toBe(help.id);
    });

    it('shows a saved true after a reload', async () => {
      const { api, saved } = fakeApi();
      saved.showHostCounts = true;
      await renderView(api);
      expect(countsBox().checked).toBe(true);
    });

    it('saves true when checked and shows what main saved', async () => {
      const { api, saved } = fakeApi();
      await renderView(api);
      fireEvent.click(countsBox());
      await settle();
      expect(api.setShowHostCounts.mock.calls).toEqual([[true]]);
      expect(saved.showHostCounts).toBe(true);
      expect(countsBox().checked).toBe(true);
      expect(api.setFetchOnRefresh).not.toHaveBeenCalled();
      expect(api.setAllowFastForward).not.toHaveBeenCalled();

      fireEvent.click(countsBox());
      await settle();
      expect(api.setShowHostCounts).toHaveBeenLastCalledWith(false);
      expect(countsBox().checked).toBe(false);
    });

    it('stays as saved and says so when the save fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.setShowHostCounts.mockRejectedValueOnce(new Error('disk full'));
      await renderView(api);
      fireEvent.click(countsBox());
      await settle();
      expect(countsBox().checked).toBe(false);
      expect(within(section(TITLE)).getByRole('alert').textContent).toMatch(/Could not save/);
      error.mockRestore();
    });

    it('reports a read failure when the saved value cannot be read', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.getShowHostCounts.mockRejectedValueOnce(new Error('ipc down'));
      await renderView(api);
      expect(screen.getByRole('alert').textContent).toBe('Could not read settings.');
      expect(screen.queryByRole('switch', { name: TITLE })).toBeNull();
      error.mockRestore();
    });
  });

  describe('Theme (ADR-0017 clauses 8 and 9)', () => {
    const radio = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name });
    const checkedRadios = () =>
      within(screen.getByRole('radiogroup', { name: 'Theme' }))
        .getAllByRole<HTMLInputElement>('radio')
        .filter((input) => input.checked)
        .map((input) => input.value);

    it('shows the stored system setting as the checked System card', async () => {
      await renderView(fakeApi().api);
      expect(radio('System').checked).toBe(true);
      expect(checkedRadios()).toEqual(['system']);
    });

    it('shows a stored light setting as the checked Light card without saving', async () => {
      const { api, saved } = fakeApi();
      saved.theme = 'light';
      await renderView(api);
      expect(checkedRadios()).toEqual(['light']);
      expect(api.setTheme).not.toHaveBeenCalled();
    });

    it('saves { theme: "dark" } once when Dark is clicked', async () => {
      const { api, saved } = fakeApi();
      await renderView(api);
      fireEvent.click(radio('Dark'));
      await settle();
      expect(api.setTheme.mock.calls).toEqual([['dark']]);
      expect(saved.theme).toBe('dark');
      expect(checkedRadios()).toEqual(['dark']);
      expect(api.setFetchOnRefresh).not.toHaveBeenCalled();
      expect(api.setAllowFastForward).not.toHaveBeenCalled();
    });

    it.each(['light', 'system'] as const)('saves { theme: %j } and shows what main saved', async (theme) => {
      const { api, saved } = fakeApi();
      saved.theme = 'dark';
      await renderView(api);
      fireEvent.click(radio(theme === 'light' ? 'Light' : 'System'));
      await settle();
      expect(api.setTheme.mock.calls).toEqual([[theme]]);
      expect(checkedRadios()).toEqual([theme]);
    });

    it('shows what main saved, not what was clicked', async () => {
      const { api } = fakeApi();
      api.setTheme.mockResolvedValueOnce('light');
      await renderView(api);
      fireEvent.click(radio('Dark'));
      await settle();
      expect(checkedRadios()).toEqual(['light']);
    });

    it('keeps the stored card checked while saving and drops a second choice', async () => {
      const { api } = fakeApi();
      let resolve!: (theme: Theme) => void;
      api.setTheme.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await renderView(api);
      fireEvent.click(radio('Dark'));
      expect(checkedRadios()).toEqual(['system']);
      fireEvent.click(radio('Light'));
      expect(api.setTheme.mock.calls).toEqual([['dark']]);
      await act(async () => resolve('dark'));
      expect(checkedRadios()).toEqual(['dark']);

      fireEvent.click(radio('Light'));
      await settle();
      expect(api.setTheme.mock.calls).toEqual([['dark'], ['light']]);
    });

    it('stays as saved and says so when the save fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.setTheme.mockRejectedValueOnce(new Error('disk full'));
      await renderView(api);
      fireEvent.click(radio('Dark'));
      await settle();
      expect(checkedRadios()).toEqual(['system']);
      expect(within(section('Theme')).getByRole('alert').textContent).toMatch(/Could not save/);

      fireEvent.click(radio('Dark'));
      await settle();
      expect(checkedRadios()).toEqual(['dark']);
      expect(within(section('Theme')).queryByRole('alert')).toBeNull();
      error.mockRestore();
    });

    it('reports a read failure when the saved theme cannot be read', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.getTheme.mockRejectedValueOnce(new Error('ipc down'));
      await renderView(api);
      expect(screen.getByRole('alert').textContent).toBe('Could not read settings.');
      error.mockRestore();
    });
  });

  describe('skip list', () => {
    it('adds, removes and resets entries', async () => {
      const { api } = fakeApi();
      await renderView(api);
      addThrough('Skip list', 'New skip list entry', 'tmp');
      await settle();
      expect(items('Skip list')).toEqual([...DEFAULTS, 'tmp']);

      fireEvent.click(screen.getByRole('button', { name: 'Remove node_modules' }));
      await settle();
      expect(items('Skip list')).toEqual(['dist', 'tmp']);

      fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
      await settle();
      expect(api.resetSkipList).toHaveBeenCalledTimes(1);
      expect(items('Skip list')).toEqual(DEFAULTS);
    });

    it('shows a rejected entry inline', async () => {
      const { api } = fakeApi();
      await renderView(api);
      addThrough('Skip list', 'New skip list entry', 'a/b');
      await settle();
      expect(within(section('Skip list')).getByRole('alert').textContent).toBe('Enter a single folder name.');
      expect(items('Skip list')).toEqual(DEFAULTS);
    });

    it('reports a failed reset', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.resetSkipList.mockRejectedValueOnce(new Error('disk full'));
      await renderView(api);
      fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
      await settle();
      expect(within(section('Skip list')).getByRole('alert').textContent).toMatch(/Could not save/);
      error.mockRestore();
    });
  });
});
