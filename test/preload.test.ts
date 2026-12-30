import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListPrefs, OpenTarget, RepoDashboardApi, Settings, WorktreeRef } from '../src/shared/types';

const electron = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  exposeInMainWorld: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcRenderer: { invoke: electron.invoke, send: vi.fn(), on: electron.on, removeListener: electron.removeListener },
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
}));

let api: RepoDashboardApi;

beforeAll(async () => {
  await import('../src/preload/preload');
  const [name, exposed] = electron.exposeInMainWorld.mock.calls[0] as [string, RepoDashboardApi];
  expect(name).toBe('repoDashboard');
  api = exposed;
});

beforeEach(() => {
  electron.invoke.mockReset();
});

describe('preload host counts bridge', () => {
  it('onHostCounts subscribes to scan:hostCounts, passes on only the message, and unsubscribes', () => {
    const callback = vi.fn();
    const unsubscribe = api.onHostCounts(callback);
    expect(electron.on.mock.calls).toEqual([['scan:hostCounts', expect.any(Function)]]);

    const handler = electron.on.mock.calls[0]![1] as (event: unknown, message: unknown) => void;
    const message = { scanId: 1, realpath: '/code/app', remoteUrl: null, result: { kind: 'UNSUPPORTED' } };
    handler({ sender: {} }, message);
    expect(callback.mock.calls).toEqual([[message]]);

    unsubscribe();
    expect(electron.removeListener.mock.calls).toEqual([['scan:hostCounts', handler]]);
  });
});

describe('preload back navigation bridge', () => {
  it('onNavigateBack subscribes to navigate:back, calls back with no arguments, and stops after unsubscribe', () => {
    electron.on.mockClear();
    electron.removeListener.mockClear();
    const callback = vi.fn();
    const unsubscribe = api.onNavigateBack(callback);
    expect(electron.on.mock.calls).toEqual([['navigate:back', expect.any(Function)]]);

    const handler = electron.on.mock.calls[0]![1] as (event: unknown, ...args: unknown[]) => void;
    handler({ sender: {} }, 'extra');
    expect(callback.mock.calls).toEqual([[]]);

    unsubscribe();
    expect(electron.removeListener.mock.calls).toEqual([['navigate:back', handler]]);
  });
});

describe('preload list prefs bridge', () => {
  const saved: ListPrefs = { sort: 'lastCommit', filter: 'changes', typeFilter: ['rust'] };

  // These rows spell out each channel name instead of importing it, so a
  // channel renamed in main or in the preload alone fails here.
  it.each([
    { method: 'getListPrefs', call: () => api.getListPrefs(), args: ['settings:get'] },
    {
      method: 'updateListPrefs with sort',
      call: () => api.updateListPrefs({ sort: 'lastCommit' }),
      args: ['settings:update', { sort: 'lastCommit' }],
    },
    {
      method: 'updateListPrefs with filter',
      call: () => api.updateListPrefs({ filter: 'changes' }),
      args: ['settings:update', { filter: 'changes' }],
    },
    {
      method: 'updateListPrefs with typeFilter',
      call: () => api.updateListPrefs({ typeFilter: ['rust'] }),
      args: ['settings:update', { typeFilter: ['rust'] }],
    },
  ])('$method invokes $args.0 and returns what main resolves', async ({ call, args }) => {
    electron.invoke.mockResolvedValueOnce(saved);
    await expect(call()).resolves.toEqual(saved);
    expect(electron.invoke).toHaveBeenCalledTimes(1);
    expect(electron.invoke).toHaveBeenCalledWith(...args);
  });

  it('updateListPrefs returns only the list fields of what main saved', async () => {
    electron.invoke.mockResolvedValueOnce({ ...saved, theme: 'dark' });
    await expect(api.updateListPrefs({ sort: 'lastCommit' })).resolves.toEqual(saved);
  });
});

describe('preload theme bridge (ADR-0017 clause 8)', () => {
  it('getTheme reads settings:get and returns only that field', async () => {
    electron.invoke.mockResolvedValueOnce({ sort: 'name', theme: 'light' });
    await expect(api.getTheme()).resolves.toBe('light');
    expect(electron.invoke.mock.calls).toEqual([['settings:get']]);
  });

  it.each(['system', 'light', 'dark'] as const)(
    'setTheme(%j) sends only { theme } over settings:update and returns the saved theme',
    async (theme) => {
      electron.invoke.mockResolvedValueOnce({ sort: 'name', filter: 'all', typeFilter: [], theme });
      await expect(api.setTheme(theme)).resolves.toBe(theme);
      expect(electron.invoke.mock.calls).toEqual([['settings:update', { theme }]]);
    },
  );
});

