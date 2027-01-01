// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GroupChangeResult,
  GroupList,
  GroupResult,
  GroupsApi,
  ListEditResult,
  PluginApprovedHashes,
  PluginChangeResult,
  PluginDescribe,
  PluginKind,
  PluginPickResult,
  PluginRecord,
  PluginReview,
  PluginsApi,
  PluginSettingField,
  PluginSettingResult,
  PluginSettingsSection,
  PluginSettingValue,
  PluginStatusLabel,
  PluginSummary,
  RepoGroup,
  ScanSettings,
  SettingsApi,
  Theme,
} from '../../shared/types';
import { PLUGIN_SETTING_FIELD_TYPES } from '../../shared/types';
import describeSchema from '../../../protocol/schemas/describe.schema.json';
import { PLUGIN_ERROR_TITLES } from '../plugins/PluginErrorCard';
import { PLUGIN_SETTING_ERRORS } from './settings/PluginSettingsSections';
import { HASHES_NOTE } from './settings/PluginsSection';
import {
  actionScopeLabel,
  BACKGROUND_PROCESSES_NOTE,
  FULL_RIGHTS_WARNING,
  PluginDetails,
  RUNS_COMMANDS_NOTE,
} from '../components/PluginDetails';
import { FetchHelpProvider } from '../components/FetchHelpDialog';
import { TriangleAlertIcon } from '../components/icons';
import { GroupsProvider } from '../components/GroupsProvider';
import { useGroups } from '../hooks/useGroups';
import { SettingsView, type SettingsViewProps } from './Settings';

const DEFAULTS = ['node_modules', 'dist'];
const CHANGED: GroupChangeResult = { ok: true, changeToken: 'change', undoMs: 10_000 };

type Api = SettingsApi & GroupsApi;

const EXE = '/Users/me/bin/flows-plugin';
const FOLDER = '/Users/me/plugins/flows';

// `PluginDescribe` types only what the runner reads. Real contributions also
// carry `title`, so these are built apart from the literal they go into.
const CONTRIBUTIONS = [
  { kind: 'repo.card', id: 'flow-badge', title: 'Flow badge', view: 'summary' },
  { kind: 'nav.page', id: 'all-flows', title: 'All flows', view: 'overview' },
];

const DESCRIBE: PluginDescribe = {
  id: 'flows',
  name: 'Flows',
  version: '1.2.0',
  protocolVersion: 0,
  contributions: CONTRIBUTIONS,
  settingsFields: [],
  capabilities: { writesFiles: false, usesNetwork: true, runsCommandsInRepos: true },
};

const reviewOf = (path: string, kind: PluginKind, describe: PluginDescribe = DESCRIBE): PluginReview => ({
  stage: 'review',
  path,
  kind,
  commandPath: kind === 'folder' ? `${path}/plugin.mjs` : path,
  result: { ok: true, value: describe },
  hashes: kind === 'folder' ? { command: 'c'.repeat(64), manifest: 'm'.repeat(64) } : { command: 'e'.repeat(64) },
});

const statusOf = (record: PluginRecord): PluginStatusLabel => {
  if (record.enabled) return 'Enabled';
  return record.approvedHashes === null ? 'Needs review' : 'Disabled';
};

/**
 * A fake `window.repoDashboard.plugins` that stores records and answers like
 * main's registry. `summaries` names a plugin from the describe set for its
 * path with `setDescribe`, else from the path's last segment, as main does.
 */
function fakePlugins(initial: PluginRecord[] = []) {
  let records = structuredClone(initial);
  const describes = new Map<string, PluginDescribe>();
  const find = (path: string) => records.find((record) => record.path === path);
  const plugins = {
    records: () => records,
    setRecords: (next: PluginRecord[]) => (records = structuredClone(next)),
    setDescribe: (path: string, describe: PluginDescribe | null) =>
      describe === null ? describes.delete(path) : describes.set(path, describe),
    list: vi.fn(async () => structuredClone(records)),
    summaries: vi.fn(async (): Promise<PluginSummary[]> =>
      records.map((record) => {
        const describe = describes.get(record.path) ?? null;
        const name = typeof describe?.name === 'string' ? describe.name : record.path.split('/').at(-1)!;
        const version = typeof describe?.version === 'string' ? describe.version : null;
        return {
          path: record.path,
          kind: record.kind,
          enabled: record.enabled,
          status: statusOf(record),
          name,
          version,
          describe: structuredClone(describe),
        };
      }),
    ),
    pick: vi.fn(async (): Promise<PluginPickResult> => ({ canceled: true })),
    review: vi.fn(async (path: string): Promise<PluginReview> => {
      const record = find(path);
      if (record === undefined) return { stage: 'refused', path, error: 'STALE', message: 'Not stored.' };
      return record.kind === 'executable' ? { stage: 'warning', path } : reviewOf(path, 'folder');
    }),
    confirmWarning: vi.fn(async (path: string): Promise<PluginReview> => reviewOf(path, 'executable')),
    approve: vi.fn(async (path: string, hashes: PluginApprovedHashes): Promise<PluginChangeResult> => {
      records = records.map((record) =>
        record.path === path ? { ...record, enabled: true, approvedHashes: hashes } : record,
      );
      return { ok: true };
    }),
    disable: vi.fn(async (path: string): Promise<PluginChangeResult> => {
      records = records.map((record) => (record.path === path ? { ...record, enabled: false } : record));
      return { ok: true };
    }),
    remove: vi.fn(async (path: string): Promise<PluginChangeResult> => {
      records = records.filter((record) => record.path !== path);
      return { ok: true };
    }),
    openLink: vi.fn(async () => ({ ok: true as const })),
    openPage: vi.fn(async () => ({ ok: false as const, kind: 'STALE' as const, message: '', stderr: '' })),
    cachedPage: vi.fn(async () => ({ entry: null })),
    contributions: vi.fn(async () => []),
    onCardResult: vi.fn(() => () => {}),
  };
  return plugins satisfies PluginsApi;
}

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
    createGroup: vi.fn(async (name: string): Promise<GroupChangeResult> => {
      saved.groups = [...saved.groups, { id: `new-${name}`, name }];
      return CHANGED;
    }),
    renameGroup: vi.fn(async (id: string, name: string): Promise<GroupResult> => {
      saved.groups = saved.groups.map((group) => (group.id === id ? { id, name } : group));
      return { ok: true };
    }),
    deleteGroup: vi.fn(async (id: string): Promise<GroupChangeResult> => {
      saved.groups = saved.groups.filter((group) => group.id !== id);
      return CHANGED;
    }),
    moveRepoToGroup: vi.fn(async (): Promise<GroupChangeResult> => CHANGED),
    moveGroup: vi.fn(async () => ({ ok: true as const })),
    moveRepos: vi.fn(async (): Promise<GroupChangeResult> => CHANGED),
    createGroupWithMembers: vi.fn(async (): Promise<GroupChangeResult> => CHANGED),
    undoGroupChange: vi.fn(async () => ({ ok: true as const })),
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
    getPluginSettingsSections: vi.fn(async (): Promise<PluginSettingsSection[]> => []),
    setPluginSettingValue: vi.fn(
      async (_path: string, _fieldId: string, value: PluginSettingValue): Promise<PluginSettingResult> => ({
        ok: true,
        value,
      }),
    ),
    plugins: fakePlugins(),
  } satisfies Api;
  return { api, saved };
}

const settle = () => act(async () => {});

type Props = Omit<SettingsViewProps, 'api' | 'groups'> & { api: Api };

