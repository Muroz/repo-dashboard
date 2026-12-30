import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type PluginDescribe, type PluginRecord, type PluginSettingResult } from '../../shared/types';
import {
  createSettingsStore,
  DEFAULT_SKIP_LIST,
  GROUP_UNDO_MS,
  SETTINGS_LIST_CAP,
  type SettingsStore,
} from '../persistence/settingsStore';
import { MAX_ITEM_LENGTH, checkIgnorePattern } from '../scan/ignorePatterns';
import type { ScannedRepo } from '../scannedRepos';
import { checkSkipEntry, registerSettingsHandlers, type FolderPickResult } from './settingsHandlers';

let base: string;
let userDataDir: string;
let homeDir: string;

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'settings-handlers-'));
  userDataDir = path.join(base, 'userData');
  homeDir = path.join(base, 'home');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const HOME_CODING = () => path.join(homeDir, 'Coding');

async function setup(describes = new Map<string, PluginDescribe>()) {
  const store: SettingsStore = createSettingsStore({ userDataDir, homeDir });
  await store.load();
  const handlers = new Map<string, Handler>();
  const showOpenDialog = vi.fn(async (_event: unknown, _options: unknown): Promise<FolderPickResult> => ({
    canceled: true,
    filePaths: [],
  }));
  // Records the saved roots at the moment the scan starts.
  const scansStarted: { event: unknown; savedRoots: string[] }[] = [];
  const startScan = vi.fn((scanEvent: unknown) => {
    scansStarted.push({ event: scanEvent, savedRoots: onDisk().roots });
  });
  // The repos the scan found, by realpath. Tests add to it.
  const repos = new Map<string, ScannedRepo>();
  registerSettingsHandlers({
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    getStore: () => store,
    showOpenDialog,
    startScan,
    scannedRepos: { get: (realpath) => (typeof realpath === 'string' ? repos.get(realpath) : undefined) },
    latestDescribe: (pluginPath) => describes.get(pluginPath) ?? null,
  });
  const event = { sender: 'window-1' };
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args) as Promise<unknown>;
  return { store, handlers, showOpenDialog, invoke, event, startScan, scansStarted, repos };
}

const onDisk = () => JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8'));

const LIST_FULL = { ok: false, error: `The list holds at most ${SETTINGS_LIST_CAP} items.` };
const CHANGED = { ok: true, changeToken: expect.any(String), undoMs: GROUP_UNDO_MS };