describe('preload settings bridge', () => {
  const settings: Settings = {
    roots: ['/code'],
    ignorePatterns: ['**/archive'],
    skipList: ['node_modules'],
    sort: 'lastCommit',
    filter: 'changes',
    typeFilter: ['node', 'go'],
    fetchOnRefresh: true,
    allowFastForward: true,
    showHostCounts: true,
    theme: 'dark',
    plugins: [],
  };

  it('getFetchOnRefresh reads settings:get and returns only that field', async () => {
    electron.invoke.mockResolvedValue(settings);
    await expect(api.getFetchOnRefresh()).resolves.toBe(true);
    expect(electron.invoke.mock.calls).toEqual([['settings:get']]);
  });

  it('getAllowFastForward reads settings:get and returns only that field', async () => {
    electron.invoke.mockResolvedValue({ ...settings, allowFastForward: false });
    await expect(api.getAllowFastForward()).resolves.toBe(false);
    electron.invoke.mockResolvedValue(settings);
    await expect(api.getAllowFastForward()).resolves.toBe(true);
    expect(electron.invoke.mock.calls).toEqual([['settings:get'], ['settings:get']]);
  });

  it('getShowHostCounts reads settings:get and returns only that field', async () => {
    electron.invoke.mockResolvedValue({ ...settings, showHostCounts: false });
    await expect(api.getShowHostCounts()).resolves.toBe(false);
    electron.invoke.mockResolvedValue(settings);
    await expect(api.getShowHostCounts()).resolves.toBe(true);
    expect(electron.invoke.mock.calls).toEqual([['settings:get'], ['settings:get']]);
  });

  it('getListPrefs and getScanSettings read settings:get and return only their fields', async () => {
    electron.invoke.mockResolvedValue(settings);
    await expect(api.getListPrefs()).resolves.toEqual({
      sort: 'lastCommit',
      filter: 'changes',
      typeFilter: ['node', 'go'],
    });
    await expect(api.getScanSettings()).resolves.toEqual({
      roots: ['/code'],
      ignorePatterns: ['**/archive'],
      skipList: ['node_modules'],
    });
    expect(electron.invoke.mock.calls).toEqual([['settings:get'], ['settings:get']]);
  });

  it.each([
    { method: 'addRootViaPicker', call: () => api.addRootViaPicker(), args: ['settings:addRootViaPicker'] },
    { method: 'removeRoot', call: () => api.removeRoot('/code'), args: ['settings:removeRoot', '/code'] },
    { method: 'addIgnorePattern', call: () => api.addIgnorePattern('a/*'), args: ['settings:addIgnorePattern', 'a/*'] },
    {
      method: 'removeIgnorePattern',
      call: () => api.removeIgnorePattern('a/*'),
      args: ['settings:removeIgnorePattern', 'a/*'],
    },
    { method: 'addSkipEntry', call: () => api.addSkipEntry('tmp'), args: ['settings:addSkipEntry', 'tmp'] },
    { method: 'removeSkipEntry', call: () => api.removeSkipEntry('tmp'), args: ['settings:removeSkipEntry', 'tmp'] },
    { method: 'resetSkipList', call: () => api.resetSkipList(), args: ['settings:resetSkipList'] },
    {
      method: 'setFetchOnRefresh',
      call: () => api.setFetchOnRefresh(true),
      args: ['settings:setFetchOnRefresh', true],
    },
    {
      method: 'setAllowFastForward',
      call: () => api.setAllowFastForward(true),
      args: ['settings:setAllowFastForward', true],
    },
    {
      method: 'setShowHostCounts',
      call: () => api.setShowHostCounts(true),
      args: ['settings:setShowHostCounts', true],
    },
    {
      method: 'getPluginSettingsSections',
      call: () => api.getPluginSettingsSections(),
      args: ['settings:getPluginSections'],
    },
    {
      method: 'setPluginSettingValue',
      call: () => api.setPluginSettingValue('/p/lint', 'mode', 'fast'),
      args: ['settings:setPluginValue', '/p/lint', 'mode', 'fast'],
    },
  ])('$method invokes $args.0 and returns what main resolves', async ({ call, args }) => {
    const reply = { ok: true, list: ['x'] };
    electron.invoke.mockResolvedValueOnce(reply);
    await expect(call()).resolves.toBe(reply);
    expect(electron.invoke).toHaveBeenCalledTimes(1);
    expect(electron.invoke).toHaveBeenCalledWith(...args);
  });
});