/** Passes Settings the state of the real `useGroups`, inside `GroupsProvider`, as the app does. */
function SettingsWithGroups(props: Props) {
  const groups = useGroups(props.api);
  return (
    <GroupsProvider value={groups}>
      <SettingsView {...props} groups={groups} />
    </GroupsProvider>
  );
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

  it('draws every section title as a SectionHeading that names its section', async () => {
    const { api } = fakeApi();
    api.getPluginSettingsSections.mockResolvedValue([
      { pluginPath: FOLDER, title: 'Flows settings', fields: [], values: {} },
    ]);
    await renderView(api);
    const titles = [
      'Roots',
      'Ignore patterns',
      'Skip list',
      'Groups',
      'Fetch on refresh',
      'Allow fast-forward',
      'Show issue and pull request counts',
      'Theme',
      'Plugins',
      'Flows settings',
    ];
    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual(titles);
    for (const name of titles) {
      const heading = screen.getByRole('heading', { level: 2, name });
      expect(heading.dataset.testid).toBe('section-heading');
      const region = section(name);
      expect(region.tagName).toBe('SECTION');
      expect(region.getAttribute('aria-labelledby')).toBe(heading.id);
    }
  });

  it('says it is loading until settings arrive, and reports a read failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api } = fakeApi();
    let reject!: (reason: unknown) => void;
    api.getScanSettings.mockImplementationOnce(() => new Promise((_resolve, r) => (reject = r)));
    const { container } = renderSettings({ api });
    const header = () => container.firstElementChild!.firstElementChild!;
    expect(screen.getByText('Loading settings…')).toBeTruthy();
    expect(within(header() as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe('Settings');
    await act(async () => reject(new Error('ipc down')));
    expect(screen.getByRole('alert').textContent).toBe('Could not read settings.');
    expect(within(header() as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe('Settings');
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
      let resolve!: (result: GroupChangeResult) => void;
      api.deleteGroup.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await click('Delete Side');
      await click('Delete Side');
      expect(api.deleteGroup).toHaveBeenCalledTimes(1);

      await act(async () => resolve(CHANGED));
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
    const fetchSwitch = () => screen.getByRole<HTMLInputElement>('switch', { name: 'Fetch every repo on Refresh' });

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
      expect(screen.queryByRole('switch')).toBeNull();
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
    const fastForwardSwitch = () =>
      screen.getByRole<HTMLInputElement>('switch', { name: 'Let me fast-forward a branch that is only behind' });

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
    const countsBox = () => screen.getByRole<HTMLInputElement>('switch', { name: 'Show counts on repo cards' });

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
      expect(screen.queryByRole('switch')).toBeNull();
      error.mockRestore();
    });
  });

  describe('switch labels', () => {
    const SWITCHES = [
      {
        title: 'Fetch on refresh',
        label: 'Fetch every repo on Refresh',
        help: "Contacts each repo's remote on every Refresh. Automatic scans fetch too.",
        setter: 'setFetchOnRefresh',
      },
      {
        title: 'Allow fast-forward',
        label: 'Let me fast-forward a branch that is only behind',
        help: 'Lets you fast-forward a branch that is only behind. This changes files in the repo.',
        setter: 'setAllowFastForward',
      },
      {
        title: 'Show issue and pull request counts',
        label: 'Show counts on repo cards',
        help: 'Contacts github.com and gitlab.com for each repo hosted there, using your own git credentials without prompting.',
        setter: 'setShowHostCounts',
      },
    ] as const;
    const normal = (text: string | null) => (text ?? '').trim().toLowerCase();

    it.each(SWITCHES)('labels the $title switch "$label", unlike its heading', async ({ title, label, help }) => {
      await renderView(fakeApi().api);
      const region = section(title);
      const toggle = within(region).getByRole<HTMLInputElement>('switch', { name: label });
      const heading = within(region).getByRole('heading', { level: 2 });
      expect(normal(heading.textContent)).toBe(normal(title));
      expect(normal(toggle.closest('label')!.textContent)).toBe(normal(label));
      expect(normal(toggle.closest('label')!.textContent)).not.toBe(normal(heading.textContent));
      expect(toggle.getAttribute('aria-describedby')).toBe(within(region).getByText(help).id);
    });

    it.each(SWITCHES)('names $title in the error when its save fails', async ({ title, label, setter }) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api[setter].mockRejectedValueOnce(new Error('disk full'));
      await renderView(api);
      fireEvent.click(screen.getByRole('switch', { name: label }));
      await settle();
      expect(within(section(title)).getByRole('alert').textContent).toBe(`Could not save ${title}. Try again.`);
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

  describe('Plugins (ADR-0047 clauses 1, 5 and 6, ADR-0048 clause 5)', () => {
    const area = () => within(section('Plugins'));
    const click = async (name: string) => {
      fireEvent.click(area().getByRole('button', { name }));
      await settle();
    };
    /** Each row's header button, in list order. */
    const rowButtons = () =>
      Array.from(
        area().queryByRole('list', { name: 'Plugins' })?.querySelectorAll<HTMLButtonElement>(':scope > li > button') ?? [],
      );
    const rows = () => rowButtons().map((button) => button.textContent);
    /** The list item of row `index`, which holds its header and, while open, its body. */
    const rowItem = (index = 0) => rowButtons()[index]!.closest('li')!;
    const expanded = () => rowButtons().map((button) => button.getAttribute('aria-expanded'));
    /** Clicks the header of row `index`, which opens it, or closes it when open. */
    const openRow = async (index = 0) => {
      fireEvent.click(rowButtons()[index]!);
      await settle();
    };
    const details = (index = 0) => within(rowItem(index)).getByRole('group', { name: 'Plugin details' });
    const reviewPanel = (index = 0) => within(rowItem(index)).getByRole('group', { name: 'Review plugin' });
    const warningPanel = (index = 0) => within(rowItem(index)).getByRole('group', { name: 'Before this plugin runs' });
    /** The full-rights warning paragraph in an open row's body. */
    const warningOf = (body: HTMLElement) => within(body).getByTestId('plugin-warning');
    const buttonsIn = (element: HTMLElement) => within(element).getAllByRole('button').map((button) => button.textContent);
    /** The section never offers a way back, because the list never leaves the screen. */
    const expectNoBack = () => {
      expect(area().queryByRole('button', { name: 'Back' })).toBeNull();
      expect(area().queryByRole('button', { name: 'Back to plugins' })).toBeNull();
      expect(area().getByRole('list', { name: 'Plugins' })).toBeTruthy();
    };
    const EXE_NAME = 'flows-plugin';
    const FOLDER_NAME = 'flows';
    const needsReview = (path: string, kind: PluginKind): PluginRecord => ({
      path,
      kind,
      enabled: false,
      approvedHashes: null,
    });

    /** Renders Settings with `records` stored and main knowing `describes`, keyed by path. */
    async function withPlugins(records: PluginRecord[] = [], describes: Record<string, PluginDescribe> = {}) {
      const fake = fakeApi();
      fake.api.plugins.setRecords(records);
      for (const [path, describe] of Object.entries(describes)) fake.api.plugins.setDescribe(path, describe);
      await renderView(fake.api);
      return fake.api.plugins;
    }

    /** Makes `pick` store `record` and return it, as main does. */
    function picks(plugins: ReturnType<typeof fakePlugins>, record: PluginRecord) {
      plugins.pick.mockImplementationOnce(async () => {
        plugins.setRecords([...plugins.records(), record]);
        return { ok: true, plugin: record };
      });
    }

    const FORBIDDEN = /sandbox|limit|block|restrict|isolat|contain|protect|safe|monitor|filter|check|enforces/i;

    const ENABLED_EXE: PluginRecord = { path: EXE, kind: 'executable', enabled: true, approvedHashes: { command: 'e'.repeat(64) } };
    const DISABLED_FOLDER: PluginRecord = {
      path: FOLDER,
      kind: 'folder',
      enabled: false,
      approvedHashes: { command: 'c'.repeat(64), manifest: 'm' },
    };
    const MANIFEST: PluginDescribe = { ...DESCRIBE, name: 'Flows folder', version: '0.3.0', command: 'plugin.mjs' };

    it('shows each plugin as a closed row whose header holds the name, version, status and a chevron, never the path', async () => {
      // The resolved describe names the executable, the manifest the folder, and the path the bare executable.
      const plugins = await withPlugins(
        [ENABLED_EXE, DISABLED_FOLDER, needsReview('/Users/me/new-plugin', 'executable')],
        { [EXE]: DESCRIBE, [FOLDER]: MANIFEST },
      );

      expect(plugins.summaries).toHaveBeenCalledTimes(1);
      expect(rows()).toEqual(['Flows 1.2.0 Enabled', 'Flows folder 0.3.0 Disabled', 'new-plugin Needs review']);
      expect(rowButtons().map((button) => button.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON']);
      expect(expanded()).toEqual(['false', 'false', 'false']);
      for (const header of rowButtons()) {
        const chevron = header.querySelector('[data-testid="plugin-row-arrow"] svg');
        expect(chevron?.getAttribute('aria-hidden')).toBe('true');
        expect(document.getElementById(header.getAttribute('aria-controls')!)).toBe(header.nextElementSibling);
      }
      expect(area().getByRole('button', { name: 'new-plugin Needs review' })).toBe(rowButtons()[2]);
      expect(section('Plugins').textContent).not.toContain('/Users/me');
      expect(area().queryByRole('checkbox')).toBeNull();
      expect(area().queryByRole('switch')).toBeNull();
      expect(area().queryByRole('button', { name: /^(Enable|Disable|Remove|Review)$/ })).toBeNull();
      expect(section('Plugins').querySelector('input')).toBeNull();
      expectNoBack();
      // No attribute in the list holds plugin text.
      for (const element of section('Plugins').querySelectorAll('*')) {
        for (const attribute of element.attributes) expect(attribute.value).not.toMatch(/Flows|new-plugin|\/Users/);
      }
    });

    it('opens a row in place below its header, closes it on a second click, and keeps at most one row open', async () => {
      await withPlugins([ENABLED_EXE, { ...ENABLED_EXE, path: '/Users/me/bin/other' }], { [EXE]: DESCRIBE });

      await openRow(0);
      expect(expanded()).toEqual(['true', 'false']);
      expect(rows()).toEqual(['Flows 1.2.0 Enabled', 'other Enabled']);
      // The body sits in the region the header controls, right after the header.
      const header = rowButtons()[0]!;
      expect(header.nextElementSibling!.contains(details(0))).toBe(true);
      expect(within(rowItem(1)).queryByRole('group')).toBeNull();

      await openRow(1);
      expect(expanded()).toEqual(['false', 'true']);
      expect(within(rowItem(0)).queryByRole('group', { name: 'Plugin details' })).toBeNull();
      expect(within(details(1)).getByTestId('plugin-review-path').textContent).toBe('/Users/me/bin/other');
      expect(area().getAllByRole('group', { name: 'Plugin details' })).toHaveLength(1);

      await openRow(1);
      expect(expanded()).toEqual(['false', 'false']);
      expect(area().queryByRole('group', { name: 'Plugin details' })).toBeNull();
      expectNoBack();
    });

    it('shows an enabled plugin’s details with Disable and Remove, and Disable keeps the row open', async () => {
      const plugins = await withPlugins([ENABLED_EXE], {
        [EXE]: { ...DESCRIBE, protocolVersion: 1, actions: [{ id: 'build', label: 'Build', scope: 'repo' }] },
      });
      await openRow();

      const card = within(details());
      expect(card.getByTestId('plugin-details-status').textContent).toBe('Enabled');
      expect(card.getByTestId('plugin-review-path').textContent).toBe(EXE);
      expect(card.getByTestId('plugin-review-name').textContent).toBe('Flows');
      expect(card.getByTestId('plugin-review-version').textContent).toBe('1.2.0');
      expect(card.getByTestId('plugin-review-protocol-version').textContent).toBe('1');
      expect(
        Array.from(card.getByRole('list', { name: 'Where it appears' }).querySelectorAll('li'), (li) => li.textContent),
      ).toEqual(['repo.card: Flow badge', 'nav.page: All flows']);
      expect(Array.from(card.getByRole('list', { name: 'Actions' }).querySelectorAll('li'), (li) => li.textContent)).toEqual([
        'Build: One repo',
      ]);
      expect(card.getByTestId('plugin-capability-usesNetwork').textContent).toBe('Yes');
      expect(warningOf(details()).textContent).toBe(`${FULL_RIGHTS_WARNING} ${RUNS_COMMANDS_NOTE} ${BACKGROUND_PROCESSES_NOTE}`);
      expect(buttonsIn(details())).toEqual(['Disable', 'Remove']);
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      expectNoBack();

      await click('Disable');
      expect(plugins.disable.mock.calls).toEqual([[EXE]]);
      expect(expanded()).toEqual(['true']);
      // Main resolves no describe for a disabled executable, so its details shrink to path, status and Review.
      plugins.setDescribe(EXE, null);
      await openRow();
      expect(expanded()).toEqual(['false']);
      await openRow();
      expect(within(details()).getByTestId('plugin-details-status').textContent).toBe('Disabled');
      expect(buttonsIn(details())).toEqual(['Review']);
    });

    it('removes an enabled plugin from its row, and the row leaves the list', async () => {
      const changed = vi.fn();
      const { api } = fakeApi();
      api.plugins.setRecords([ENABLED_EXE]);
      api.plugins.setDescribe(EXE, DESCRIBE);
      renderSettings({ api, onPluginsChanged: changed });
      await settle();
      await openRow();
      await click('Remove');
      expect(api.plugins.remove.mock.calls).toEqual([[EXE]]);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(rows()).toEqual([]);
      expect(area().getByText('No plugins yet.')).toBeTruthy();
    });

    it.each(
      (['disable', 'remove'] as const).flatMap((verb) => [
        { verb, result: 'refused', reply: { ok: false, error: 'STALE', message: 'That plugin is no longer stored.' } as const },
        { verb, result: 'thrown', reply: new Error('ipc down') },
      ]),
    )('keeps the row open and shows why inside it when $verb is $result', async ({ verb, reply }) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const plugins = await withPlugins([ENABLED_EXE], { [EXE]: DESCRIBE });
      if (reply instanceof Error) plugins[verb].mockRejectedValueOnce(reply);
      else plugins[verb].mockResolvedValueOnce(reply);
      await openRow();
      await click(verb === 'disable' ? 'Disable' : 'Remove');
      if (reply instanceof Error) {
        expect(within(details()).getByRole('alert').textContent).toBe('Could not reach the app. Try again.');
      } else {
        const card = within(details()).getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
        expect(card.textContent).toContain('That plugin is no longer stored.');
      }
      expect(rows()).toEqual(['Flows 1.2.0 Enabled']);
      expect(expanded()).toEqual(['true']);
      expect(within(rowItem()).queryByTestId('plugin-failed-path')).toBeNull();
      expectNoBack();
      // Closing the row clears the message, so the list doesn't show it.
      await openRow();
      expect(area().queryByRole('alert')).toBeNull();
      expect(area().queryByRole('group', { name: PLUGIN_ERROR_TITLES.STALE })).toBeNull();
      error.mockRestore();
    });

    it('opens a needs-review folder on its review, which alone holds Enable', async () => {
      const plugins = await withPlugins([needsReview(FOLDER, 'folder')], { [FOLDER]: MANIFEST });
      expect(plugins.review).not.toHaveBeenCalled();
      await openRow();

      expect(plugins.review.mock.calls).toEqual([[FOLDER]]);
      const review = within(reviewPanel());
      // The fields ADR-0047 clause 6 asks for, and the hashes note.
      expect(review.getByTestId('plugin-review-name').textContent).toBe('Flows');
      expect(review.getByTestId('plugin-review-version').textContent).toBe('1.2.0');
      expect(review.getByRole('list', { name: 'Where it appears' })).toBeTruthy();
      expect(review.getByTestId('plugin-capability-usesNetwork').textContent).toBe('Yes');
      expect(warningOf(reviewPanel()).textContent).toBe(`${FULL_RIGHTS_WARNING} ${RUNS_COMMANDS_NOTE}`);
      expect(review.getByText(HASHES_NOTE)).toBeTruthy();
      expect(buttonsIn(reviewPanel())).toEqual(['Enable', 'Cancel']);
      expect(area().queryByRole('group', { name: 'Plugin details' })).toBeNull();
      expect(plugins.confirmWarning).not.toHaveBeenCalled();
      expectNoBack();
    });

    it('says it is reading the plugin while the review call for an opening row is out', async () => {
      const plugins = await withPlugins([needsReview(FOLDER, 'folder')]);
      let resolve!: (review: PluginReview) => void;
      plugins.review.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await openRow();
      expect(within(rowItem()).getByText('Reading the plugin…')).toBeTruthy();
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      await act(async () => resolve(reviewOf(FOLDER, 'folder')));
      expect(within(rowItem()).queryByText('Reading the plugin…')).toBeNull();
      expect(reviewPanel()).toBeTruthy();
    });

    it('opens a needs-review executable on the warning and its path, and runs nothing', async () => {
      const plugins = await withPlugins([needsReview(EXE, 'executable')]);
      await openRow();
      expect(plugins.review.mock.calls).toEqual([[EXE]]);
      expect(warningPanel().textContent).toBe(`${FULL_RIGHTS_WARNING}${EXE}ContinueCancel`);
      expect(warningOf(warningPanel()).textContent).toBe(FULL_RIGHTS_WARNING);
      expect(plugins.confirmWarning).not.toHaveBeenCalled();
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
    });

    it('shows only the status, the path and Review for an enabled executable main knows no describe for', async () => {
      const plugins = await withPlugins([ENABLED_EXE]);
      await openRow();
      expect(details().textContent).toBe(`StatusEnabledPath${EXE}Review`);
      expect(within(details()).queryByText(FULL_RIGHTS_WARNING, { exact: false })).toBeNull();
      expect(within(details()).queryByTestId('plugin-warning')).toBeNull();
      expect(plugins.review).not.toHaveBeenCalled();

      // Review on an executable runs the existing flow: the warning first, with nothing run.
      await click('Review');
      expect(plugins.review.mock.calls).toEqual([[EXE]]);
      expect(warningPanel()).toBeTruthy();
      expect(plugins.confirmWarning).not.toHaveBeenCalled();
    });

    it.each([
      ['Enter', '{Enter}'],
      ['Space', ' '],
    ])('opens and closes a row from the keyboard with %s, and focus stays on its header', async (_key, press) => {
      const user = userEvent.setup();
      await withPlugins([DISABLED_FOLDER, ENABLED_EXE], { [FOLDER]: MANIFEST });
      // Tab moves from the last control before the list onto each row in turn.
      const before = screen.getAllByRole('radio').at(-1)!;
      before.focus();
      await user.tab();
      expect(document.activeElement).toBe(rowButtons()[0]);
      await user.tab();
      expect(document.activeElement).toBe(rowButtons()[1]);

      await user.keyboard(press);
      await settle();
      expect(expanded()).toEqual(['false', 'true']);
      expect(document.activeElement).toBe(rowButtons()[1]);
      expect(within(details(1)).getByTestId('plugin-review-path').textContent).toBe(EXE);
      // Tab moves into the open row's body.
      await user.tab();
      expect(document.activeElement?.textContent).toBe('Review');

      await user.tab({ shift: true });
      await user.keyboard(press);
      await settle();
      expect(expanded()).toEqual(['false', 'false']);
      expect(document.activeElement).toBe(rowButtons()[1]);
    });

    it('draws the review and the details from the same component, so both show the same fields', async () => {
      const describe: PluginDescribe = {
        ...DESCRIBE,
        protocolVersion: 1,
        actions: [{ id: 'build', label: 'Build', scope: 'repo' }],
        capabilities: { writesFiles: true, usesNetwork: false, runsCommandsInRepos: true },
      };
      const plugins = await withPlugins([DISABLED_FOLDER], { [FOLDER]: describe });
      plugins.review.mockResolvedValue(reviewOf(FOLDER, 'folder', describe));

      // Every group but the status fact and the buttons comes from the shared component.
      const describedGroups = (body: HTMLElement) => {
        const groups = Array.from(body.children, (child) => child.cloneNode(true) as HTMLElement);
        groups[1]!.querySelector('[data-testid="plugin-details-status"]')?.previousElementSibling?.remove();
        groups[1]!.querySelector('[data-testid="plugin-details-status"]')?.remove();
        // Each mount makes its own label ids, so they are left out.
        for (const element of groups.flatMap((group) => [group, ...group.querySelectorAll('*')])) {
          element.removeAttribute('id');
          element.removeAttribute('aria-labelledby');
        }
        return groups.slice(0, -1).map((group) => group.outerHTML);
      };
      await openRow();
      const shownInDetails = describedGroups(details());
      await click('Review');
      const shownInReview = describedGroups(reviewPanel());
      expect(shownInReview).toEqual(shownInDetails);

      // And the shared component draws every field the review promises.
      cleanup();
      render(
        <PluginDetails title="Review plugin" path={FOLDER} describe={describe}>
          {null}
        </PluginDetails>,
      );
      const fields = within(screen.getByTestId('plugin-row-body'));
      expect(fields.getAllByRole('term').map((term) => term.textContent)).toEqual([
        'Path',
        'Name',
        'Version',
        'Protocol version',
        'Writes files',
        'Uses the network',
        'Runs commands in your repos',
      ]);
      expect(fields.getAllByRole('definition').map((value) => value.textContent)).toEqual([
        FOLDER,
        'Flows',
        '1.2.0',
        '1',
        'Yes',
        'No',
        'Yes',
      ]);
      expect(fields.getByRole('list', { name: 'Where it appears' })).toBeTruthy();
      expect(fields.getByRole('list', { name: 'Actions' }).textContent).toBe('Build: One repo');
      expect(fields.getByTestId('plugin-warning').textContent).toBe(
        `${FULL_RIGHTS_WARNING} ${RUNS_COMMANDS_NOTE} ${BACKGROUND_PROCESSES_NOTE}`,
      );
    });

    describe('the open row body (R-182, R-183)', () => {
      const V1: PluginDescribe = { ...DESCRIBE, protocolVersion: 1, actions: [{ id: 'build', label: 'Build', scope: 'repo' }] };
      const NOTES = [FULL_RIGHTS_WARNING, RUNS_COMMANDS_NOTE, BACKGROUND_PROCESSES_NOTE];

      /** Names each group after the warning: a facts group by its terms, a labelled group by its label, the last by its buttons. */
      const groupsOf = (body: HTMLElement) =>
        Array.from(body.children)
          .slice(1)
          .map((group) => {
            expect(group.getAttribute('data-testid')).toBe('plugin-group');
            if (group.tagName === 'DL') return Array.from(group.querySelectorAll(':scope > dt'), (term) => term.textContent).join(', ');
            const label = group.querySelector(':scope > h3');
            return label === null ? buttonsIn(group as HTMLElement).join(', ') : label.textContent;
          });

      it.each([
        {
          version: 'a version 1 plugin',
          describe: V1,
          groups: ['Status, Path, Name, Version, Protocol version', 'Where it appears', 'Actions', 'What the plugin says it does', 'Disable, Remove'],
        },
        {
          version: 'a version 0 plugin',
          describe: DESCRIBE,
          groups: ['Status, Path, Name, Version, Protocol version', 'Where it appears', 'What the plugin says it does', 'Disable, Remove'],
        },
      ])('holds the warning and then the groups in order, for $version', async ({ describe, groups }) => {
        await withPlugins([ENABLED_EXE], { [EXE]: describe });
        await openRow();
        expect(groupsOf(details())).toEqual(groups);
      });

      it('holds the same groups in the review, with no status and Enable in the last', async () => {
        const plugins = await withPlugins([needsReview(FOLDER, 'folder')]);
        plugins.review.mockResolvedValueOnce(reviewOf(FOLDER, 'folder', V1));
        await openRow();
        expect(groupsOf(reviewPanel())).toEqual([
          'Path, Name, Version, Protocol version',
          'Where it appears',
          'Actions',
          'What the plugin says it does',
          'Enable, Cancel',
        ]);
      });

      it.each([
        { version: 'a version 1 plugin', describe: V1, notes: NOTES },
        { version: 'a version 0 plugin', describe: DESCRIBE, notes: NOTES.slice(0, 2) },
      ])('starts with one paragraph holding the icon and the warning texts, and no other element holds them, for $version', async ({
        describe,
        notes,
      }) => {
        await withPlugins([ENABLED_EXE], { [EXE]: describe });
        await openRow();
        const first = details().firstElementChild!;
        expect(first.tagName).toBe('P');
        expect(first).toBe(warningOf(details()));
        const icon = render(<TriangleAlertIcon />).container.innerHTML;
        expect(first.querySelectorAll('svg')).toHaveLength(1);
        expect(first.querySelector('svg')!.outerHTML).toBe(icon);
        expect(first.textContent).toBe(notes.join(' '));

        const ownText = (element: Element) =>
          Array.from(element.childNodes, (node) => (node.nodeType === Node.TEXT_NODE ? node.textContent : '')).join('');
        for (const element of rowItem().querySelectorAll('*')) {
          if (NOTES.some((note) => ownText(element).includes(note))) expect(element).toBe(first);
        }
        for (const note of notes) expect(rowItem().textContent!.split(note)).toHaveLength(2);
      });

      it('shows describe fields such as a contribution title or an action label holding markup as literal text', async () => {
        await withPlugins([ENABLED_EXE], {
          [EXE]: {
            ...V1,
            contributions: [{ kind: 'repo.card', id: 'x', title: '<b>x</b>' } as PluginDescribe['contributions'][0]],
            actions: [{ id: 'bold', label: '<b>x</b>', scope: 'repo' }],
          },
        });
        await openRow();
        const body = within(details());
        expect(body.getByRole('list', { name: 'Where it appears' }).textContent).toBe('repo.card: <b>x</b>');
        expect(body.getByRole('list', { name: 'Actions' }).textContent).toBe('<b>x</b>: One repo');
        expect(rowItem().querySelector('b')).toBeNull();
      });
    });

    it('renders a hostile name, version and path in the header and the open row as literal text', async () => {
      const hostile = '<img src=x onerror="alert(1)">';
      const path = `/Users/me/${hostile}`;
      await withPlugins([{ path, kind: 'folder', enabled: true, approvedHashes: { command: 'c', manifest: 'm' } }], {
        [path]: {
          ...DESCRIBE,
          name: hostile,
          version: '<b>1</b>',
          contributions: [{ kind: '<i>k</i>', id: 'x', title: hostile } as PluginDescribe['contributions'][0]],
        },
      });

      expect(rowButtons()[0]!.textContent).toBe(`${hostile} <b>1</b> Enabled`);
      expect(section('Plugins').querySelector('img, b, i')).toBeNull();
      await openRow();
      const card = within(details());
      expect(card.getByTestId('plugin-review-path').textContent).toBe(path);
      expect(card.getByTestId('plugin-review-name').textContent).toBe(hostile);
      expect(card.getByTestId('plugin-review-version').textContent).toBe('<b>1</b>');
      expect(card.getByRole('list', { name: 'Where it appears' }).textContent).toBe(`<i>k</i>: ${hostile}`);
      expect(section('Plugins').querySelector('img, b, i')).toBeNull();
      for (const element of section('Plugins').querySelectorAll('*')) {
        for (const attribute of element.attributes) expect(attribute.value).not.toContain('<');
      }
    });

    it('says there are no plugins, and reports a list failure', async () => {
      await withPlugins();
      expect(area().getByText('No plugins yet.')).toBeTruthy();
      cleanup();

      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { api } = fakeApi();
      api.plugins.summaries.mockRejectedValueOnce(new Error('ipc down'));
      await renderView(api);
      expect(area().getByRole('alert').textContent).toBe('Could not reach the app. Try again.');
      error.mockRestore();
    });

    it('opens the new row even when the list can’t be read after the add, and clears the failure once a reload succeeds', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const plugins = await withPlugins();
      picks(plugins, needsReview(EXE, 'executable'));
      // The reload after the pick fails, and the one after Cancel succeeds.
      plugins.summaries.mockRejectedValueOnce(new Error('ipc down'));
      await click('Add plugin…');
      expect(rows()).toEqual([`${EXE_NAME} Needs review`]);
      expect(within(warningPanel()).getByTestId('plugin-warning-path').textContent).toBe(EXE);
      expect(area().getByRole('alert').textContent).toBe('Could not reach the app. Try again.');
      await click('Cancel');
      expect(area().queryByRole('alert')).toBeNull();
      expect(rows()).toEqual([`${EXE_NAME} Needs review`]);
      error.mockRestore();
    });

    it('opens an added executable on the warning and runs nothing until Continue, then enables it and shows its details', async () => {
      const plugins = await withPlugins();
      picks(plugins, needsReview(EXE, 'executable'));
      await click('Add plugin…');
      expect(plugins.pick).toHaveBeenCalledTimes(1);

      // The new row opens on the warning: only the path and the full-rights text, and nothing has run.
      expect(rows()).toEqual([`${EXE_NAME} Needs review`]);
      expect(expanded()).toEqual(['true']);
      const warning = warningPanel();
      expect(within(warning).getByTestId('plugin-warning-path').textContent).toBe(EXE);
      expect(warningOf(warning).textContent).toBe(FULL_RIGHTS_WARNING);
      expect(warning.textContent).toBe(`${FULL_RIGHTS_WARNING}${EXE}ContinueCancel`);
      expect(FULL_RIGHTS_WARNING).toBe(
        "This plugin runs with your full user rights. Repo Dashboard can't enforce anything it claims.",
      );
      expect(plugins.review.mock.calls).toEqual([[EXE]]);
      expect(plugins.confirmWarning).not.toHaveBeenCalled();
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      expectNoBack();

      await click('Continue');
      expect(plugins.confirmWarning.mock.calls).toEqual([[EXE]]);

      const review = within(reviewPanel());
      expect(review.getByTestId('plugin-review-path').textContent).toBe(EXE);
      expect(review.getByTestId('plugin-review-name').textContent).toBe('Flows');
      expect(review.getByTestId('plugin-review-version').textContent).toBe('1.2.0');
      expect(
        Array.from(review.getByRole('list', { name: 'Where it appears' }).querySelectorAll('li'), (li) => li.textContent),
      ).toEqual(['repo.card: Flow badge', 'nav.page: All flows']);
      expect(warningOf(reviewPanel()).textContent).toBe(`${FULL_RIGHTS_WARNING} ${RUNS_COMMANDS_NOTE}`);
      expect(review.getByTestId('plugin-capability-writesFiles').textContent).toBe('No');
      expect(review.getByTestId('plugin-capability-usesNetwork').textContent).toBe('Yes');
      expect(review.getByTestId('plugin-capability-runsCommandsInRepos').textContent).toBe('Yes');
      expect(review.getByText('Writes files')).toBeTruthy();
      expect(review.getByText('Uses the network')).toBeTruthy();
      expect(review.getByText('Runs commands in your repos')).toBeTruthy();
      expect(review.getByText(HASHES_NOTE)).toBeTruthy();
      expectNoBack();

      await click('Enable');
      expect(plugins.approve.mock.calls).toEqual([[EXE, { command: 'e'.repeat(64) }]]);
      expect(rows()).toEqual([`${EXE_NAME} Enabled`]);
      // The row stays open, now on its details.
      expect(expanded()).toEqual(['true']);
      expect(within(details()).getByTestId('plugin-details-status').textContent).toBe('Enabled');
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
    });

    it.each([
      { claim: 'true', capabilities: { runsCommandsInRepos: true }, row: 'Yes' },
      { claim: 'false', capabilities: { runsCommandsInRepos: false }, row: 'No' },
      { claim: 'missing', capabilities: {}, row: 'No' },
      { claim: 'no capabilities at all', capabilities: undefined, row: 'No' },
    ])('says the plugin may run commands in your repos when its claim is $claim', async ({ capabilities, row }) => {
      const plugins = await withPlugins([needsReview(FOLDER, 'folder')]);
      plugins.review.mockResolvedValueOnce(reviewOf(FOLDER, 'folder', { ...DESCRIBE, capabilities }));
      await openRow();
      const review = within(reviewPanel());
      expect(warningOf(reviewPanel()).textContent).toContain(RUNS_COMMANDS_NOTE);
      expect(RUNS_COMMANDS_NOTE).toMatch(/may run commands in your repos/);
      // The declared capability stays a separate row under the plugin's own claims.
      expect(review.getByTestId('plugin-capability-runsCommandsInRepos').textContent).toBe(row);
      expect(
        review.getByTestId('plugin-capability-runsCommandsInRepos').closest('dl')?.getAttribute('aria-label'),
      ).toBe('What the plugin says it does');
    });

    it('says the hashes cover only the command file and the manifest, and only between reviews', () => {
      expect(HASHES_NOTE).toMatch(/SHA-256 hash of the command file and, for a folder plugin, of dashboard-plugin\.json/);
      expect(HASHES_NOTE).toMatch(/No other file the plugin loads is hashed/);
      expect(HASHES_NOTE).toMatch(/between one review and the next/);
      expect(HASHES_NOTE).toMatch(/not a file swapped just before a run/);
    });

    it('closes the row from the warning with Cancel, and runs nothing', async () => {
      const plugins = await withPlugins();
      picks(plugins, needsReview(EXE, 'executable'));
      await click('Add plugin…');
      await click('Cancel');
      expect(plugins.confirmWarning).not.toHaveBeenCalled();
      expect(plugins.approve).not.toHaveBeenCalled();
      expect(rows()).toEqual([`${EXE_NAME} Needs review`]);
      expect(expanded()).toEqual(['false']);
    });

    it('opens an added folder on its review with the describe data main validated, and enables it with both hashes', async () => {
      const plugins = await withPlugins();
      picks(plugins, needsReview(FOLDER, 'folder'));
      await click('Add plugin…');
      expect(plugins.review.mock.calls).toEqual([[FOLDER]]);
      expect(plugins.confirmWarning).not.toHaveBeenCalled();
      expect(area().queryByRole('group', { name: 'Before this plugin runs' })).toBeNull();
      expect(expanded()).toEqual(['true']);
      expect(within(reviewPanel()).getByTestId('plugin-review-name').textContent).toBe('Flows');

      await click('Enable');
      expect(plugins.approve.mock.calls).toEqual([[FOLDER, { command: 'c'.repeat(64), manifest: 'm'.repeat(64) }]]);
      expect(rows()).toEqual([`${FOLDER_NAME} Enabled`]);
      expect(within(details()).getByTestId('plugin-details-status').textContent).toBe('Enabled');
    });

    it('shows the error in the new row when the review after an add throws', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const plugins = await withPlugins();
      picks(plugins, needsReview(FOLDER, 'folder'));
      plugins.review.mockRejectedValueOnce(new Error('ipc down'));
      await click('Add plugin…');
      expect(within(rowItem()).getByRole('alert').textContent).toBe('Could not reach the app. Try again.');
      expect(within(rowItem()).getByTestId('plugin-failed-path').textContent).toBe(FOLDER);
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      expectNoBack();
      error.mockRestore();
    });

    it('opens the review from a disabled row’s Review button and closes the row with Cancel', async () => {
      const plugins = await withPlugins([DISABLED_FOLDER]);
      await openRow();
      expect(plugins.review).not.toHaveBeenCalled();
      await click('Review');
      expect(plugins.review.mock.calls).toEqual([[FOLDER]]);
      expect(reviewPanel()).toBeTruthy();
      await click('Cancel');
      expect(plugins.approve).not.toHaveBeenCalled();
      expect(rows()).toEqual([`${FOLDER_NAME} Disabled`]);
      expect(expanded()).toEqual(['false']);
    });

    it('shows the error card in the row and keeps the plugin off when approve returns NEEDS_REVIEW', async () => {
      const plugins = await withPlugins([needsReview(FOLDER, 'folder')]);
      plugins.approve.mockResolvedValueOnce({
        ok: false,
        error: 'NEEDS_REVIEW',
        message: 'The plugin files are missing or changed since the review. Review the plugin again.',
      });
      await openRow();
      await click('Enable');

      const card = within(rowItem()).getByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW });
      expect(card.getAttribute('data-kind')).toBe('NEEDS_REVIEW');
      expect(card.textContent).toMatch(/changed since the review/);
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      expect(rows()).toEqual([`${FOLDER_NAME} Needs review`]);
      expect(expanded()).toEqual(['true']);
      expect(plugins.summaries).toHaveBeenCalledTimes(2);
      expect(plugins.list).not.toHaveBeenCalled();
      expectNoBack();
    });

    it('shows the error card in the row for a STALE approve', async () => {
      const plugins = await withPlugins([needsReview(FOLDER, 'folder')]);
      plugins.approve.mockResolvedValueOnce({ ok: false, error: 'STALE', message: 'Not stored.' });
      await openRow();
      await click('Enable');
      expect(within(rowItem()).getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE })).toBeTruthy();
    });

    it('shows the error card in the row with no Enable when describe fails after the warning', async () => {
      const plugins = await withPlugins([needsReview(EXE, 'executable')]);
      plugins.confirmWarning.mockResolvedValueOnce({
        stage: 'review',
        path: EXE,
        kind: 'executable',
        commandPath: EXE,
        result: { ok: false, kind: 'EXIT', message: 'The plugin exited with code 2.', stderr: 'boom' },
        hashes: { command: 'e'.repeat(64) },
      });
      await openRow();
      await click('Continue');

      const row = within(rowItem());
      expect(row.getByRole('group', { name: PLUGIN_ERROR_TITLES.EXIT }).textContent).toMatch(/exited with code 2/);
      expect(row.getByTestId('plugin-failed-path').textContent).toBe(EXE);
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      expect(plugins.approve).not.toHaveBeenCalled();
      expect(rows()).toEqual([`${EXE_NAME} Needs review`]);
      expectNoBack();
    });

    it.each([
      { call: 'confirmWarning', error: 'REFUSED', message: 'The plugin file is missing or is not an executable file.' },
      { call: 'confirmWarning', error: 'STALE', message: 'That plugin is no longer stored.' },
      { call: 'review', error: 'REFUSED', message: 'The manifest names a command outside the folder.' },
      { call: 'review', error: 'STALE', message: 'That plugin is no longer stored.' },
    ] as const)('shows the error card in the row and keeps the plugin off when $call refuses with $error', async ({ call, error, message }) => {
      const path = call === 'confirmWarning' ? EXE : FOLDER;
      const plugins = await withPlugins([needsReview(path, call === 'confirmWarning' ? 'executable' : 'folder')]);
      plugins[call].mockResolvedValueOnce({ stage: 'refused', path, error, message });
      await openRow();
      if (call === 'confirmWarning') await click('Continue');

      const row = within(rowItem());
      const card = row.getByRole('group', { name: PLUGIN_ERROR_TITLES[error] });
      expect(card.getAttribute('data-kind')).toBe(error);
      expect(card.textContent).toContain(message);
      expect(row.getByTestId('plugin-failed-path').textContent).toBe(path);
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      expect(plugins.approve).not.toHaveBeenCalled();
      expect(rows()).toEqual([`${path.split('/').at(-1)} Needs review`]);
      expectNoBack();
    });

    it.each(['review', 'confirmWarning', 'approve'] as const)('says so in the row when a %s call throws', async (call) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const kind = call === 'confirmWarning' ? 'executable' : 'folder';
      const path = kind === 'executable' ? EXE : FOLDER;
      const plugins = await withPlugins([needsReview(path, kind)]);
      plugins[call].mockRejectedValueOnce(new Error('ipc down'));
      await openRow();
      if (call === 'confirmWarning') await click('Continue');
      if (call === 'approve') await click('Enable');
      expect(within(rowItem()).getByRole('alert').textContent).toBe('Could not reach the app. Try again.');
      expect(area().queryByRole('button', { name: 'Enable' })).toBeNull();
      expectNoBack();
      error.mockRestore();
    });

    it('shows a refused pick and changes nothing on a cancelled one', async () => {
      const plugins = await withPlugins();
      await click('Add plugin…');
      expect(rows()).toEqual([]);
      expect(area().queryByRole('alert')).toBeNull();
      expect(plugins.review).not.toHaveBeenCalled();

      plugins.pick.mockResolvedValueOnce({ ok: false, message: 'That plugin is already added.' });
      await click('Add plugin…');
      expect(area().getByRole('alert').textContent).toBe('That plugin is already added.');
      expect(plugins.review).not.toHaveBeenCalled();
    });

    it('reports a pick that throws under the list', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const plugins = await withPlugins();
      plugins.pick.mockRejectedValueOnce(new Error('ipc down'));
      await click('Add plugin…');
      expect(area().getByRole('alert').textContent).toBe('Could not reach the app. Try again.');
      error.mockRestore();
    });

    it('ignores a second Add while the first pick is open', async () => {
      const plugins = await withPlugins();
      let resolve!: (result: PluginPickResult) => void;
      plugins.pick.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
      await click('Add plugin…');
      expect(area().getByRole<HTMLButtonElement>('button', { name: 'Add plugin…' }).disabled).toBe(true);
      await act(async () => resolve({ canceled: true }));
      expect(area().getByRole<HTMLButtonElement>('button', { name: 'Add plugin…' }).disabled).toBe(false);
      expect(plugins.pick).toHaveBeenCalledTimes(1);
    });

    it('disables an enabled plugin from its row, and the header then shows it as Disabled', async () => {
      const plugins = await withPlugins([ENABLED_EXE], { [EXE]: DESCRIBE });
      await openRow();
      await click('Disable');
      expect(plugins.disable.mock.calls).toEqual([[EXE]]);
      expect(within(details()).getByTestId('plugin-details-status').textContent).toBe('Disabled');
      expect(rows()).toEqual(['Flows 1.2.0 Disabled']);
    });

    it.each(['disable', 'remove'] as const)(
      'keeps the row’s buttons disabled and the row open while a %s is in flight, so its result lands in that row',
      async (verb) => {
        const plugins = await withPlugins([ENABLED_EXE, { ...ENABLED_EXE, path: '/Users/me/bin/other' }], {
          [EXE]: DESCRIBE,
        });
        let resolve!: (result: PluginChangeResult) => void;
        plugins[verb].mockImplementationOnce(() => new Promise((r) => (resolve = r)));
        await openRow();
        expect(within(details()).getAllByRole<HTMLButtonElement>('button').map((button) => button.disabled)).toEqual([
          false,
          false,
        ]);
        await click(verb === 'disable' ? 'Disable' : 'Remove');
        expect(
          within(details()).getAllByRole<HTMLButtonElement>('button').map((button) => [button.textContent, button.disabled]),
        ).toEqual([
          ['Disable', true],
          ['Remove', true],
        ]);
        // Header clicks wait for the call, so neither this row nor another opens or closes.
        await openRow(1);
        await openRow(0);
        expect(expanded()).toEqual(['true', 'false']);
        await act(async () => resolve({ ok: false, error: 'STALE', message: 'That plugin is no longer stored.' }));
        expect(within(details()).getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE }).textContent).toContain(
          'That plugin is no longer stored.',
        );
        expect(within(details()).getByRole<HTMLButtonElement>('button', { name: 'Disable' }).disabled).toBe(false);
      },
    );

    it('shows Disable and Remove for an enabled folder whose details main read from its manifest', async () => {
      await withPlugins([{ ...DISABLED_FOLDER, enabled: true }], { [FOLDER]: MANIFEST });
      expect(rows()).toEqual(['Flows folder 0.3.0 Enabled']);
      await openRow();
      expect(within(details()).getByTestId('plugin-review-name').textContent).toBe('Flows folder');
      expect(buttonsIn(details())).toEqual(['Disable', 'Remove']);
    });

    it.each(['disable', 'remove'] as const)(
      'closes the row and shows main’s message under the list when the plugin left the store before a refused %s',
      async (verb) => {
        const plugins = await withPlugins([ENABLED_EXE], { [EXE]: DESCRIBE });
        plugins[verb].mockImplementationOnce(async () => {
          plugins.setRecords([]);
          return { ok: false, error: 'STALE', message: 'That plugin is no longer stored.' };
        });
        await openRow();
        await click(verb === 'disable' ? 'Disable' : 'Remove');
        expect(area().queryByRole('group', { name: 'Plugin details' })).toBeNull();
        expect(area().getByText('No plugins yet.')).toBeTruthy();
        expect(area().getByRole('alert').textContent).toBe('That plugin is no longer stored.');
        expect(area().queryByRole('group', { name: PLUGIN_ERROR_TITLES.STALE })).toBeNull();
      },
    );

    it.each(
      (['disable', 'remove'] as const).flatMap((first) =>
        (['disable', 'remove'] as const).map((second) => ({ first, second })),
      ),
    )('clears a refused $first from the row once a $second starts, and keeps it clear when that succeeds', async ({ first, second }) => {
      const plugins = await withPlugins([ENABLED_EXE, { ...ENABLED_EXE, path: '/Users/me/bin/other' }], {
        [EXE]: DESCRIBE,
      });
      plugins[first].mockResolvedValueOnce({ ok: false, error: 'NEEDS_REVIEW', message: 'Review it again.' });
      await openRow();
      await click(first === 'disable' ? 'Disable' : 'Remove');
      expect(within(rowItem()).getByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeTruthy();

      let resolve!: () => void;
      const reply = plugins[second].getMockImplementation()!;
      plugins[second].mockImplementationOnce((path) => new Promise((r) => (resolve = () => r(reply(path)))));
      await click(second === 'disable' ? 'Disable' : 'Remove');
      // Cleared while the call is out, before main answers.
      expect(within(rowItem()).queryByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeNull();
      await act(async () => resolve());
      expect(area().queryByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeNull();
      expect(area().queryByRole('alert')).toBeNull();
      expect(rows()).toEqual(second === 'disable' ? ['Flows 1.2.0 Disabled', 'other Enabled'] : ['other Enabled']);
    });

    describe('focus after the pressed button leaves the page', () => {
      const OTHER = { ...ENABLED_EXE, path: '/Users/me/bin/other' };
      const REFUSAL = { ok: false, error: 'NEEDS_REVIEW', message: 'Review it again.' } as const;
      type Plugins = Awaited<ReturnType<typeof withPlugins>>;

      /**
       * Clicks `name` after focusing it, as a keyboard press would. A browser
       * moves focus to the body when the focused button turns disabled, and
       * jsdom does not, so the helper does it here.
       */
      const press = async (name: string) => {
        const target = area().getByRole<HTMLButtonElement>('button', { name });
        target.focus();
        fireEvent.click(target);
        if (target.disabled) target.blur();
        await settle();
      };

      it.each([
        { from: 'the warning', record: needsReview(EXE, 'executable') },
        { from: 'the review', record: needsReview(FOLDER, 'folder') },
      ])('moves focus to the row’s header when Cancel closes $from', async ({ record }) => {
        await withPlugins([record, OTHER]);
        await openRow();
        await press('Cancel');
        expect(expanded()).toEqual(['false', 'false']);
        expect(document.activeElement).toBe(rowButtons()[0]);
      });

      it.each([
        { removed: 'the first row', records: [ENABLED_EXE, OTHER], index: 0, focus: () => rowButtons()[0] },
        { removed: 'the last row', records: [OTHER, ENABLED_EXE], index: 1, focus: () => area().getByRole('button', { name: 'Add plugin…' }) },
        { removed: 'the only row', records: [ENABLED_EXE], index: 0, focus: () => area().getByRole('button', { name: 'Add plugin…' }) },
      ])('moves focus to the next row’s header, or to Add plugin, after Remove takes $removed away', async ({ records, index, focus }) => {
        await withPlugins(records, { [EXE]: DESCRIBE, [OTHER.path]: DESCRIBE });
        await openRow(index);
        await press('Remove');
        expect(rows()).toHaveLength(records.length - 1);
        expect(document.activeElement).toBe(focus());
      });

      it.each([
        { step: 'Continue', record: needsReview(EXE, 'executable'), throws: false },
        { step: 'Enable', record: needsReview(FOLDER, 'folder'), throws: false },
        { step: 'Review', record: DISABLED_FOLDER, throws: false },
        { step: 'Continue', record: needsReview(EXE, 'executable'), throws: true },
      ])('moves focus to the row’s header when $step replaces the row’s content (throws: $throws)', async ({ step, record, throws }) => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const plugins = await withPlugins([OTHER, record]);
        if (throws) plugins.confirmWarning.mockRejectedValueOnce(new Error('ipc down'));
        await openRow(1);
        await press(step);
        expect(expanded()).toEqual(['false', 'true']);
        expect(document.activeElement).toBe(rowButtons()[1]);
        error.mockRestore();
      });

      it.each([
        { name: 'Disable', when: 'main refuses it', setup: (p: Plugins) => p.disable.mockResolvedValueOnce(REFUSAL) },
        { name: 'Remove', when: 'main refuses it', setup: (p: Plugins) => p.remove.mockResolvedValueOnce(REFUSAL) },
        { name: 'Disable', when: 'the call throws', setup: (p: Plugins) => p.disable.mockRejectedValueOnce(new Error('ipc down')) },
        {
          name: 'Disable',
          when: 'it succeeds but the reload fails',
          setup: (p: Plugins) => p.summaries.mockRejectedValueOnce(new Error('ipc down')),
        },
        { name: 'Add plugin…', when: 'the pick is canceled', setup: () => undefined },
      ])('returns focus to $name, which stays in the page, when $when', async ({ name, setup }) => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const plugins = await withPlugins([ENABLED_EXE], { [EXE]: DESCRIBE });
        setup(plugins);
        await openRow();
        await press(name);
        expect(document.activeElement).toBe(area().getByRole('button', { name }));
        error.mockRestore();
      });

      it('moves focus to the row’s header when Remove succeeds but the reload after it fails', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const plugins = await withPlugins([ENABLED_EXE, OTHER], { [EXE]: DESCRIBE, [OTHER.path]: DESCRIBE });
        await openRow();
        plugins.summaries.mockRejectedValueOnce(new Error('ipc down'));
        await press('Remove');
        expect(plugins.remove).toHaveBeenCalledWith(EXE);
        expect(expanded()).toEqual(['false', 'false']);
        expect(document.activeElement).toBe(rowButtons()[0]);
        expect(area().getByRole('alert').textContent).toBe('Could not reach the app. Try again.');
        error.mockRestore();
      });
    });

    it('shows main’s refusal in the row when a disable is refused, even when the reload after it fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const plugins = await withPlugins([ENABLED_EXE], { [EXE]: DESCRIBE });
      plugins.disable.mockResolvedValueOnce({ ok: false, error: 'NEEDS_REVIEW', message: 'Review it again.' });
      plugins.summaries.mockRejectedValueOnce(new Error('ipc down'));
      await openRow();
      await click('Disable');
      const card = within(details()).getByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW });
      expect(card.textContent).toContain('Review it again.');
      expect(rows()).toEqual(['Flows 1.2.0 Enabled']);
      error.mockRestore();
    });

    it('renders hostile plugin text in the review as literal text', async () => {
      const hostile = '<img src=x onerror="alert(1)">';
      const path = `/Users/me/${hostile}`;
      const plugins = await withPlugins([needsReview(path, 'folder')]);
      plugins.review.mockResolvedValueOnce(
        reviewOf(path, 'folder', {
          ...DESCRIBE,
          name: hostile,
          version: `<b>1</b>`,
          contributions: [{ kind: '<i>repo.card</i>', id: 'x', title: hostile } as PluginDescribe['contributions'][0]],
        }),
      );
      await openRow();
      const review = within(reviewPanel());
      expect(review.getByTestId('plugin-review-path').textContent).toBe(path);
      expect(review.getByTestId('plugin-review-name').textContent).toBe(hostile);
      expect(review.getByTestId('plugin-review-version').textContent).toBe('<b>1</b>');
      expect(review.getByRole('list', { name: 'Where it appears' }).textContent).toBe(`<i>repo.card</i>: ${hostile}`);
      expect(section('Plugins').querySelector('img, b, i')).toBeNull();
    });

    describe('version 1 actions and background processes (ADR-0057 clause 14)', () => {
      const ACTIONS = [
        { id: 'build', label: 'Build', scope: 'repo' },
        { id: 'sync-all', label: 'Sync all', scope: 'none' },
      ];

      async function reviewWith(describe: PluginDescribe) {
        const plugins = await withPlugins([needsReview(FOLDER, 'folder')]);
        plugins.review.mockResolvedValueOnce(reviewOf(FOLDER, 'folder', describe));
        await openRow();
        return reviewPanel();
      }

      it('lists each action label with One repo or No repo for its scope', async () => {
        const review = within(await reviewWith({ ...DESCRIBE, protocolVersion: 1, actions: ACTIONS }));
        const list = review.getByRole('list', { name: 'Actions' });
        expect(Array.from(list.querySelectorAll('li'), (li) => li.textContent)).toEqual([
          'Build: One repo',
          'Sync all: No repo',
        ]);
        expect(within(list).getByText('Build')).toBeTruthy();
        expect(within(list).getByText('Sync all')).toBeTruthy();
        expect(within(list).getByText('One repo')).toBeTruthy();
        expect(within(list).getByText('No repo')).toBeTruthy();
        expect(within(list).queryByRole('button')).toBeNull();
      });

      it('says the plugin starts background processes', async () => {
        const review = within(await reviewWith({ ...DESCRIBE, protocolVersion: 1, actions: ACTIONS }));
        expect(review.getByTestId('plugin-warning').textContent).toContain(BACKGROUND_PROCESSES_NOTE);
        expect(BACKGROUND_PROCESSES_NOTE).toBe(
          "This plugin starts background processes that keep running after the app's call returns.",
        );
      });

      it('says a version 1 plugin with no actions has none, and still shows the background note', async () => {
        const review = within(await reviewWith({ ...DESCRIBE, protocolVersion: 1, actions: [] }));
        expect(review.queryByRole('list', { name: 'Actions' })).toBeNull();
        expect(review.getByText('None.')).toBeTruthy();
        expect(review.getByTestId('plugin-warning').textContent).toContain(BACKGROUND_PROCESSES_NOTE);
      });

      it('shows neither the actions nor the background note for a version 0 plugin, even if it lists actions', async () => {
        const review = within(await reviewWith({ ...DESCRIBE, actions: ACTIONS }));
        expect(review.queryByText(BACKGROUND_PROCESSES_NOTE, { exact: false })).toBeNull();
        expect(review.getByTestId('plugin-warning').textContent).toBe(`${FULL_RIGHTS_WARNING} ${RUNS_COMMANDS_NOTE}`);
        expect(review.queryByRole('list', { name: 'Actions' })).toBeNull();
        expect(review.queryByText('Actions')).toBeNull();
        expect(review.queryByText('Build')).toBeNull();
        expect(review.queryByText('Sync all')).toBeNull();
        expect(review.queryByText(/One repo|No repo/)).toBeNull();
      });

      it('shows an action label as literal text', async () => {
        const review = await reviewWith({
          ...DESCRIBE,
          protocolVersion: 1,
          actions: [{ id: 'bold', label: '<b>x</b>', scope: 'repo' }],
        });
        expect(within(review).getByText('<b>x</b>')).toBeTruthy();
        expect(review.querySelector('b')).toBeNull();
      });

      it.each([
        ['repo', 'One repo'],
        ['none', 'No repo'],
        ['all', ''],
        [undefined, ''],
      ])('maps a scope of %j to %j', (scope, label) => {
        expect(actionScopeLabel(scope)).toBe(label);
      });
    });

    it.each([
      { failure: 'a failed describe after the warning', kind: 'executable', stderr: true },
      { failure: 'a refusal after the warning', kind: 'executable', stderr: false },
      { failure: 'a refused review', kind: 'folder', stderr: false },
      { failure: 'a refused approve', kind: 'folder', stderr: false },
    ] as const)('renders hostile text in the row’s error card as literal text, for $failure', async ({ failure, kind, stderr }) => {
      const hostile = '<img src=x onerror="alert(1)"><b>x</b><i>y</i>';
      const path = `/Users/me/${hostile}`;
      const plugins = await withPlugins([needsReview(path, kind)]);
      if (failure === 'a failed describe after the warning') {
        plugins.confirmWarning.mockResolvedValueOnce({
          stage: 'review',
          path,
          kind,
          commandPath: path,
          result: { ok: false, kind: 'EXIT', message: hostile, stderr: hostile },
          hashes: { command: 'e'.repeat(64) },
        });
      } else if (failure === 'a refusal after the warning') {
        plugins.confirmWarning.mockResolvedValueOnce({ stage: 'refused', path, error: 'REFUSED', message: hostile });
      } else if (failure === 'a refused review') {
        plugins.review.mockResolvedValueOnce({ stage: 'refused', path, error: 'REFUSED', message: hostile });
      } else {
        plugins.approve.mockResolvedValueOnce({ ok: false, error: 'NEEDS_REVIEW', message: hostile });
      }
      await openRow();
      if (kind === 'executable') await click('Continue');
      if (failure === 'a refused approve') await click('Enable');
      if (stderr) await click('Plugin stderr');

      const row = within(rowItem());
      expect(row.getByTestId('plugin-failed-path').textContent).toBe(path);
      const card = row.getByRole('group', { name: /^Plugin / });
      expect(within(card).getByText(hostile, { selector: 'p' }).textContent).toBe(hostile);
      if (stderr) expect(card.querySelector('pre')?.textContent).toBe(hostile);
      expect(section('Plugins').querySelector('img, b, i')).toBeNull();
    });

    it('shows a missing or non-string field as blank and a missing capability as No', async () => {
      const plugins = await withPlugins([needsReview(FOLDER, 'folder')]);
      plugins.review.mockResolvedValueOnce(
        reviewOf(FOLDER, 'folder', { contributions: [], name: 7, capabilities: { usesNetwork: 'yes' } }),
      );
      await openRow();
      const review = within(reviewPanel());
      expect(review.getByTestId('plugin-review-name').textContent).toBe('');
      expect(review.getByTestId('plugin-capability-usesNetwork').textContent).toBe('No');
      expect(review.getByText('Nothing.')).toBeTruthy();
    });

    it('never says the app limits, sandboxes or checks what a plugin does, in any state of a row', async () => {
      const plugins = await withPlugins([{ ...DISABLED_FOLDER, enabled: true }]);
      const texts = [section('Plugins').textContent];
      await openRow();
      texts.push(section('Plugins').textContent);
      picks(plugins, needsReview(EXE, 'executable'));
      await click('Add plugin…');
      texts.push(section('Plugins').textContent);
      await click('Continue');
      texts.push(section('Plugins').textContent);
      plugins.approve.mockResolvedValueOnce({ ok: false, error: 'NEEDS_REVIEW', message: 'Review it again.' });
      await click('Enable');
      texts.push(section('Plugins').textContent);
      for (const text of texts) {
        // The fixed warning says the app can't enforce claims, which is the opposite of a claim.
        expect(text!.replaceAll("can't enforce", '')).not.toMatch(FORBIDDEN);
      }
    });
  });
});