describe('settings handlers', () => {
  it('registers every channel the preload uses', async () => {
    const { handlers } = await setup();
    expect([...handlers.keys()]).toEqual([
      'settings:addRootViaPicker',
      'settings:removeRoot',
      'settings:addIgnorePattern',
      'settings:removeIgnorePattern',
      'settings:addSkipEntry',
      'settings:removeSkipEntry',
      'settings:resetSkipList',
      'settings:setFetchOnRefresh',
      'settings:setAllowFastForward',
      'settings:setShowHostCounts',
      'settings:getPluginSections',
      'settings:setPluginValue',
      'groups:list',
      'groups:create',
      'groups:rename',
      'groups:delete',
      'groups:move',
      'groups:reorder',
      'groups:moveMany',
      'groups:createWithMembers',
      'groups:undo',
      'listPrefs:setFoldedSections',
      'listPrefs:getFoldedSections',
    ]);
  });

  it('settings:setShowHostCounts starts off, saves a boolean and ignores anything else', async () => {
    const { invoke, store, startScan } = await setup();
    expect(store.get().showHostCounts).toBe(false);
    for (const payload of ['true', 1, null, undefined, {}]) {
      await expect(invoke(IPC_CHANNELS.settingsSetShowHostCounts, payload)).resolves.toBe(false);
    }
    expect(onDisk().showHostCounts).toBe(false);
    await expect(invoke(IPC_CHANNELS.settingsSetShowHostCounts, true)).resolves.toBe(true);
    expect(onDisk().showHostCounts).toBe(true);
    for (const payload of ['false', 0, null, undefined, {}]) {
      await expect(invoke(IPC_CHANNELS.settingsSetShowHostCounts, payload)).resolves.toBe(true);
    }
    await expect(invoke(IPC_CHANNELS.settingsSetShowHostCounts, false)).resolves.toBe(false);
    expect(onDisk().showHostCounts).toBe(false);
    expect(onDisk().fetchOnRefresh).toBe(false);
    expect(onDisk().allowFastForward).toBe(false);
    expect(startScan).not.toHaveBeenCalled();
  });

  it('settings:setAllowFastForward saves a boolean and ignores anything else', async () => {
    const { invoke, startScan } = await setup();
    await expect(invoke(IPC_CHANNELS.settingsSetAllowFastForward, true)).resolves.toBe(true);
    expect(onDisk().allowFastForward).toBe(true);
    for (const payload of ['false', 0, null, undefined, {}]) {
      await expect(invoke(IPC_CHANNELS.settingsSetAllowFastForward, payload)).resolves.toBe(true);
    }
    await expect(invoke(IPC_CHANNELS.settingsSetAllowFastForward, false)).resolves.toBe(false);
    for (const payload of ['true', 1]) {
      await expect(invoke(IPC_CHANNELS.settingsSetAllowFastForward, payload)).resolves.toBe(false);
    }
    expect(onDisk().allowFastForward).toBe(false);
    expect(onDisk().fetchOnRefresh).toBe(false);
    expect(startScan).not.toHaveBeenCalled();
  });

  it('settings:setFetchOnRefresh saves a boolean and ignores anything else', async () => {
    const { invoke, startScan } = await setup();
    await expect(invoke(IPC_CHANNELS.settingsSetFetchOnRefresh, true)).resolves.toBe(true);
    expect(onDisk().fetchOnRefresh).toBe(true);
    for (const payload of ['false', 0, null, undefined, {}]) {
      await expect(invoke(IPC_CHANNELS.settingsSetFetchOnRefresh, payload)).resolves.toBe(true);
    }
    await expect(invoke(IPC_CHANNELS.settingsSetFetchOnRefresh, false)).resolves.toBe(false);
    for (const payload of ['true', 1]) {
      await expect(invoke(IPC_CHANNELS.settingsSetFetchOnRefresh, payload)).resolves.toBe(false);
    }
    expect(onDisk().fetchOnRefresh).toBe(false);
    expect(startScan).not.toHaveBeenCalled();
  });

  describe('settings:addRootViaPicker', () => {
    it('opens a folder picker for the asking window and returns null when cancelled', async () => {
      const { invoke, showOpenDialog, store, event, startScan } = await setup();
      const before = readFileSync(path.join(userDataDir, 'settings.json'), 'utf8');
      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).resolves.toBeNull();
      expect(showOpenDialog).toHaveBeenCalledWith(event, { properties: ['openDirectory'] });
      expect(store.get().roots).toEqual([HOME_CODING()]);
      expect(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).toBe(before);
      expect(startScan).not.toHaveBeenCalled();
    });

    it('returns null when the dialog returns no paths without reporting a cancel', async () => {
      const { invoke, showOpenDialog, startScan } = await setup();
      showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [] });
      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).resolves.toBeNull();
      expect(startScan).not.toHaveBeenCalled();
    });

    it('returns null when cancelled even if the dialog also lists a path', async () => {
      const { invoke, showOpenDialog, store, startScan } = await setup();
      showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: ['/ghost'] });
      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).resolves.toBeNull();
      expect(store.get().roots).not.toContain('/ghost');
      expect(startScan).not.toHaveBeenCalled();
    });

    it('adds the chosen folder exactly as picked, saves it, starts a scan for the asking window and returns the roots', async () => {
      const { invoke, showOpenDialog, event, startScan, scansStarted } = await setup();
      // This path doesn't exist. The scan reports that, not this handler (requirement R-7 in `docs/flow/prd.md`).
      showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/Volumes/link/../code'] });
      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).resolves.toEqual([
        HOME_CODING(),
        '/Volumes/link/../code',
      ]);
      expect(onDisk().roots).toEqual([HOME_CODING(), '/Volumes/link/../code']);
      expect(startScan).toHaveBeenCalledTimes(1);
      // The scan starts only after the new root is saved.
      expect(scansStarted).toEqual([{ event, savedRoots: [HOME_CODING(), '/Volumes/link/../code'] }]);
    });

    it('does not add the same folder twice, but still scans so a root created since the last scan shows up', async () => {
      const { invoke, showOpenDialog, startScan } = await setup();
      showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['/work'] });
      await invoke(IPC_CHANNELS.settingsAddRootViaPicker);
      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).resolves.toEqual([HOME_CODING(), '/work']);
      expect(onDisk().roots).toEqual([HOME_CODING(), '/work']);
      expect(startScan).toHaveBeenCalledTimes(2);
      // Picking the default root, which the first scan may have found missing.
      showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [HOME_CODING()] });
      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).resolves.toEqual([HOME_CODING(), '/work']);
      expect(startScan).toHaveBeenCalledTimes(3);
    });

    it('rejects when the save fails, so the renderer can say so', async () => {
      const { invoke, showOpenDialog, store, startScan } = await setup();
      vi.spyOn(store, 'addRoot').mockRejectedValueOnce(new Error('disk full'));
      showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/work'] });
      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).rejects.toThrow('disk full');
      expect(startScan).not.toHaveBeenCalled();
    });
  });

  it('settings:removeRoot removes a root and returns the rest', async () => {
    const { invoke } = await setup();
    await expect(invoke(IPC_CHANNELS.settingsRemoveRoot, HOME_CODING())).resolves.toEqual([]);
    expect(onDisk().roots).toEqual([]);
  });

  it.each([
    { channel: IPC_CHANNELS.settingsRemoveRoot, field: 'roots' },
    { channel: IPC_CHANNELS.settingsRemoveIgnorePattern, field: 'ignorePatterns' },
    { channel: IPC_CHANNELS.settingsRemoveSkipEntry, field: 'skipList' },
  ] as const)('$channel ignores a payload that is not a string', async ({ channel, field }) => {
    const { invoke, store } = await setup();
    for (const payload of [undefined, null, 3, ['x'], { root: 'x' }]) {
      await expect(invoke(channel, payload)).resolves.toEqual(store.get()[field]);
    }
  });

  describe('ignore patterns', () => {
    it('adds a valid pattern, trimmed, and returns the list', async () => {
      const { invoke } = await setup();
      await expect(invoke(IPC_CHANNELS.settingsAddIgnorePattern, '  **/archive ')).resolves.toEqual({
        ok: true,
        list: ['**/archive'],
      });
      expect(onDisk().ignorePatterns).toEqual(['**/archive']);
    });

    it.each([
      '**/[abc',
      'clients/(old',
      '{a,b',
      '',
      '   ',
      '/abs/path',
      'a\\',
      '[z-a]',
      // Leading "!": negation, double negation and a top-level negated extglob.
      '!keep',
      '!!keep',
      '!(keep)',
      '!**/archive',
      // Segments a path inside a root never holds.
      '../outside',
      'a/../b',
      'a/..',
      'a/./b',
      '.',
      'a//b',
      'x'.repeat(MAX_ITEM_LENGTH + 1),
      42,
      null,
    ])(
      'rejects the invalid pattern %j and saves nothing',
      async (pattern) => {
        const { invoke, store } = await setup();
        const before = readFileSync(path.join(userDataDir, 'settings.json'), 'utf8');
        const result = (await invoke(IPC_CHANNELS.settingsAddIgnorePattern, pattern)) as { ok: boolean; error?: string };
        expect(result.ok).toBe(false);
        expect(result.error).toEqual(expect.any(String));
        expect(store.get().ignorePatterns).toEqual([]);
        expect(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).toBe(before);
      },
    );

    it('removes a pattern', async () => {
      const { invoke } = await setup();
      await invoke(IPC_CHANNELS.settingsAddIgnorePattern, 'a/*');
      await invoke(IPC_CHANNELS.settingsAddIgnorePattern, 'b/*');
      await expect(invoke(IPC_CHANNELS.settingsRemoveIgnorePattern, 'a/*')).resolves.toEqual(['b/*']);
      expect(onDisk().ignorePatterns).toEqual(['b/*']);
    });
  });

  describe('skip list', () => {
    it('adds and removes entries and resets to the defaults', async () => {
      const { invoke } = await setup();
      await expect(invoke(IPC_CHANNELS.settingsAddSkipEntry, ' tmp ')).resolves.toEqual({
        ok: true,
        list: [...DEFAULT_SKIP_LIST, 'tmp'],
      });
      await expect(invoke(IPC_CHANNELS.settingsRemoveSkipEntry, 'node_modules')).resolves.toEqual(
        [...DEFAULT_SKIP_LIST, 'tmp'].filter((entry) => entry !== 'node_modules'),
      );
      await expect(invoke(IPC_CHANNELS.settingsResetSkipList)).resolves.toEqual([...DEFAULT_SKIP_LIST]);
      expect(onDisk().skipList).toEqual([...DEFAULT_SKIP_LIST]);
    });

    it.each(['', '  ', 'a/b', 'a\\b', '.', '..', 'x'.repeat(MAX_ITEM_LENGTH + 1), 7])('rejects the entry %j and saves nothing', async (entry) => {
      const { invoke, store } = await setup();
      const result = (await invoke(IPC_CHANNELS.settingsAddSkipEntry, entry)) as { ok: boolean };
      expect(result.ok).toBe(false);
      expect(store.get().skipList).toEqual([...DEFAULT_SKIP_LIST]);
    });
  });

  it.each([
    { channel: IPC_CHANNELS.settingsAddIgnorePattern, field: 'ignorePatterns' },
    { channel: IPC_CHANNELS.settingsAddSkipEntry, field: 'skipList' },
  ] as const)('$channel refuses a new item once the list is full', async ({ channel, field }) => {
    const { invoke, store } = await setup();
    const full = Array.from({ length: SETTINGS_LIST_CAP }, (_, i) => `item${i}`);
    await store.update((s) => ({ ...s, [field]: full }));

    await expect(invoke(channel, 'one-more')).resolves.toEqual(LIST_FULL);
    expect(store.get()[field]).toEqual(full);
    // Adding an item already in the list stays a harmless no-op.
    await expect(invoke(channel, 'item0')).resolves.toEqual({ ok: true, list: full });
  });

  describe('the cap check inside the store decides (ADR-0030 clause 3)', () => {
    it.each([
      { channel: IPC_CHANNELS.settingsAddIgnorePattern, field: 'ignorePatterns' },
      { channel: IPC_CHANNELS.settingsAddSkipEntry, field: 'skipList' },
    ] as const)('$channel returns the cap error when its read is older than the list the write sees', async ({
      channel,
      field,
    }) => {
      const { invoke, store } = await setup();
      const full = Array.from({ length: SETTINGS_LIST_CAP }, (_, i) => `item${i}`);
      await store.update((s) => ({ ...s, [field]: full }));
      // Any read the handler makes outside the queue sees a list with room.
      const stale = { ...store.get(), [field]: full.slice(1) };
      vi.spyOn(store, 'get').mockReturnValue(stale);

      await expect(invoke(channel, 'one-more')).resolves.toEqual(LIST_FULL);
      expect(onDisk()[field]).toEqual(full);
    });

    it.each([
      { channel: IPC_CHANNELS.settingsAddIgnorePattern, field: 'ignorePatterns' },
      { channel: IPC_CHANNELS.settingsAddSkipEntry, field: 'skipList' },
    ] as const)('$channel lets only one of two adds that arrive together fill the last slot', async ({
      channel,
      field,
    }) => {
      const { invoke, store } = await setup();
      const almostFull = Array.from({ length: SETTINGS_LIST_CAP - 1 }, (_, i) => `item${i}`);
      await store.update((s) => ({ ...s, [field]: almostFull }));

      const results = await Promise.all([invoke(channel, 'first'), invoke(channel, 'second')]);
      expect(results).toEqual([{ ok: true, list: [...almostFull, 'first'] }, LIST_FULL]);
      expect(onDisk()[field]).toEqual([...almostFull, 'first']);
    });

    it('settings:addRootViaPicker rejects with the cap message and starts no scan when the roots are full', async () => {
      const { invoke, store, showOpenDialog, startScan } = await setup();
      const full = Array.from({ length: SETTINGS_LIST_CAP }, (_, i) => `/root${i}`);
      await store.update((s) => ({ ...s, roots: full }));
      showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/one-more'] });

      await expect(invoke(IPC_CHANNELS.settingsAddRootViaPicker)).rejects.toThrow(LIST_FULL.error);
      expect(onDisk().roots).toEqual(full);
      expect(startScan).not.toHaveBeenCalled();
    });

    it('passes on a save failure that is not the cap error', async () => {
      const { invoke, store } = await setup();
      vi.spyOn(store, 'addIgnorePattern').mockRejectedValueOnce(new Error('disk full'));
      await expect(invoke(IPC_CHANNELS.settingsAddIgnorePattern, 'a/*')).rejects.toThrow('disk full');
    });
  });
});