describe('preload notes bridge', () => {
  it('getNotes invokes notes:get-all and returns what main resolves', async () => {
    electron.invoke.mockResolvedValueOnce([]);
    await expect(api.getNotes()).resolves.toEqual([]);
    expect(electron.invoke.mock.calls).toEqual([['notes:get-all']]);
  });

  it('saveNote invokes notes:save with only the realpath and text', async () => {
    const reply = { ok: true, note: null };
    electron.invoke.mockResolvedValueOnce(reply);
    const request = { realpath: '/code/app', text: 'hi', path: '/elsewhere' };
    await expect(api.saveNote(request)).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([['notes:save', { realpath: '/code/app', text: 'hi' }]]);
  });

  it('listOrphanedNotes invokes notes:listOrphans and returns what main resolves', async () => {
    electron.invoke.mockResolvedValueOnce([]);
    await expect(api.listOrphanedNotes()).resolves.toEqual([]);
    expect(electron.invoke.mock.calls).toEqual([['notes:listOrphans']]);
  });

  it('reattachNote invokes notes:reattach with only the note id, target and mode', async () => {
    const reply = { ok: false, code: 'CONFLICT' };
    electron.invoke.mockResolvedValue(reply);
    const extra = { text: 'injected' };
    await expect(api.reattachNote({ noteId: 'n1', targetRealpath: '/code/app', ...extra })).resolves.toBe(reply);
    await api.reattachNote({ noteId: 'n1', targetRealpath: '/code/app', mode: 'merge' });
    expect(electron.invoke.mock.calls).toEqual([
      ['notes:reattach', { noteId: 'n1', targetRealpath: '/code/app' }],
      ['notes:reattach', { noteId: 'n1', targetRealpath: '/code/app', mode: 'merge' }],
    ]);
  });

  it('deleteOrphanedNote invokes notes:deleteOrphan with the note id', async () => {
    electron.invoke.mockResolvedValueOnce({ ok: true });
    await expect(api.deleteOrphanedNote('n1')).resolves.toEqual({ ok: true });
    expect(electron.invoke.mock.calls).toEqual([['notes:deleteOrphan', 'n1']]);
  });

  it('openNoteLink invokes notes:openExternal with the URL and returns what main resolves', async () => {
    const reply = { ok: false, code: 'REFUSED' };
    electron.invoke.mockResolvedValueOnce(reply);
    await expect(api.openNoteLink('https://example.com')).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([['notes:openExternal', 'https://example.com']]);
  });

  it('exposes no other way to delete a note', () => {
    expect(Object.keys(api).filter((key) => /delete|remove/i.test(key) && /note/i.test(key))).toEqual([
      'deleteOrphanedNote',
    ]);
  });
});

describe('preload commit list bridge', () => {
  it('getCommitsBetween invokes git:commitsBetween with only the path and side', async () => {
    const reply = { ok: true, commits: [] };
    electron.invoke.mockResolvedValueOnce(reply);
    const request = { path: '/code/app', side: 'behind' as const, extra: 'x' };
    await expect(api.getCommitsBetween(request)).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([['git:commitsBetween', { path: '/code/app', side: 'behind' }]]);
  });
});

describe('preload fast-forward bridge', () => {
  it('fastForward invokes repo:fastForward with only the realpath', async () => {
    const reply = { ok: false, code: 'DISABLED', message: 'off' };
    electron.invoke.mockResolvedValueOnce(reply);
    const request = { realpath: '/code/app', extra: 'x' };
    await expect(api.fastForward(request)).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([['repo:fastForward', { realpath: '/code/app' }]]);
  });
});