describe('plugin settings sections (ADR-0049 clause 12)', () => {
  // jsdom does no layout, so it has no `scrollIntoView`, which Radix Select
  // calls on the chosen option.
  if (typeof Element.prototype.scrollIntoView !== 'function') Element.prototype.scrollIntoView = () => {};

  const SCHEMA_TYPES = describeSchema.properties.settingsFields.items.properties.type.enum as PluginSettingField['type'][];

  const sectionOf = (fields: PluginSettingField[], values: PluginSettingsSection['values'] = {}): PluginSettingsSection => ({
    pluginPath: FOLDER,
    title: 'Flows settings',
    fields,
    values,
  });

  async function renderSections(sections: PluginSettingsSection[]) {
    const { api } = fakeApi();
    api.getPluginSettingsSections.mockResolvedValue(sections);
    await renderView(api);
    return api;
  }

  // Each row names the control a field type draws, how to find it, and how
  // to change it. A field type the schema adds without a row here fails.
  const CONTROLS: Record<
    PluginSettingField['type'],
    {
      field: PluginSettingField;
      find: () => HTMLElement;
      change: (control: HTMLElement) => void;
      saved: PluginSettingValue;
      /** What the control shows: an input's text, a switch's state or the chosen option. */
      shown: (control: HTMLElement) => string | boolean | null;
    }
  > = {
    text: {
      field: { id: 'branch', label: 'Branch', type: 'text', description: 'The branch to watch.' },
      find: () => screen.getByRole('textbox', { name: 'Branch' }),
      change: (control) => {
        fireEvent.change(control, { target: { value: 'main' } });
        fireEvent.blur(control);
      },
      saved: 'main',
      shown: (control) => (control as HTMLInputElement).value,
    },
    number: {
      field: { id: 'limit', label: 'Limit', type: 'number', description: 'At most this many.' },
      find: () => screen.getByRole('spinbutton', { name: 'Limit' }),
      change: (control) => {
        fireEvent.change(control, { target: { value: '12' } });
        fireEvent.submit(control.closest('form')!);
      },
      saved: 12,
      shown: (control) => (control as HTMLInputElement).value,
    },
    boolean: {
      field: { id: 'verbose', label: 'Verbose', type: 'boolean', description: 'Print more.' },
      find: () => screen.getByRole('switch', { name: 'Verbose' }),
      change: (control) => fireEvent.click(control),
      saved: true,
      shown: (control) => (control as HTMLInputElement).checked,
    },
    select: {
      field: { id: 'mode', label: 'Mode', type: 'select', options: ['fast', 'slow'], description: 'How to run.' },
      find: () => screen.getByRole('combobox', { name: 'Mode' }),
      change: (control) => {
        fireEvent.keyDown(control, { key: 'Enter' });
        fireEvent.keyDown(screen.getByRole('option', { name: 'slow' }), { key: 'Enter' });
      },
      saved: 'slow',
      shown: (control) => control.textContent,
    },
  };

  it('has a control for exactly the field types the protocol schema lists', () => {
    expect(Object.keys(CONTROLS).sort()).toEqual([...SCHEMA_TYPES].sort());
    expect([...PLUGIN_SETTING_FIELD_TYPES].sort()).toEqual([...SCHEMA_TYPES].sort());
  });

  it.each(SCHEMA_TYPES)(
    'draws a %s field with its control, label and help text, saves a change and shows the saved value',
    async (type) => {
      const control = CONTROLS[type];
      const api = await renderSections([sectionOf([control.field])]);
      const region = section('Flows settings');
      expect(within(region).getByText(control.field.description!)).toBeTruthy();
      const element = control.find();
      expect(region.contains(element)).toBe(true);

      control.change(element);
      await settle();
      expect(api.setPluginSettingValue).toHaveBeenCalledWith(FOLDER, control.field.id, control.saved);
      expect(control.shown(control.find())).toBe(typeof control.saved === 'boolean' ? control.saved : String(control.saved));
    },
  );

  it.each([
    { name: 'text', type: 'text' as const, values: {}, typed: 'main', saved: 'main', next: 'dev' },
    { name: 'number', type: 'number' as const, values: {}, typed: '12', saved: 12, next: '13' },
    { name: 'number written unlike its stored form', type: 'number' as const, values: { limit: 12 }, typed: '12.0', saved: 12, next: '13' },
  ])('saves a $name field once when Enter is followed by blur, then saves the next edit', async ({ type, values, typed, saved, next }) => {
    const control = CONTROLS[type];
    const api = await renderSections([sectionOf([control.field], values)]);
    const input = control.find() as HTMLInputElement;
    fireEvent.change(input, { target: { value: typed } });
    // The blur comes while the first save is still on its way.
    fireEvent.submit(input.closest('form')!);
    fireEvent.blur(input);
    await settle();
    // And once it has landed.
    fireEvent.blur(input);
    await settle();
    expect(api.setPluginSettingValue).toHaveBeenCalledTimes(1);
    expect(api.setPluginSettingValue).toHaveBeenCalledWith(FOLDER, control.field.id, saved);
    expect(input.value).toBe(String(saved));

    fireEvent.change(input, { target: { value: next } });
    fireEvent.blur(input);
    await settle();
    expect(api.setPluginSettingValue).toHaveBeenCalledTimes(2);
  });

  const SIGNED = { command: 'c'.repeat(64), manifest: 'm'.repeat(64) };
  it.each([
    {
      action: 'Enable',
      record: { path: FOLDER, kind: 'folder' as const, enabled: false, approvedHashes: null },
      // A needs-review row opens on its review.
      steps: ['Enable'],
      before: [] as PluginSettingsSection[],
      after: [sectionOf([CONTROLS.text.field])],
    },
    {
      action: 'Disable',
      record: { path: FOLDER, kind: 'folder' as const, enabled: true, approvedHashes: SIGNED },
      steps: ['Disable'],
      before: [sectionOf([CONTROLS.text.field])],
      after: [] as PluginSettingsSection[],
    },
  ])('reads the sections again after $action', async ({ record, steps, before, after }) => {
    const { api } = fakeApi();
    api.plugins.setRecords([record]);
    api.plugins.setDescribe(FOLDER, DESCRIBE);
    api.getPluginSettingsSections.mockResolvedValue(before);
    await renderView(api);
    expect(screen.queryByRole('region', { name: 'Flows settings' }) !== null).toBe(before.length > 0);

    api.getPluginSettingsSections.mockResolvedValue(after);
    await act(async () => {
      fireEvent.click(within(within(section('Plugins')).getByRole('list', { name: 'Plugins' })).getByRole('button'));
    });
    for (const step of steps) {
      fireEvent.click(within(section('Plugins')).getByRole('button', { name: step }));
      await settle();
    }
    expect(screen.queryByRole('region', { name: 'Flows settings' }) !== null).toBe(after.length > 0);
  });

  it('shows the stored values it gets', async () => {
    await renderSections([
      sectionOf([CONTROLS.text.field, CONTROLS.number.field, CONTROLS.boolean.field, CONTROLS.select.field], {
        branch: 'dev',
        limit: 4,
        verbose: true,
        mode: 'fast',
      }),
    ]);
    expect((CONTROLS.text.find() as HTMLInputElement).value).toBe('dev');
    expect((CONTROLS.number.find() as HTMLInputElement).value).toBe('4');
    expect((CONTROLS.boolean.find() as HTMLInputElement).checked).toBe(true);
    expect(CONTROLS.select.find().textContent).toBe('fast');
  });

  it('draws no plugin section when no plugin is enabled', async () => {
    const { api } = fakeApi();
    api.plugins.setRecords([{ path: FOLDER, kind: 'folder', enabled: false, approvedHashes: null }]);
    // Main lists no section when no plugin is enabled.
    await renderView(api);
    expect(api.getPluginSettingsSections).toHaveBeenCalledTimes(1);
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings.at(-1)).toBe('Plugins');
    expect(headings).not.toContain('Flows settings');
  });

  it('draws one section per plugin main lists', async () => {
    await renderSections([sectionOf([CONTROLS.text.field]), { ...sectionOf([CONTROLS.boolean.field]), pluginPath: EXE, title: 'Size' }]);
    expect(within(section('Flows settings')).getByRole('textbox', { name: 'Branch' })).toBeTruthy();
    expect(within(section('Size')).getByRole('switch', { name: 'Verbose' })).toBeTruthy();
  });

  it('shows a hostile title, label, help text and option as plain text', async () => {
    const hostile = '<img src=x onerror="alert(1)"><b>bold</b>';
    await renderSections([
      {
        ...sectionOf([
          { id: 'a', label: hostile, type: 'text', description: hostile },
          { id: 'b', label: 'Pick', type: 'select', options: [hostile] },
        ]),
        title: hostile,
      },
    ]);
    const region = section(hostile);
    expect(region.querySelector('img, b')).toBeNull();
    expect(within(region).getAllByText(hostile).length).toBeGreaterThanOrEqual(3);
    expect(screen.getByRole('textbox', { name: hostile })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Pick' }), { key: 'Enter' });
    expect(screen.getByRole('option', { name: hostile })).toBeTruthy();
    expect(document.querySelector('img, b')).toBeNull();
  });

  it('lists a select option once and leaves out an empty one', async () => {
    await renderSections([sectionOf([{ id: 'mode', label: 'Mode', type: 'select', options: ['fast', '', 'fast', 'slow'] }])]);
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Mode' }), { key: 'Enter' });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['fast', 'slow']);
  });

  it('refuses an empty number field, without saving', async () => {
    const api = await renderSections([sectionOf([CONTROLS.number.field], { limit: 4 })]);
    const input = CONTROLS.number.find();
    // A browser, and jsdom, give '' for text a number input can't parse.
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    await settle();
    expect(within(section('Flows settings')).getByRole('alert').textContent).toBe('Enter a number.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(api.setPluginSettingValue).not.toHaveBeenCalled();
  });

  it('saves nothing when the input still holds the stored value', async () => {
    const api = await renderSections([sectionOf([CONTROLS.text.field], { branch: 'dev' })]);
    fireEvent.blur(CONTROLS.text.find());
    await settle();
    expect(api.setPluginSettingValue).not.toHaveBeenCalled();
  });

  it.each([
    { error: 'STALE' as const, message: PLUGIN_SETTING_ERRORS.STALE },
    { error: 'invalid-value' as const, message: PLUGIN_SETTING_ERRORS['invalid-value'] },
  ])('shows the $error refusal next to the field', async ({ error, message }) => {
    const api = await renderSections([sectionOf([CONTROLS.boolean.field])]);
    api.setPluginSettingValue.mockResolvedValueOnce({ ok: false, error });
    fireEvent.click(CONTROLS.boolean.find());
    await settle();
    expect(within(section('Flows settings')).getByRole('alert').textContent).toBe(message);
    expect((CONTROLS.boolean.find() as HTMLInputElement).checked).toBe(false);
  });

  it('shows a save failure when the call rejects', async () => {
    const api = await renderSections([sectionOf([CONTROLS.select.field])]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.setPluginSettingValue.mockRejectedValueOnce(new Error('ipc down'));
    CONTROLS.select.change(CONTROLS.select.find());
    await settle();
    expect(within(section('Flows settings')).getByRole('alert').textContent).toBe('Could not save the change. Try again.');
  });

  type SaveMock = ReturnType<typeof fakeApi>['api']['setPluginSettingValue'];
  const FAILURES = [
    { failure: 'STALE', fail: (mock: SaveMock) => mock.mockResolvedValueOnce({ ok: false, error: 'STALE' }) },
    { failure: 'invalid-value', fail: (mock: SaveMock) => mock.mockResolvedValueOnce({ ok: false, error: 'invalid-value' }) },
    { failure: 'a rejected call', fail: (mock: SaveMock) => mock.mockRejectedValueOnce(new Error('ipc down')) },
  ];
  it.each(
    (['text', 'number'] as const).flatMap((type) =>
      FAILURES.map((row) => ({ ...row, type, typed: type === 'text' ? 'main' : '12', saved: type === 'text' ? 'main' : 12 })),
    ),
  )('saves the same $type draft again after $failure', async ({ type, fail, typed, saved }) => {
    const control = CONTROLS[type];
    const api = await renderSections([sectionOf([control.field])]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fail(api.setPluginSettingValue);
    const input = control.find() as HTMLInputElement;
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.blur(input);
    await settle();
    expect(within(section('Flows settings')).getByRole('alert')).toBeTruthy();

    fireEvent.submit(input.closest('form')!);
    await settle();
    expect(api.setPluginSettingValue).toHaveBeenCalledTimes(2);
    expect(api.setPluginSettingValue).toHaveBeenLastCalledWith(FOLDER, control.field.id, saved);
    expect(within(section('Flows settings')).queryByRole('alert')).toBeNull();
    expect(input.value).toBe(String(saved));
  });

  it('shows an error in place of the sections when they cannot be read', async () => {
    const { api } = fakeApi();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.getPluginSettingsSections.mockRejectedValue(new Error('ipc down'));
    await renderView(api);
    expect(screen.getByText('Could not read plugin settings.')).toBeTruthy();
    expect(section('Plugins')).toBeTruthy();
  });

  it('reads the sections again when reloadKey changes', async () => {
    const { api } = fakeApi();
    const view = renderSettings({ api, reloadKey: 1 });
    await settle();
    api.getPluginSettingsSections.mockResolvedValue([sectionOf([CONTROLS.text.field])]);
    view.rerender(<SettingsWithGroups api={api} reloadKey={2} />);
    await settle();
    expect(section('Flows settings')).toBeTruthy();
  });
});