describe('group handlers (ADR-0040)', () => {
  const settingsText = () => readFileSync(path.join(userDataDir, 'settings.json'), 'utf8');

  async function setupWithGroup(name = 'Work') {
    const t = await setup();
    await expect(t.invoke('groups:create', name)).resolves.toEqual(CHANGED);
    const id = t.store.listGroups().groups[0]!.id;
    return { ...t, id };
  }

  it('groups:create, groups:rename and groups:delete reach the store and return its result', async () => {
    const { invoke, id } = await setupWithGroup();
    await expect(invoke('groups:create', 'work')).resolves.toEqual({ ok: false, error: 'duplicate-name' });
    await expect(invoke('groups:rename', id, 'Office')).resolves.toEqual({ ok: true });
    expect(onDisk().groups).toEqual([{ id, name: 'Office' }]);
    await expect(invoke('groups:delete', id)).resolves.toEqual(CHANGED);
    expect(onDisk().groups).toEqual([]);
  });

  it.each([
    { channel: 'groups:create', args: [42], error: 'invalid-name' },
    { channel: 'groups:create', args: [null], error: 'invalid-name' },
    { channel: 'groups:rename', args: [{ id: 'x' }, 'New'], error: 'unknown-group' },
    { channel: 'groups:rename', args: ['ID', ['New']], error: 'invalid-name' },
    { channel: 'groups:delete', args: [7], error: 'unknown-group' },
    { channel: 'groups:move', args: ['/r/known', 7], error: 'unknown-group' },
    { channel: 'groups:move', args: ['/r/known', undefined], error: 'unknown-group' },
  ])('$channel answers $error for the payload $args and writes nothing', async ({ channel, args, error }) => {
    const { invoke, id, repos } = await setupWithGroup();
    repos.set('/r/known', { path: '/r/known', remoteUrl: null });
    const before = settingsText();
    const resolved = args.map((arg) => (arg === 'ID' ? id : arg));
    await expect(invoke(channel, ...resolved)).resolves.toEqual({ ok: false, error });
    expect(settingsText()).toBe(before);
  });

  describe('groups:move', () => {
    it.each([
      { realpath: '/r/unknown' },
      { realpath: 42 },
      { realpath: { realpath: '/r/known' } },
    ])('returns unknown-repo for $realpath, a repo the scan did not find, and writes nothing', async ({ realpath }) => {
      const { invoke, id, repos, store } = await setupWithGroup();
      repos.set('/r/known', { path: '/r/known', remoteUrl: null });
      const before = settingsText();
      const moveRepo = vi.spyOn(store, 'moveRepo');
      await expect(invoke('groups:move', realpath, id)).resolves.toEqual({ ok: false, error: 'unknown-repo' });
      expect(moveRepo).not.toHaveBeenCalled();
      expect(settingsText()).toBe(before);
    });

    it('stores the scan remote URL with credentials stripped and ignores anything else the renderer sends', async () => {
      const { invoke, id, repos } = await setupWithGroup();
      repos.set('/r/app', { path: '/link/app', remoteUrl: 'https://user:secret@github.com/acme/app.git' });
      await expect(
        invoke('groups:move', '/r/app', id, { originUrl: 'https://evil.example/x.git', realpath: '/etc' }),
      ).resolves.toEqual(CHANGED);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/app', originUrl: 'https://github.com/acme/app.git', groupId: id },
      ]);
      expect(settingsText()).not.toContain('secret');
    });

    it('stores a null URL when the repo has no remote or its details have not arrived', async () => {
      const { invoke, id, repos } = await setupWithGroup();
      repos.set('/r/none', { path: '/r/none', remoteUrl: null });
      repos.set('/r/pending', { path: '/r/pending', remoteUrl: undefined });
      await invoke('groups:move', '/r/none', id);
      await invoke('groups:move', '/r/pending', id);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/none', originUrl: null, groupId: id },
        { realpath: '/r/pending', originUrl: null, groupId: id },
      ]);
    });

    it('keeps the stored URL when the repo is moved again before its details arrive', async () => {
      const { invoke, id, repos, store } = await setupWithGroup();
      expect(await store.createGroup('Side')).toEqual(CHANGED);
      const side = store.listGroups().groups.find((group) => group.name === 'Side')!.id;
      repos.set('/r/app', { path: '/r/app', remoteUrl: 'https://github.com/acme/app.git' });
      await invoke('groups:move', '/r/app', id);
      // A new scan has found the repo again but not yet read its remote.
      repos.set('/r/app', { path: '/r/app', remoteUrl: undefined });
      await expect(invoke('groups:move', '/r/app', side)).resolves.toEqual(CHANGED);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/app', originUrl: 'https://github.com/acme/app.git', groupId: side },
      ]);
    });

    it('moves a known repo to Ungrouped with null', async () => {
      const { invoke, id, repos } = await setupWithGroup();
      repos.set('/r/app', { path: '/r/app', remoteUrl: null });
      await invoke('groups:move', '/r/app', id);
      await expect(invoke('groups:move', '/r/app', null)).resolves.toEqual(CHANGED);
      expect(onDisk().groupMembers).toEqual([]);
    });
  });

  describe('groups:reorder', () => {
    it('swaps the group with its neighbour through the store and returns its result', async () => {
      const { invoke, id, store } = await setupWithGroup();
      expect(await store.createGroup('Side')).toEqual(CHANGED);
      const side = store.listGroups().groups[1]!.id;
      await expect(invoke('groups:reorder', side, 'up')).resolves.toEqual({ ok: true });
      expect(onDisk().groups.map((group: { id: string }) => group.id)).toEqual([side, id]);
      await expect(invoke('groups:reorder', side, 'up')).resolves.toEqual({ ok: false, error: 'at-edge' });
      await expect(invoke('groups:reorder', 'missing', 'down')).resolves.toEqual({ ok: false, error: 'unknown-group' });
    });

    it.each([
      { args: [7, 'up'], error: 'unknown-group' },
      { args: ['ID', 'left'], error: 'invalid-direction' },
      { args: ['ID', undefined], error: 'invalid-direction' },
    ])('answers $error for the payload $args without calling the store', async ({ args, error }) => {
      const { invoke, id, store } = await setupWithGroup();
      const moveGroup = vi.spyOn(store, 'moveGroup');
      const before = settingsText();
      const resolved = args.map((arg) => (arg === 'ID' ? id : arg));
      await expect(invoke('groups:reorder', ...resolved)).resolves.toEqual({ ok: false, error });
      expect(moveGroup).not.toHaveBeenCalled();
      expect(settingsText()).toBe(before);
    });
  });

  describe('groups:moveMany and groups:createWithMembers', () => {
    const calls = [
      { channel: 'groups:moveMany', send: (realpaths: unknown, id: string) => [realpaths, id] },
      { channel: 'groups:createWithMembers', send: (realpaths: unknown) => ['New', realpaths] },
    ];

    describe.each(calls)('$channel', ({ channel, send }) => {
      it.each([
        { name: 'one realpath the scan did not find', realpaths: ['/r/known', '/r/unknown'] },
        { name: 'a realpath that is not a string', realpaths: ['/r/known', 42] },
        { name: 'a payload that is not a list', realpaths: '/r/known' },
        { name: 'no payload', realpaths: undefined },
      ])('returns unknown-repo for $name, and writes nothing for any repo', async ({ realpaths }) => {
        const { invoke, id, repos, store } = await setupWithGroup();
        repos.set('/r/known', { path: '/r/known', remoteUrl: null });
        const moveRepos = vi.spyOn(store, 'moveRepos');
        const createGroupWithMembers = vi.spyOn(store, 'createGroupWithMembers');
        const before = settingsText();
        await expect(invoke(channel, ...send(realpaths, id))).resolves.toEqual({ ok: false, error: 'unknown-repo' });
        expect(moveRepos).not.toHaveBeenCalled();
        expect(createGroupWithMembers).not.toHaveBeenCalled();
        expect(settingsText()).toBe(before);
      });
    });

    it('groups:moveMany stores every repo with its scan URL stripped of credentials, in one call to the store', async () => {
      const { invoke, id, repos, store } = await setupWithGroup();
      repos.set('/r/app', { path: '/link/app', remoteUrl: 'https://user:secret@github.com/acme/app.git' });
      repos.set('/r/none', { path: '/r/none', remoteUrl: null });
      const moveRepos = vi.spyOn(store, 'moveRepos');
      await expect(
        invoke('groups:moveMany', ['/r/app', '/r/none', '/r/app'], id, { originUrl: 'https://evil.example/x.git' }),
      ).resolves.toEqual(CHANGED);
      expect(moveRepos).toHaveBeenCalledTimes(1);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/app', originUrl: 'https://github.com/acme/app.git', groupId: id },
        { realpath: '/r/none', originUrl: null, groupId: id },
      ]);
      expect(settingsText()).not.toContain('secret');
    });

    it('groups:moveMany keeps the stored URL of a repo whose details have not arrived', async () => {
      const { invoke, id, repos } = await setupWithGroup();
      repos.set('/r/app', { path: '/r/app', remoteUrl: 'https://github.com/acme/app.git' });
      await invoke('groups:moveMany', ['/r/app'], id);
      repos.set('/r/app', { path: '/r/app', remoteUrl: undefined });
      await expect(invoke('groups:moveMany', ['/r/app'], id)).resolves.toEqual({ ok: true, changeToken: null, undoMs: 0 });
      expect(onDisk().groupMembers).toEqual([{ realpath: '/r/app', originUrl: 'https://github.com/acme/app.git', groupId: id }]);
    });

    it('groups:moveMany moves known repos to Ungrouped with null and passes on unknown-group', async () => {
      const { invoke, id, repos } = await setupWithGroup();
      repos.set('/r/a', { path: '/r/a', remoteUrl: null });
      repos.set('/r/b', { path: '/r/b', remoteUrl: null });
      await invoke('groups:moveMany', ['/r/a', '/r/b'], id);
      await expect(invoke('groups:moveMany', ['/r/a', '/r/b'], null)).resolves.toEqual(CHANGED);
      expect(onDisk().groupMembers).toEqual([]);
      await expect(invoke('groups:moveMany', ['/r/a'], 'missing')).resolves.toEqual({ ok: false, error: 'unknown-group' });
      await expect(invoke('groups:moveMany', ['/r/a'], 7)).resolves.toEqual({ ok: false, error: 'unknown-group' });
      expect(onDisk().groupMembers).toEqual([]);
    });

    it('groups:createWithMembers adds the group last with the scanned repos as members', async () => {
      const { invoke, id, repos } = await setupWithGroup();
      repos.set('/r/app', { path: '/r/app', remoteUrl: 'https://user:secret@github.com/acme/app.git' });
      await expect(invoke('groups:createWithMembers', ' New ', ['/r/app'])).resolves.toEqual(CHANGED);
      const groups = onDisk().groups;
      expect(groups).toEqual([{ id, name: 'Work' }, { id: expect.any(String), name: 'New' }]);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/app', originUrl: 'https://github.com/acme/app.git', groupId: groups[1].id },
      ]);
    });

    it.each([
      { name: 'work', error: 'duplicate-name' },
      { name: '', error: 'invalid-name' },
      { name: 42, error: 'invalid-name' },
    ])('groups:createWithMembers answers $error for the name $name and writes nothing', async ({ name, error }) => {
      const { invoke, repos } = await setupWithGroup();
      repos.set('/r/app', { path: '/r/app', remoteUrl: null });
      const before = settingsText();
      await expect(invoke('groups:createWithMembers', name, ['/r/app'])).resolves.toEqual({ ok: false, error });
      expect(settingsText()).toBe(before);
    });
  });

  describe('groups:undo', () => {
    it('gives the token to the store and returns its result', async () => {
      const { invoke, id, store } = await setupWithGroup();
      const before = settingsText();
      const deleted = (await invoke('groups:delete', id)) as { changeToken: string };
      const undo = vi.spyOn(store, 'undoGroupChange');

      await expect(invoke('groups:undo', deleted.changeToken)).resolves.toEqual({ ok: true });
      expect(undo.mock.calls).toEqual([[deleted.changeToken]]);
      expect(settingsText()).toBe(before);

      await expect(invoke('groups:undo', deleted.changeToken)).resolves.toEqual({ ok: false, error: 'STALE' });
      expect(undo).toHaveBeenCalledTimes(2);
      expect(settingsText()).toBe(before);
    });

    it.each([{ token: 42 }, { token: null }, { token: undefined }, { token: { changeToken: 'x' } }])(
      'answers STALE for the token $token without calling the store',
      async ({ token }) => {
        const { invoke, id, store } = await setupWithGroup();
        await invoke('groups:delete', id);
        const undo = vi.spyOn(store, 'undoGroupChange');
        const before = settingsText();
        await expect(invoke('groups:undo', token)).resolves.toEqual({ ok: false, error: 'STALE' });
        expect(undo).not.toHaveBeenCalled();
        expect(settingsText()).toBe(before);
      },
    );
  });

  describe('listPrefs:getFoldedSections', () => {
    it('resolves to the keys the store holds, which a set call changed', async () => {
      const { invoke, id } = await setupWithGroup();
      expect(await invoke('listPrefs:getFoldedSections')).toEqual([]);
      await invoke('listPrefs:setFoldedSections', ['ungrouped', id]);
      expect(await invoke('listPrefs:getFoldedSections')).toEqual(['ungrouped', id]);
    });
  });

  describe('listPrefs:setFoldedSections', () => {
    it('stores the keys in one queued write through the store', async () => {
      const { invoke, id, store } = await setupWithGroup();
      const setFoldedSections = vi.spyOn(store, 'setFoldedSections');
      await expect(invoke('listPrefs:setFoldedSections', [id, 'ungrouped'])).resolves.toEqual({
        ok: true,
        list: [id, 'ungrouped'],
      });
      expect(setFoldedSections).toHaveBeenCalledTimes(1);
      expect(onDisk().foldedSections).toEqual([id, 'ungrouped']);
      expect(store.listFoldedSections()).toEqual([id, 'ungrouped']);
    });

    it.each([{ keys: 'ungrouped' }, { keys: ['ungrouped', 3] }, { keys: undefined }, { keys: { 0: 'ungrouped' } }])(
      'refuses $keys, which is not a list of strings, and writes nothing',
      async ({ keys }) => {
        const { invoke, store } = await setupWithGroup();
        const setFoldedSections = vi.spyOn(store, 'setFoldedSections');
        const before = settingsText();
        await expect(invoke('listPrefs:setFoldedSections', keys)).resolves.toEqual({
          ok: false,
          error: 'Folded sections must be a list of section keys.',
        });
        expect(setFoldedSections).not.toHaveBeenCalled();
        expect(settingsText()).toBe(before);
      },
    );

    it('returns the cap message for too many keys and writes nothing', async () => {
      const { invoke } = await setupWithGroup();
      const before = settingsText();
      const keys = Array.from({ length: SETTINGS_LIST_CAP + 1 }, (_, i) => `g${i}`);
      await expect(invoke('listPrefs:setFoldedSections', keys)).resolves.toEqual(LIST_FULL);
      expect(settingsText()).toBe(before);
    });
  });

  it('groups:list returns the groups and only members whose group exists, without their URLs', async () => {
    const { invoke, id, store } = await setupWithGroup();
    await store.moveRepo('/r/a', 'https://github.com/acme/a.git', id);
    // A record left from a group that no longer exists, as a hand edit or an
    // older version could leave it.
    const file = onDisk();
    file.groupMembers.push({ realpath: '/r/b', originUrl: null, groupId: 'gone' });
    writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify(file));
    await store.load();

    expect(await invoke('groups:list')).toEqual({
      groups: [{ id, name: 'Work' }],
      members: [{ realpath: '/r/a', groupId: id }],
    });
  });
});