describe('preload worktree details bridge', () => {
  // Extra fields stand in for anything the renderer might add, such as a path.
  const ref = { repoId: '/code/app', index: 2, path: '/etc' } as unknown as WorktreeRef;

  it('getWorktreeDetails invokes worktree:details with only the repo id and index', async () => {
    const reply = { ok: false, code: 'UNKNOWN_WORKTREE', message: 'no' };
    electron.invoke.mockResolvedValueOnce(reply);
    await expect(api.getWorktreeDetails(ref)).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([['worktree:details', { repoId: '/code/app', index: 2 }]]);
  });

  it('cancelWorktreeDetails invokes worktree:cancelDetails with only the repo id and index', async () => {
    electron.invoke.mockResolvedValueOnce(undefined);
    await expect(api.cancelWorktreeDetails(ref)).resolves.toBeUndefined();
    expect(electron.invoke.mock.calls).toEqual([['worktree:cancelDetails', { repoId: '/code/app', index: 2 }]]);
  });
});

describe('preload groups bridge', () => {
  it.each([
    { method: 'listGroups', call: () => api.listGroups(), args: ['groups:list'] },
    { method: 'createGroup', call: () => api.createGroup('Work'), args: ['groups:create', 'Work'] },
    { method: 'renameGroup', call: () => api.renameGroup('g1', 'Office'), args: ['groups:rename', 'g1', 'Office'] },
    { method: 'deleteGroup', call: () => api.deleteGroup('g1'), args: ['groups:delete', 'g1'] },
    {
      method: 'moveRepoToGroup into a group',
      call: () => api.moveRepoToGroup('/code/app', 'g1'),
      args: ['groups:move', '/code/app', 'g1'],
    },
    {
      method: 'moveRepoToGroup to Ungrouped',
      call: () => api.moveRepoToGroup('/code/app', null),
      args: ['groups:move', '/code/app', null],
    },
    { method: 'moveGroup', call: () => api.moveGroup('g1', 'up'), args: ['groups:reorder', 'g1', 'up'] },
    {
      method: 'moveRepos',
      call: () => api.moveRepos(['/code/a', '/code/b'], 'g1'),
      args: ['groups:moveMany', ['/code/a', '/code/b'], 'g1'],
    },
    {
      method: 'moveRepos to Ungrouped',
      call: () => api.moveRepos(['/code/a'], null),
      args: ['groups:moveMany', ['/code/a'], null],
    },
    {
      method: 'createGroupWithMembers',
      call: () => api.createGroupWithMembers('New', ['/code/a']),
      args: ['groups:createWithMembers', 'New', ['/code/a']],
    },
    {
      method: 'undoGroupChange',
      call: () => api.undoGroupChange('token-1'),
      args: ['groups:undo', 'token-1'],
    },
    {
      method: 'setFoldedSections',
      call: () => api.setFoldedSections(['g1', 'ungrouped']),
      args: ['listPrefs:setFoldedSections', ['g1', 'ungrouped']],
    },
    {
      method: 'getFoldedSections',
      call: () => api.getFoldedSections(),
      args: ['listPrefs:getFoldedSections'],
    },
  ])('$method invokes $args.0 and returns what main resolves', async ({ call, args }) => {
    const reply = { ok: true };
    electron.invoke.mockResolvedValueOnce(reply);
    await expect(call()).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([args]);
  });
});

describe('preload repo page bridge (ADR-0042 clause 6)', () => {
  it.each([
    {
      method: 'openRepoWebPage',
      call: () => api.openRepoWebPage('/code/app'),
      args: ['repo:openWebPage', { realpath: '/code/app' }],
    },
    {
      method: 'openRepoHostList with issues',
      call: () => api.openRepoHostList('/code/app', 'issues'),
      args: ['repo:openHostList', { realpath: '/code/app', kind: 'issues' }],
    },
    {
      method: 'openRepoHostList with pulls',
      call: () => api.openRepoHostList('/code/app', 'pulls'),
      args: ['repo:openHostList', { realpath: '/code/app', kind: 'pulls' }],
    },
  ])('$method invokes $args.0 with the realpath only and returns what main resolves', async ({ call, args }) => {
    const reply = { ok: false, error: 'STALE' };
    electron.invoke.mockResolvedValueOnce(reply);
    await expect(call()).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([args]);
  });
});

