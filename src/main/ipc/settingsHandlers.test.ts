import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../shared/types';
import { createSettingsStore, DEFAULT_SKIP_LIST, type SettingsStore } from '../persistence/settingsStore';
import { MAX_ITEM_LENGTH, MAX_LIST_LENGTH, checkIgnorePattern } from '../scan/ignorePatterns';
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

async function setup() {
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
  registerSettingsHandlers({
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    getStore: () => store,
    showOpenDialog,
    startScan,
  });
  const event = { sender: 'window-1' };
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args) as Promise<unknown>;
  return { store, handlers, showOpenDialog, invoke, event, startScan, scansStarted };
}

const onDisk = () => JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8'));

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
    ]);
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
      // This path doesn't exist. The scan reports that, not this handler (R-7).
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
    const full = Array.from({ length: MAX_LIST_LENGTH }, (_, i) => `item${i}`);
    await store.update((s) => ({ ...s, [field]: full }));

    await expect(invoke(channel, 'one-more')).resolves.toEqual({ ok: false, error: expect.stringMatching(/at most/) });
    expect(store.get()[field]).toEqual(full);
    // Adding an item already in the list stays a harmless no-op.
    await expect(invoke(channel, 'item0')).resolves.toEqual({ ok: true, list: full });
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
