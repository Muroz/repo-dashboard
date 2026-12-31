// Renders the Settings view against a fixed api, for tests that look at its
// structure rather than its edits. `src/renderer/views/Settings.test.tsx` has
// the fake that answers edits the way the main process does.

import { act, render } from '@testing-library/react';
import type { GroupsApi, PluginSettingsSection, PluginSummary, SettingsApi } from '../../../shared/types';
import { FetchHelpProvider } from '../../components/FetchHelpDialog';
import { GroupsProvider } from '../../components/GroupsProvider';
import { useGroups } from '../../hooks/useGroups';
import { SettingsView } from '../Settings';

const never = () => new Promise<never>(() => {});

export interface SettingsFixture {
  plugins?: PluginSummary[];
  pluginSections?: PluginSettingsSection[];
}

/**
 * A settings api whose `plugins.summaries` and `getPluginSettingsSections`
 * return `fixture`, whose other reads return fixed defaults, and whose writes
 * never settle.
 */
export function fixedSettingsApi({ plugins = [], pluginSections = [] }: SettingsFixture = {}): SettingsApi & GroupsApi {
  return {
    getScanSettings: async () => ({ roots: ['/code'], ignorePatterns: [], skipList: ['node_modules'] }),
    addRootViaPicker: never,
    removeRoot: never,
    addIgnorePattern: never,
    removeIgnorePattern: never,
    addSkipEntry: never,
    removeSkipEntry: never,
    resetSkipList: never,
    getFetchOnRefresh: async () => false,
    setFetchOnRefresh: never,
    getAllowFastForward: async () => false,
    setAllowFastForward: never,
    getShowHostCounts: async () => false,
    setShowHostCounts: never,
    getTheme: async () => 'system',
    setTheme: never,
    getPluginSettingsSections: async () => pluginSections,
    setPluginSettingValue: never,
    plugins: {
      list: async () => [],
      summaries: async () => plugins,
      pick: never,
      review: never,
      confirmWarning: never,
      approve: never,
      disable: never,
      remove: never,
      openLink: never,
      openPage: never,
      cachedPage: never,
      contributions: async () => [],
      onCardResult: () => () => {},
    },
    listGroups: async () => ({ groups: [], members: [] }),
    createGroup: never,
    renameGroup: never,
    deleteGroup: never,
    moveRepoToGroup: never,
    moveGroup: never,
    moveRepos: never,
    createGroupWithMembers: never,
    undoGroupChange: never,
  };
}

function SettingsWithGroups({ api }: { api: SettingsApi & GroupsApi }) {
  const groups = useGroups(api);
  return (
    <GroupsProvider value={groups}>
      <SettingsView api={api} groups={groups} />
    </GroupsProvider>
  );
}

/** Renders Settings inside the providers the app gives it, and waits for its reads. */
export async function renderFixedSettings(fixture?: SettingsFixture) {
  const view = render(<SettingsWithGroups api={fixedSettingsApi(fixture)} />, { wrapper: FetchHelpProvider });
  await act(async () => {});
  return view;
}