describe('preload plugins bridge', () => {
  it.each([
    { method: 'list', call: () => api.plugins.list(), args: ['plugins:list'] },
    { method: 'summaries', call: () => api.plugins.summaries(), args: ['plugins:summaries'] },
    { method: 'pick', call: () => api.plugins.pick(), args: ['plugins:pick'] },
    { method: 'review', call: () => api.plugins.review('/p/lint'), args: ['plugins:review', '/p/lint'] },
    {
      method: 'confirmWarning',
      call: () => api.plugins.confirmWarning('/p/size'),
      args: ['plugins:confirmWarning', '/p/size'],
    },
    {
      method: 'approve for a folder',
      call: () => api.plugins.approve('/p/lint', { command: 'c1', manifest: 'm1' }),
      args: ['plugins:approve', '/p/lint', { command: 'c1', manifest: 'm1' }],
    },
    {
      method: 'approve for an executable, with extra hash fields dropped',
      call: () => api.plugins.approve('/p/size', { command: 'c2', extra: 'x' } as { command: string }),
      args: ['plugins:approve', '/p/size', { command: 'c2' }],
    },
    { method: 'disable', call: () => api.plugins.disable('/p/lint'), args: ['plugins:disable', '/p/lint'] },
    { method: 'remove', call: () => api.plugins.remove('/p/lint'), args: ['plugins:remove', '/p/lint'] },
    {
      method: 'openLink',
      call: () => api.plugins.openLink('https://user:pw@example.com/a?b=1#c'),
      args: ['plugins:openLink', 'https://user:pw@example.com/a?b=1#c'],
    },
    {
      method: 'openPage for a repo.page',
      call: () => api.plugins.openPage('/p/lint', 'detail', '/repos/a'),
      args: ['plugins:openPage', '/p/lint', 'detail', '/repos/a', undefined],
    },
    {
      method: 'openPage for a nav.page',
      call: () => api.plugins.openPage('/p/lint', 'home'),
      args: ['plugins:openPage', '/p/lint', 'home', undefined, undefined],
    },
    {
      method: 'openPage for a repo.page with input',
      call: () => api.plugins.openPage('/p/lint', 'task', '/repos/a', { task: 't-1' }),
      args: ['plugins:openPage', '/p/lint', 'task', '/repos/a', { task: 't-1' }],
    },
    {
      method: 'openPage for a nav.page with input',
      call: () => api.plugins.openPage('/p/lint', 'all-tasks', undefined, { task: 't-1' }),
      args: ['plugins:openPage', '/p/lint', 'all-tasks', undefined, { task: 't-1' }],
    },
    { method: 'contributions', call: () => api.plugins.contributions(), args: ['plugins:contributions'] },
  ])('$method invokes $args.0 and returns what main resolves', async ({ call, args }) => {
    const reply = { ok: false, error: 'STALE', message: 'gone' };
    electron.invoke.mockResolvedValueOnce(reply);
    await expect(call()).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([args]);
  });

  it('onCardResult subscribes to plugins:cardResult, passes on only the message, and removes exactly that handler', () => {
    electron.on.mockClear();
    electron.removeListener.mockClear();
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = api.plugins.onCardResult(first);
    api.plugins.onCardResult(second);
    expect(electron.on.mock.calls).toEqual([
      ['plugins:cardResult', expect.any(Function)],
      ['plugins:cardResult', expect.any(Function)],
    ]);

    const handler = electron.on.mock.calls[0]![1] as (event: unknown, message: unknown) => void;
    const message = { scanId: 1, pluginPath: '/p/lint', viewId: 'v', repoRealpath: '/code/app', result: { ok: true } };
    handler({ sender: {} }, message);
    expect(first.mock.calls).toEqual([[message]]);

    unsubscribeFirst();
    expect(electron.removeListener.mock.calls).toEqual([['plugins:cardResult', handler]]);
    expect(electron.removeListener.mock.calls[0]![1]).not.toBe(electron.on.mock.calls[1]![1]);
  });

  it('exposes exactly the thirteen plugin calls', () => {
    expect(Object.keys(api.plugins).sort()).toEqual(
      [
        'approve',
        'cachedPage',
        'confirmWarning',
        'contributions',
        'disable',
        'list',
        'onCardResult',
        'openLink',
        'openPage',
        'pick',
        'remove',
        'review',
        'summaries',
      ].sort(),
    );
  });
});