describe('plugin settings channels', () => {
  const ON = '/p/on';
  const OFF = '/p/off';
  const FIELDS = [
    { id: 'name', label: 'Name', type: 'text' },
    { id: 'verbose', label: 'Verbose', type: 'boolean' },
    { id: 'limit', label: 'Limit', type: 'number' },
    { id: 'mode', label: 'Mode', type: 'select', options: ['fast', 'slow'] },
  ] as const;
  const withSection = (fields: readonly object[] = FIELDS): PluginDescribe =>
    ({
      contributions: [{ kind: 'settings.section', id: 'prefs', title: 'Lint settings' }],
      settingsFields: fields,
    }) as unknown as PluginDescribe;

  async function pluginSetup(
    describes: Map<string, PluginDescribe> = new Map([
      [ON, withSection()],
      [OFF, withSection()],
    ]),
  ) {
    const plugins: PluginRecord[] = [
      { path: ON, kind: 'executable', enabled: true, approvedHashes: { command: 'c' }, settings: { name: 'a', gone: 'kept' } },
      { path: OFF, kind: 'executable', enabled: false, approvedHashes: { command: 'c' }, settings: { name: 'b' } },
    ];
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ plugins }));
    return setup(describes);
  }

  it('lists only enabled plugins whose describe has a settings.section, with declared values only', async () => {
    const { invoke } = await pluginSetup();
    expect(await invoke(IPC_CHANNELS.settingsGetPluginSections)).toEqual([
      { pluginPath: ON, title: 'Lint settings', fields: FIELDS, values: { name: 'a' } },
    ]);
  });

  it('lists no section for a plugin with no describe or no settings.section contribution', async () => {
    const noSection = { contributions: [{ kind: 'repo.card', id: 'c' }], settingsFields: FIELDS } as unknown as PluginDescribe;
    const { invoke } = await pluginSetup(new Map([[ON, noSection]]));
    expect(await invoke(IPC_CHANNELS.settingsGetPluginSections)).toEqual([]);
    const { invoke: invokeNone } = await pluginSetup(new Map());
    expect(await invokeNone(IPC_CHANNELS.settingsGetPluginSections)).toEqual([]);
  });

  it.each([
    { fieldId: 'name', value: 'new' },
    { fieldId: 'verbose', value: true },
    { fieldId: 'limit', value: 3 },
    { fieldId: 'mode', value: 'slow' },
  ])('saves a $fieldId value through the store, keeping undeclared keys', async ({ fieldId, value }) => {
    const { invoke, store } = await pluginSetup();
    const save = vi.spyOn(store, 'setPluginSettingValue');
    await expect(invoke(IPC_CHANNELS.settingsSetPluginValue, ON, fieldId, value)).resolves.toEqual({ ok: true, value });
    expect(save).toHaveBeenCalledWith(ON, fieldId, value, expect.any(Function));
    expect(onDisk().plugins[0].settings).toEqual({ name: 'a', gone: 'kept', [fieldId]: value });
  });

  it.each([
    { name: 'a text field', fieldId: 'name', value: 1 },
    { name: 'a boolean field', fieldId: 'verbose', value: 'true' },
    { name: 'a number field', fieldId: 'limit', value: '3' },
    { name: 'a number field, not finite', fieldId: 'limit', value: Number.POSITIVE_INFINITY },
    { name: 'a select field, not an option', fieldId: 'mode', value: 'medium' },
    { name: 'a text field, an object', fieldId: 'name', value: { toString: 'x' } },
  ])('refuses a value that does not fit $name and writes nothing', async ({ fieldId, value }) => {
    const { invoke, store } = await pluginSetup();
    const save = vi.spyOn(store, 'setPluginSettingValue');
    const before = readFileSync(path.join(userDataDir, 'settings.json'), 'utf8');
    await expect(invoke(IPC_CHANNELS.settingsSetPluginValue, ON, fieldId, value)).resolves.toEqual({
      ok: false,
      error: 'invalid-value',
    });
    expect(save).not.toHaveBeenCalled();
    expect(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).toBe(before);
  });

  it.each([
    { name: 'an undeclared field', args: [ON, 'gone', 'x'] },
    { name: 'a disabled plugin', args: [OFF, 'name', 'x'] },
    { name: 'a path that is not stored', args: ['/p/missing', 'name', 'x'] },
    { name: 'a path that is not a string', args: [{ path: ON }, 'name', 'x'] },
    { name: 'a prototype key as field id', args: [ON, '__proto__', 'x'] },
  ])('returns STALE for $name and writes nothing', async ({ args }) => {
    const { invoke, store } = await pluginSetup();
    const save = vi.spyOn(store, 'setPluginSettingValue');
    await expect(invoke(IPC_CHANNELS.settingsSetPluginValue, ...args)).resolves.toEqual({ ok: false, error: 'STALE' });
    expect(save).not.toHaveBeenCalled();
  });

  it('returns STALE when the describe has no settings.section, even though it lists the field', async () => {
    const noSection = { contributions: [], settingsFields: FIELDS } as unknown as PluginDescribe;
    const { invoke, store } = await pluginSetup(new Map([[ON, noSection]]));
    const save = vi.spyOn(store, 'setPluginSettingValue');
    await expect(invoke(IPC_CHANNELS.settingsSetPluginValue, ON, 'name', 'x')).resolves.toEqual({ ok: false, error: 'STALE' });
    expect(save).not.toHaveBeenCalled();
  });

  it('returns STALE when the plugin is removed before the queued write runs', async () => {
    const { invoke, store } = await pluginSetup();
    const removed = store.removePlugin(ON);
    const saved = invoke(IPC_CHANNELS.settingsSetPluginValue, ON, 'name', 'x');
    await removed;
    await expect(saved).resolves.toEqual({ ok: false, error: 'STALE' });
    expect(onDisk().plugins.map((plugin: PluginRecord) => plugin.path)).toEqual([OFF]);
  });

  // Each row changes the state after the handler's own checks pass but before
  // its queued write runs. `queued` goes into the queue ahead of the save;
  // `after` swaps the describe once the save is queued.
  type Late = {
    name: string;
    queued?: (store: SettingsStore) => Promise<unknown>;
    after?: (describes: Map<string, PluginDescribe>) => void;
    expected: PluginSettingResult;
  };
  it.each<Late>([
    {
      name: 'the plugin is disabled',
      queued: (store) => store.updatePlugin(ON, { enabled: false }),
      expected: { ok: false, error: 'STALE' },
    },
    {
      name: 'the describe drops the field',
      after: (describes) => describes.set(ON, withSection(FIELDS.filter((field) => field.id !== 'name'))),
      expected: { ok: false, error: 'STALE' },
    },
    {
      name: 'the describe changes the field so the value no longer fits',
      after: (describes) => describes.set(ON, withSection([{ id: 'name', label: 'Name', type: 'boolean' }])),
      expected: { ok: false, error: 'STALE' },
    },
    {
      name: 'the describe drops its settings.section',
      after: (describes) => describes.set(ON, { contributions: [], settingsFields: FIELDS } as unknown as PluginDescribe),
      expected: { ok: false, error: 'STALE' },
    },
    {
      name: 'an unrelated setting changes',
      queued: (store) => store.setFetchOnRefresh(true),
      expected: { ok: true, value: 'x' },
    },
  ])('checks again inside the queued write when $name before it runs', async ({ queued, after, expected }) => {
    const describes = new Map([[ON, withSection()]]);
    const { invoke, store } = await pluginSetup(describes);
    const first = queued?.(store);
    const saved = invoke(IPC_CHANNELS.settingsSetPluginValue, ON, 'name', 'x');
    after?.(describes);
    await first;
    await expect(saved).resolves.toEqual(expected);
    expect(onDisk().plugins[0].settings.name).toBe(expected.ok ? 'x' : 'a');
  });
});

describe('checkIgnorePattern', () => {
  it.each(['**/archive', 'clients/*/old', '.cache', '**/{tmp,temp}', 'a/[bc]/d', 'a/!(keep)', '\\!keep', 'build/', 'x'.repeat(MAX_ITEM_LENGTH)])(
    'accepts %s',
    (pattern) => {
      expect(checkIgnorePattern(pattern)).toEqual({ ok: true, pattern });
    },
  );

  it('explains an unclosed bracket', () => {
    expect(checkIgnorePattern('**/[abc')).toEqual({ ok: false, error: expect.stringMatching(/Missing closing/) });
  });
});

describe('checkSkipEntry', () => {
  it('accepts a folder name, trimmed', () => {
    expect(checkSkipEntry(' .venv ')).toEqual({ ok: true, entry: '.venv' });
  });
});