describe('preload jobs bridge', () => {
  const key = { pluginPath: '/p/jobs', jobId: 'job-1' };

  it.each([
    {
      method: 'runAction',
      call: () =>
        api.jobs.runAction({ pluginPath: '/p/jobs', actionId: 'build', repo: '/repos/a', input: { label: 'x' }, extra: 1 } as never),
      args: ['plugin:runAction', { pluginPath: '/p/jobs', actionId: 'build', repo: '/repos/a', input: { label: 'x' } }],
    },
    {
      method: 'runAction with preset input',
      call: () =>
        api.jobs.runAction({ pluginPath: '/p/jobs', actionId: 'build', repo: null, input: { label: 'x' }, presetInput: { count: 2 } }),
      args: ['plugin:runAction', { pluginPath: '/p/jobs', actionId: 'build', repo: null, input: { label: 'x' }, presetInput: { count: 2 } }],
    },
    {
      method: 'answer with notes',
      call: () => api.jobs.answer({ ...key, decisionId: 'gate', choice: 'revise', notes: 'why' }),
      args: ['plugin:answer', { ...key, decisionId: 'gate', choice: 'revise', notes: 'why' }],
    },
    {
      method: 'answer without notes',
      call: () => api.jobs.answer({ ...key, decisionId: 'gate', choice: 'merge' }),
      args: ['plugin:answer', { ...key, decisionId: 'gate', choice: 'merge' }],
    },
    { method: 'cancel', call: () => api.jobs.cancel({ ...key, extra: 1 } as never), args: ['plugin:cancel', key] },
    {
      method: 'message',
      call: () => api.jobs.message({ ...key, text: 'hello' }),
      args: ['plugin:message', { ...key, text: 'hello' }],
    },
    { method: 'openJob', call: () => api.jobs.openJob(key), args: ['plugin:openJob', key] },
    { method: 'listJobs', call: () => api.jobs.listJobs(), args: ['plugin:listJobs'] },
    { method: 'markJobOpened', call: () => api.jobs.markJobOpened('/p/jobs', 'job-1'), args: ['jobs:markOpened', '/p/jobs', 'job-1'] },
  ])('$method invokes $args.0 and returns what main resolves', async ({ call, args }) => {
    const reply = { ok: false, kind: 'STALE', message: 'gone' };
    electron.invoke.mockResolvedValueOnce(reply);
    await expect(call()).resolves.toBe(reply);
    expect(electron.invoke.mock.calls).toEqual([args]);
  });

  it('setVisibleJobs sends only the two key fields of each job', async () => {
    electron.invoke.mockResolvedValueOnce(undefined);
    await api.jobs.setVisibleJobs({ keys: [{ ...key, state: 'running' } as never] });
    expect(electron.invoke.mock.calls).toEqual([['plugin:setVisibleJobs', { keys: [key] }]]);
  });

  it('onJobUpdate subscribes to plugin:jobUpdate, passes on only the update, and removes exactly that handler', () => {
    electron.on.mockClear();
    electron.removeListener.mockClear();
    const listener = vi.fn();
    const unsubscribe = api.jobs.onJobUpdate(listener);
    expect(electron.on.mock.calls).toEqual([['plugin:jobUpdate', expect.any(Function)]]);

    const handler = electron.on.mock.calls[0]![1] as (event: unknown, update: unknown) => void;
    const update = { type: 'state', key, state: 'running' };
    handler({ sender: {} }, update);
    expect(listener.mock.calls).toEqual([[update]]);

    unsubscribe();
    expect(electron.removeListener.mock.calls).toEqual([['plugin:jobUpdate', handler]]);
  });

  it('exposes exactly the nine job calls', () => {
    expect(Object.keys(api.jobs).sort()).toEqual(
      ['answer', 'cancel', 'listJobs', 'markJobOpened', 'message', 'onJobUpdate', 'openJob', 'runAction', 'setVisibleJobs'].sort(),
    );
  });
});

describe('preload open bridge', () => {
  it.each([
    { method: 'openInVSCode', open: (t: OpenTarget) => api.openInVSCode(t), channel: 'open:vscode' },
    { method: 'revealInFinder', open: (t: OpenTarget) => api.revealInFinder(t), channel: 'open:finder' },
    { method: 'openTerminal', open: (t: OpenTarget) => api.openTerminal(t), channel: 'open:terminal' },
  ])('$method invokes $channel with the path or worktree ref and returns what main resolves', async ({ open, channel }) => {
    electron.invoke.mockResolvedValue({ ok: false, code: 'ENOENT' });
    await expect(open('/code/app')).resolves.toEqual({ ok: false, code: 'ENOENT' });
    await expect(open({ repoId: '/code/app', index: 1, path: '/etc' } as unknown as WorktreeRef)).resolves.toEqual({
      ok: false,
      code: 'ENOENT',
    });
    expect(electron.invoke.mock.calls).toEqual([
      [channel, '/code/app'],
      [channel, { repoId: '/code/app', index: 1 }],
    ]);
  });
});
