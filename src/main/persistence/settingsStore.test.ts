import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { PluginDescribe, PluginRecord } from '../../shared/types';
import { pluginSettingsSections } from '../ipc/settingsHandlers';
import type { ReconcileScan } from '../notes/reconcile';
import { defaultJsonFs, type JsonFs } from './atomicJson';
import { defaultSettings } from './defaultSettings';
import {
  DEFAULT_SKIP_LIST,
  GROUP_UNDO_MS,
  SETTINGS_LIST_CAP,
  SettingsListCapError,
  UNGROUPED_FOLD_KEY,
  createSettingsStore,
  pluginProtocolVersion,
  type NewPlugin,
  type PluginPatch,
  type SettingsStore,
  type SettingsStoreOptions,
} from './settingsStore';
import { createWriteQueue } from './writeQueue';

// The real queue, wrapped so a test can see each task the store hands it.
vi.mock('./writeQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./writeQueue')>();
  return { createWriteQueue: vi.fn(() => vi.fn(actual.createWriteQueue())) };
});

const crypto = vi.hoisted(() => ({ randomUUID: vi.fn<() => string>() }));
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  crypto.randomUUID.mockImplementation(() => actual.randomUUID());
  return { ...actual, randomUUID: crypto.randomUUID };
});

let base: string;
let userDataDir: string;
let homeDir: string;

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'settings-store-'));
  userDataDir = path.join(base, 'userData');
  homeDir = path.join(base, 'home');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const settingsFile = () => path.join(userDataDir, 'settings.json');
const onDisk = () => JSON.parse(readFileSync(settingsFile(), 'utf8'));

async function loadedStore(fs: JsonFs = defaultJsonFs, options: SettingsStoreOptions = {}) {
  const store = createSettingsStore({ userDataDir, homeDir }, fs, options);
  await store.load();
  return store;
}

/** What a repo move, bulk move, new group or deletion resolves to on success. */
const CHANGED = { ok: true, changeToken: expect.any(String), undoMs: GROUP_UNDO_MS };
const UNCHANGED = { ok: true, changeToken: null, undoMs: 0 };

describe('settings store edits', () => {
  it('round-trips roots, ignore patterns and the skip list through a new store instance', async () => {
    const first = await loadedStore();
    await first.removeRoot(path.join(homeDir, 'Coding'));
    await first.addRoot('/work');
    await first.addRoot('~/symlinked/code');
    await first.addIgnorePattern('**/archive');
    await first.addIgnorePattern('clients/*/old');
    await first.removeSkipEntry('vendor');
    await first.addSkipEntry('tmp');

    const second = createSettingsStore({ userDataDir, homeDir });
    const { settings, source } = await second.load();
    expect(source).toBe('file');
    expect(settings.roots).toEqual(['/work', '~/symlinked/code']);
    expect(settings.ignorePatterns).toEqual(['**/archive', 'clients/*/old']);
    expect(settings.skipList).toEqual([...DEFAULT_SKIP_LIST.filter((entry) => entry !== 'vendor'), 'tmp']);
    expect(readdirSync(userDataDir)).toEqual(['settings.json']);
  });

  it('defaults Fetch on refresh to off and round-trips it through a new store instance', async () => {
    const first = await loadedStore();
    expect(first.get().fetchOnRefresh).toBe(false);
    expect(onDisk().fetchOnRefresh).toBe(false);

    expect((await first.setFetchOnRefresh(true)).fetchOnRefresh).toBe(true);
    expect(onDisk().fetchOnRefresh).toBe(true);
    const second = createSettingsStore({ userDataDir, homeDir });
    expect((await second.load()).settings.fetchOnRefresh).toBe(true);

    await second.setFetchOnRefresh(false);
    const third = createSettingsStore({ userDataDir, homeDir });
    expect((await third.load()).settings.fetchOnRefresh).toBe(false);
  });

  it('defaults Allow fast-forward to off and round-trips it through a new store instance (ADR-0009 clause 1)', async () => {
    const first = await loadedStore();
    expect(first.get().allowFastForward).toBe(false);
    expect(onDisk().allowFastForward).toBe(false);

    expect((await first.setAllowFastForward(true)).allowFastForward).toBe(true);
    expect(onDisk().allowFastForward).toBe(true);
    const second = createSettingsStore({ userDataDir, homeDir });
    const reloaded = (await second.load()).settings;
    expect(reloaded.allowFastForward).toBe(true);
    expect(reloaded.fetchOnRefresh).toBe(false);

    await second.setAllowFastForward(false);
    const third = createSettingsStore({ userDataDir, homeDir });
    expect((await third.load()).settings.allowFastForward).toBe(false);
  });

  it('defaults issue and pull request counts to off and round-trips them through the queued write (ADR-0043 clause 1)', async () => {
    const first = await loadedStore();
    expect(first.get().showHostCounts).toBe(false);
    expect(onDisk().showHostCounts).toBe(false);

    expect((await first.setShowHostCounts(true)).showHostCounts).toBe(true);
    expect(onDisk().showHostCounts).toBe(true);
    // Only the one settings file, written by temp file and rename.
    expect(readdirSync(userDataDir)).toEqual(['settings.json']);
    const second = createSettingsStore({ userDataDir, homeDir });
    const reloaded = (await second.load()).settings;
    expect(reloaded.showHostCounts).toBe(true);
    expect(reloaded.fetchOnRefresh).toBe(false);
    expect(reloaded.allowFastForward).toBe(false);

    await second.setShowHostCounts(false);
    const third = createSettingsStore({ userDataDir, homeDir });
    expect((await third.load()).settings.showHostCounts).toBe(false);
  });

  it('keeps a counts change made alongside another edit, since both run in the write queue', async () => {
    const store = await loadedStore();
    await Promise.all([store.setShowHostCounts(true), store.addRoot('/work')]);
    expect(onDisk()).toMatchObject({ showHostCounts: true, roots: [path.join(homeDir, 'Coding'), '/work'] });
  });

  it('stores a root exactly as given, without resolving it', async () => {
    const store = await loadedStore();
    const { roots } = await store.addRoot('/code/../code/./app/');
    expect(roots).toContain('/code/../code/./app/');
  });

  it('treats adding an existing root as a no-op and does not rewrite the file', async () => {
    const store = await loadedStore();
    await store.addRoot('/work');
    const before = statSync(settingsFile()).mtimeMs;
    const text = readFileSync(settingsFile(), 'utf8');

    const { roots } = await store.addRoot('/work');

    expect(roots).toEqual([path.join(homeDir, 'Coding'), '/work']);
    expect(readFileSync(settingsFile(), 'utf8')).toBe(text);
    expect(statSync(settingsFile()).mtimeMs).toBe(before);
  });

  it('dedupes by exact string only', async () => {
    const store = await loadedStore();
    await store.addRoot('/work');
    const { roots } = await store.addRoot('/work/');
    expect(roots).toEqual([path.join(homeDir, 'Coding'), '/work', '/work/']);
  });

  it('removes a root and saves that, and ignores a root it does not have', async () => {
    const store = await loadedStore();
    await store.addRoot('/work');
    expect((await store.removeRoot(path.join(homeDir, 'Coding'))).roots).toEqual(['/work']);
    expect(onDisk().roots).toEqual(['/work']);
    expect((await store.removeRoot('/nope')).roots).toEqual(['/work']);
  });

  it('adds, dedupes, removes and replaces ignore patterns', async () => {
    const store = await loadedStore();
    await store.addIgnorePattern('a/*');
    expect((await store.addIgnorePattern('a/*')).ignorePatterns).toEqual(['a/*']);
    expect((await store.setIgnorePatterns(['x', 'y', 'x'])).ignorePatterns).toEqual(['x', 'y']);
    expect((await store.removeIgnorePattern('x')).ignorePatterns).toEqual(['y']);
    expect(onDisk().ignorePatterns).toEqual(['y']);
  });

  it('resetSkipList restores the defaults after edits', async () => {
    const store = await loadedStore();
    await store.setSkipList(['only-this']);
    expect(onDisk().skipList).toEqual(['only-this']);

    const { skipList } = await store.resetSkipList();

    expect(skipList).toEqual([...DEFAULT_SKIP_LIST]);
    expect(onDisk().skipList).toEqual([...DEFAULT_SKIP_LIST]);
  });

  it('keeps both changes when two edits arrive together', async () => {
    const store = await loadedStore();
    await Promise.all([store.addRoot('/a'), store.addIgnorePattern('p'), store.addSkipEntry('s'), store.addRoot('/b')]);
    expect(onDisk()).toMatchObject({
      roots: [path.join(homeDir, 'Coding'), '/a', '/b'],
      ignorePatterns: ['p'],
      skipList: [...DEFAULT_SKIP_LIST, 's'],
    });
  });

  it('rejects an update that produces invalid settings and writes nothing', async () => {
    const store = await loadedStore();
    const before = readFileSync(settingsFile(), 'utf8');
    await expect(store.update((s) => ({ ...s, roots: 'oops' as unknown as string[] }))).rejects.toThrow(
      'Invalid settings',
    );
    expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    expect(readdirSync(userDataDir)).toEqual(['settings.json']);
  });

  it('keeps the old settings when a save fails and still applies the next edit', async () => {
    let failNext = false;
    const flaky: JsonFs = {
      ...defaultJsonFs,
      rename: async (...args) => {
        if (failNext) {
          failNext = false;
          throw new Error('simulated rename failure');
        }
        return defaultJsonFs.rename(...args);
      },
    };
    const store = await loadedStore(flaky);
    failNext = true;
    await expect(store.addRoot('/lost')).rejects.toThrow('simulated rename failure');
    expect(store.get().roots).toEqual([path.join(homeDir, 'Coding')]);
    expect((await store.addRoot('/kept')).roots).toEqual([path.join(homeDir, 'Coding'), '/kept']);
  });

  it('throws when used before load()', async () => {
    const store = createSettingsStore({ userDataDir, homeDir });
    expect(() => store.get()).toThrow(/not loaded/);
    await expect(store.addRoot('/a')).rejects.toThrow(/not loaded/);
  });
});

describe('the settings list cap (ADR-0030)', () => {
  const items = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

  it.each([
    { field: 'roots', add: 'addRoot' },
    { field: 'ignorePatterns', add: 'addIgnorePattern' },
    { field: 'skipList', add: 'addSkipEntry' },
  ] as const)('lets only one of two $add calls started together fill the last slot', async ({ field, add }) => {
    const store = await loadedStore();
    const almostFull = items(SETTINGS_LIST_CAP - 1, 'item');
    await store.update((s) => ({ ...s, [field]: almostFull }));

    // Neither call awaits the other, so both are queued before either runs.
    const results = await Promise.allSettled([store[add]('first'), store[add]('second')]);

    expect(results[0]?.status).toBe('fulfilled');
    expect(results[1]).toEqual({ status: 'rejected', reason: expect.any(SettingsListCapError) });
    expect(store.get()[field]).toEqual([...almostFull, 'first']);
    expect(onDisk()[field]).toHaveLength(SETTINGS_LIST_CAP);
  });

  it.each([
    { field: 'roots', add: 'addRoot' },
    { field: 'ignorePatterns', add: 'addIgnorePattern' },
    { field: 'skipList', add: 'addSkipEntry' },
  ] as const)('rejects $add on a full list and leaves the file unchanged', async ({ field, add }) => {
    const store = await loadedStore();
    const full = items(SETTINGS_LIST_CAP, 'item');
    await store.update((s) => ({ ...s, [field]: full }));
    const before = readFileSync(settingsFile(), 'utf8');

    await expect(store[add]('one-more')).rejects.toThrow(SettingsListCapError);

    expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    expect(store.get()[field]).toEqual(full);
    // An item already in a full list is still a no-op, not a cap error.
    await expect(store[add]('item0')).resolves.toMatchObject({ [field]: full });
  });

  it('runs the check against the list as the queued write sees it, not as it was when the add was called', async () => {
    const store = await loadedStore();
    await store.update((s) => ({ ...s, ignorePatterns: items(SETTINGS_LIST_CAP - 1, 'item') }));

    // The list has room when the add is called; an earlier queued write fills it.
    const fill = store.update((s) => ({ ...s, ignorePatterns: items(SETTINGS_LIST_CAP, 'other') }));
    const add = store.addIgnorePattern('late');

    await fill;
    await expect(add).rejects.toThrow(SettingsListCapError);
    expect(onDisk().ignorePatterns).toEqual(items(SETTINGS_LIST_CAP, 'other'));
  });
});

describe('plugin records (ADR-0047 clause 1)', () => {
  const lint: PluginRecord = {
    path: '/plugins/lint',
    kind: 'folder',
    enabled: true,
    approvedHashes: { command: 'c1', manifest: 'm1' },
  };
  const size: PluginRecord = { path: '/plugins/size', kind: 'executable', enabled: false, approvedHashes: null };

  const writeFile = (contents: Record<string, unknown>) => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ roots: ['/a'], ...contents }));
  };

  const loadFile = (contents: Record<string, unknown>) => {
    writeFile(contents);
    return createSettingsStore({ userDataDir, homeDir }).load();
  };

  // The queue of the store created last, wrapped by the mock above.
  const queueOf = () => vi.mocked(createWriteQueue).mock.results.at(-1)!.value as Mock;

  async function storeWith(plugins: PluginRecord[]) {
    writeFile({ plugins });
    return loadedStore();
  }

  describe('defaults and loading', () => {
    it('defaults to no plugins and saves plugins [] on first launch', async () => {
      expect(defaultSettings(homeDir).plugins).toEqual([]);
      const store = await loadedStore();
      expect(store.get().plugins).toEqual([]);
      expect(onDisk().plugins).toEqual([]);
    });

    it('loads a settings file with no plugins key as plugins [], keeping the other fields', async () => {
      const result = await loadFile({});
      expect(result.source).toBe('file');
      expect(result.settings.plugins).toEqual([]);
      expect(result.settings.roots).toEqual(['/a']);
    });

    it.each([null, 'x', { path: '/p' }])('loads a plugins value of %j as plugins []', async (plugins) => {
      const result = await loadFile({ plugins });
      expect(result.source).toBe('file');
      expect(result.settings.plugins).toEqual([]);
    });

    it('round-trips typed plugin records through a new store instance', async () => {
      const result = await loadFile({ plugins: [lint, size] });
      expect(result.settings.plugins).toEqual([lint, size]);
    });

    it('drops an entry with a relative path, an unknown kind or a non-boolean enabled, and keeps the rest', async () => {
      const result = await loadFile({
        plugins: [
          lint,
          { ...size, path: 'plugins/relative' },
          { ...size, path: './here' },
          { ...size, path: 42 },
          { ...size, path: '/plugins/script', kind: 'script' },
          { ...size, path: '/plugins/yes', enabled: 'true' },
          { ...size, path: '/plugins/missing', enabled: undefined },
          'not a record',
          null,
          size,
        ],
      });
      expect(result.source).toBe('file');
      expect(result.settings.plugins).toEqual([lint, size]);
      expect(result.settings.roots).toEqual(['/a']);
    });

    it('keeps the first of two entries with the same path', async () => {
      const result = await loadFile({ plugins: [lint, { ...lint, kind: 'executable' }] });
      expect(result.settings.plugins).toEqual([lint]);
    });

    it.each([
      { name: 'a string', approvedHashes: 'abc' },
      { name: 'no command', approvedHashes: { manifest: 'm1' } },
      { name: 'a number command', approvedHashes: { command: 1 } },
      { name: 'a number manifest', approvedHashes: { command: 'c1', manifest: 2 } },
      { name: 'a missing key', approvedHashes: undefined },
    ])('loads approvedHashes holding $name as null and disables the plugin', async ({ approvedHashes }) => {
      const result = await loadFile({ plugins: [{ ...lint, approvedHashes }] });
      expect(result.settings.plugins).toEqual([{ ...lint, enabled: false, approvedHashes: null }]);
    });

    it('keeps approved hashes without a manifest, and drops unknown keys from a record', async () => {
      const result = await loadFile({
        plugins: [{ ...size, enabled: true, approvedHashes: { command: 'c2', extra: 1 }, extra: true }],
      });
      expect(result.settings.plugins).toEqual([{ ...size, enabled: true, approvedHashes: { command: 'c2' } }]);
    });
  });

  describe('addPlugin', () => {
    it('stores the plugin by its path and kind, disabled and unapproved', async () => {
      const store = await loadedStore();
      await expect(store.addPlugin({ path: '/plugins/size', kind: 'executable' })).resolves.toEqual({ ok: true });
      expect(store.get().plugins).toEqual([size]);
      expect(onDisk().plugins).toEqual([size]);
    });

    it('stores enabled false and approvedHashes null whatever the caller passes', async () => {
      const store = await loadedStore();
      const sneaky = { ...lint } as unknown as NewPlugin;
      await expect(store.addPlugin(sneaky)).resolves.toEqual({ ok: true });
      expect(onDisk().plugins).toEqual([{ path: lint.path, kind: 'folder', enabled: false, approvedHashes: null }]);
    });

    it.each(['plugins/relative', './plugin', '', 42])(
      'rejects the path %j and leaves the file unchanged',
      async (pluginPath) => {
        const store = await storeWith([size]);
        const before = readFileSync(settingsFile(), 'utf8');
        await expect(
          store.addPlugin({ path: pluginPath as string, kind: 'executable' }),
        ).resolves.toEqual({ ok: false, error: 'invalid-path' });
        expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
        expect(store.get().plugins).toEqual([size]);
      },
    );

    it('rejects a path already stored and leaves the file unchanged', async () => {
      const store = await storeWith([size]);
      const before = readFileSync(settingsFile(), 'utf8');
      await expect(store.addPlugin({ path: size.path, kind: 'folder' })).resolves.toEqual({
        ok: false,
        error: 'duplicate-path',
      });
      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    });

    it('rejects an unknown kind and leaves the file unchanged', async () => {
      const store = await storeWith([size]);
      const before = readFileSync(settingsFile(), 'utf8');
      await expect(store.addPlugin({ path: '/plugins/new', kind: 'script' as 'folder' })).resolves.toEqual({
        ok: false,
        error: 'invalid-kind',
      });
      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    });

    it('runs in the write queue', async () => {
      const store = await loadedStore();
      const queue = queueOf();
      queue.mockClear();
      await store.addPlugin({ path: '/plugins/size', kind: 'executable' });
      expect(queue).toHaveBeenCalledTimes(1);
    });

    it('keeps both plugins when two adds arrive together', async () => {
      const store = await loadedStore();
      await Promise.all([
        store.addPlugin({ path: '/plugins/size', kind: 'executable' }),
        store.addPlugin({ path: '/plugins/lint', kind: 'folder' }),
      ]);
      expect(onDisk().plugins.map((plugin: PluginRecord) => plugin.path)).toEqual(['/plugins/size', '/plugins/lint']);
    });

    it('lets only one of two adds of the same path that arrive together succeed', async () => {
      const store = await loadedStore();
      const results = await Promise.all([
        store.addPlugin({ path: '/plugins/size', kind: 'executable' }),
        store.addPlugin({ path: '/plugins/size', kind: 'folder' }),
      ]);
      expect(results).toEqual([{ ok: true }, { ok: false, error: 'duplicate-path' }]);
      expect(onDisk().plugins).toEqual([size]);
    });
  });

  describe('the list cap (ADR-0030)', () => {
    const plugins = (count: number, prefix: string): PluginRecord[] =>
      Array.from({ length: count }, (_, i) => ({ ...size, path: `/${prefix}/${i}` }));

    it('lets only one of two adds started together fill the last slot', async () => {
      const store = await storeWith(plugins(SETTINGS_LIST_CAP - 1, 'p'));

      // Neither call awaits the other, so both are queued before either runs.
      const results = await Promise.allSettled([
        store.addPlugin({ path: '/first', kind: 'executable' }),
        store.addPlugin({ path: '/second', kind: 'executable' }),
      ]);

      expect(results[0]).toEqual({ status: 'fulfilled', value: { ok: true } });
      expect(results[1]).toEqual({ status: 'rejected', reason: expect.any(SettingsListCapError) });
      expect(onDisk().plugins).toHaveLength(SETTINGS_LIST_CAP);
      expect(store.get().plugins.at(-1)?.path).toBe('/first');
    });

    it('rejects an add on a full list and leaves the file unchanged', async () => {
      const full = plugins(SETTINGS_LIST_CAP, 'p');
      const store = await storeWith(full);
      const before = readFileSync(settingsFile(), 'utf8');

      await expect(store.addPlugin({ path: '/one-more', kind: 'folder' })).rejects.toThrow(SettingsListCapError);

      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
      expect(store.get().plugins).toEqual(full);
    });

    it('checks the list as the queued write sees it, not as it was when the add was called', async () => {
      const store = await storeWith(plugins(SETTINGS_LIST_CAP - 1, 'p'));

      // The list has room when the add is called; an earlier queued write fills it.
      const fill = store.update((s) => ({ ...s, plugins: plugins(SETTINGS_LIST_CAP, 'other') }));
      const add = store.addPlugin({ path: '/late', kind: 'folder' });

      await fill;
      await expect(add).rejects.toThrow(SettingsListCapError);
      expect(onDisk().plugins).toEqual(plugins(SETTINGS_LIST_CAP, 'other'));
    });
  });

  describe('updatePlugin', () => {
    it('sets enabled and approvedHashes and keeps the path and kind', async () => {
      const store = await storeWith([size, lint]);
      const hashes = { command: 'c9' };
      await expect(store.updatePlugin(size.path, { enabled: true, approvedHashes: hashes })).resolves.toEqual({
        ok: true,
      });
      expect(onDisk().plugins).toEqual([{ ...size, enabled: true, approvedHashes: hashes }, lint]);
    });

    it('changes only the fields the patch holds', async () => {
      const store = await storeWith([lint]);
      await store.updatePlugin(lint.path, { enabled: false });
      expect(onDisk().plugins).toEqual([{ ...lint, enabled: false }]);
      await store.updatePlugin(lint.path, { approvedHashes: null });
      expect(onDisk().plugins).toEqual([{ ...lint, enabled: false, approvedHashes: null }]);
    });

    it('never changes the path or kind, even when the patch holds them', async () => {
      const store = await storeWith([lint]);
      const patch = { path: '/elsewhere', kind: 'executable', enabled: false } as unknown as { enabled: boolean };
      await expect(store.updatePlugin(lint.path, patch)).resolves.toEqual({ ok: true });
      expect(onDisk().plugins).toEqual([{ ...lint, enabled: false }]);
    });

    it('returns unknown-plugin for a path not stored and leaves the file unchanged', async () => {
      const store = await storeWith([size]);
      const before = readFileSync(settingsFile(), 'utf8');
      await expect(store.updatePlugin('/plugins/gone', { enabled: true })).resolves.toEqual({
        ok: false,
        error: 'unknown-plugin',
      });
      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    });

    it('rejects a patch with a bad value and leaves the file unchanged', async () => {
      const store = await storeWith([size]);
      const before = readFileSync(settingsFile(), 'utf8');
      const patch = { approvedHashes: { command: 7 } } as unknown as { enabled: boolean };
      await expect(store.updatePlugin(size.path, patch)).rejects.toThrow('Invalid settings');
      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
      expect(store.get().plugins).toEqual([size]);
    });

    it('runs in the write queue, so it sees a plugin whose add was queued just before', async () => {
      const store = await loadedStore();
      const queue = queueOf();
      queue.mockClear();
      const add = store.addPlugin({ path: size.path, kind: 'executable' });
      const hashes = { command: 'c9' };
      const enable = store.updatePlugin(size.path, { enabled: true, approvedHashes: hashes });
      await expect(Promise.all([add, enable])).resolves.toEqual([{ ok: true }, { ok: true }]);
      expect(queue).toHaveBeenCalledTimes(2);
      expect(onDisk().plugins).toEqual([{ ...size, enabled: true, approvedHashes: hashes }]);
    });
  });

  // ADR-0055 clause 11: the version the approved describe declared.
  describe('protocolVersion', () => {
    it('reads a stored record without the field as version 0', async () => {
      const result = await loadFile({ plugins: [lint] });
      const [record] = result.settings.plugins;
      expect(record).not.toHaveProperty('protocolVersion');
      expect(pluginProtocolVersion(record!)).toBe(0);
    });

    it('keeps a stored version 1 through a load', async () => {
      const result = await loadFile({ plugins: [{ ...lint, protocolVersion: 1 }] });
      expect(result.settings.plugins).toEqual([{ ...lint, protocolVersion: 1 }]);
      expect(pluginProtocolVersion(result.settings.plugins[0]!)).toBe(1);
    });

    it.each([0, 2, '1', null])('loads a stored protocolVersion of %j as no field, which reads as 0', async (protocolVersion) => {
      const result = await loadFile({ plugins: [{ ...lint, protocolVersion }] });
      expect(result.settings.plugins).toStrictEqual([lint]);
    });

    it('stores version 1 from a patch, inside the write queue', async () => {
      const store = await storeWith([size]);
      const queue = queueOf();
      queue.mockClear();
      const hashes = { command: 'c9' };
      await store.updatePlugin(size.path, { enabled: true, approvedHashes: hashes, protocolVersion: 1 });
      expect(queue).toHaveBeenCalledTimes(1);
      expect(onDisk().plugins).toEqual([{ ...size, enabled: true, approvedHashes: hashes, protocolVersion: 1 }]);
    });

    it('removes the field for a patch of version 0, and keeps it for a patch without one', async () => {
      const store = await storeWith([{ ...lint, protocolVersion: 1 }]);
      await store.updatePlugin(lint.path, { enabled: false });
      expect(onDisk().plugins).toEqual([{ ...lint, enabled: false, protocolVersion: 1 }]);
      await store.updatePlugin(lint.path, { protocolVersion: 0 });
      expect(onDisk().plugins).toStrictEqual([{ ...lint, enabled: false }]);
    });

    it('rejects a patch with an unsupported version and leaves the file unchanged', async () => {
      const store = await storeWith([lint]);
      const before = readFileSync(settingsFile(), 'utf8');
      const patch = { protocolVersion: 2 } as unknown as PluginPatch;
      await expect(store.updatePlugin(lint.path, patch)).rejects.toThrow('Invalid settings');
      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    });

    it('accepts a whole-settings update whose record holds version 0 or 1', async () => {
      const store = await storeWith([]);
      const plugins: PluginRecord[] = [{ ...lint, protocolVersion: 0 }, { ...size, protocolVersion: 1 }];
      await expect(store.update((s) => ({ ...s, plugins }))).resolves.toMatchObject({ plugins });
    });
  });

  // ADR-0047 clause 7: a plugin with no approved hashes never stays enabled.
  describe('enabled with no approved hashes', () => {
    const hashes = { command: 'c9' };

    it.each([
      { name: 'enabled true and null hashes', entry: { ...size, enabled: true }, loads: size },
      { name: 'enabled false and null hashes', entry: size, loads: size },
      { name: 'enabled true and hashes', entry: lint, loads: lint },
      { name: 'enabled false and hashes', entry: { ...lint, enabled: false }, loads: { ...lint, enabled: false } },
    ])('loads an entry with $name', async ({ entry, loads }) => {
      const result = await loadFile({ plugins: [entry] });
      expect(result.settings.plugins).toEqual([loads]);
    });

    it.each([
      { name: 'enables a plugin with null hashes', from: size, patch: { enabled: true }, stores: size },
      {
        name: 'clears the hashes of an enabled plugin',
        from: lint,
        patch: { approvedHashes: null },
        stores: { ...lint, enabled: false, approvedHashes: null },
      },
      {
        name: 'enables and clears the hashes together',
        from: lint,
        patch: { enabled: true, approvedHashes: null },
        stores: { ...lint, enabled: false, approvedHashes: null },
      },
      {
        name: 'enables a plugin with hashes',
        from: { ...lint, enabled: false },
        patch: { enabled: true },
        stores: lint,
      },
      {
        name: 'enables and approves together',
        from: size,
        patch: { enabled: true, approvedHashes: hashes },
        stores: { ...size, enabled: true, approvedHashes: hashes },
      },
    ])('updatePlugin $name', async ({ from, patch, stores }) => {
      const store = await storeWith([from as PluginRecord]);
      await expect(store.updatePlugin(from.path, patch as PluginPatch)).resolves.toEqual({ ok: true });
      expect(onDisk().plugins).toEqual([stores]);
      expect(store.get().plugins).toEqual([stores]);
    });

    it.each([
      { name: 'enabled true and null hashes', plugin: { ...size, enabled: true }, accepted: false },
      { name: 'enabled false and null hashes', plugin: size, accepted: true },
      { name: 'enabled true and hashes', plugin: lint, accepted: true },
    ])('save and update with $name', async ({ plugin, accepted }) => {
      const store = await loadedStore();
      const before = readFileSync(settingsFile(), 'utf8');
      const settings = { ...store.get(), plugins: [plugin] };
      const viaSave = store.save(settings);
      const viaUpdate = store.update(() => settings);
      if (accepted) {
        await expect(viaSave).resolves.toBeUndefined();
        await expect(viaUpdate).resolves.toEqual(settings);
        expect(onDisk().plugins).toEqual([plugin]);
      } else {
        await expect(viaSave).rejects.toThrow('Invalid settings');
        await expect(viaUpdate).rejects.toThrow('Invalid settings');
        expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
      }
    });
  });

  describe('removePlugin', () => {
    it('removes only the plugin at that path', async () => {
      const store = await storeWith([size, lint]);
      await expect(store.removePlugin(size.path)).resolves.toEqual({ ok: true });
      expect(onDisk().plugins).toEqual([lint]);
    });

    it('returns unknown-plugin for a path not stored and leaves the file unchanged', async () => {
      const store = await storeWith([size]);
      const before = readFileSync(settingsFile(), 'utf8');
      await expect(store.removePlugin('/plugins/gone')).resolves.toEqual({ ok: false, error: 'unknown-plugin' });
      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    });

    it('checks accepts against the record as it stands inside the queue', async () => {
      const store = await storeWith([size]);
      const accepts = vi.fn((record: PluginRecord) => record.approvedHashes === null);
      const approvedHashes = { command: 'a'.repeat(64) };
      const approve = store.updatePlugin(size.path, { enabled: true, approvedHashes });
      const refused = store.removePlugin(size.path, accepts);
      await expect(Promise.all([approve, refused])).resolves.toEqual([{ ok: true }, { ok: false, error: 'unknown-plugin' }]);
      expect(accepts).toHaveBeenCalledWith(expect.objectContaining({ path: size.path, approvedHashes }));
      expect(onDisk().plugins).toEqual([{ ...size, enabled: true, approvedHashes }]);
      await store.updatePlugin(size.path, { approvedHashes: null });
      await expect(store.removePlugin(size.path, accepts)).resolves.toEqual({ ok: true });
      expect(onDisk().plugins).toEqual([]);
    });

    it('runs in the write queue, so an update queued just after it finds nothing', async () => {
      const store = await storeWith([size]);
      const queue = queueOf();
      queue.mockClear();
      const remove = store.removePlugin(size.path);
      const enable = store.updatePlugin(size.path, { enabled: true });
      await expect(Promise.all([remove, enable])).resolves.toEqual([
        { ok: true },
        { ok: false, error: 'unknown-plugin' },
      ]);
      expect(queue).toHaveBeenCalledTimes(2);
      expect(onDisk().plugins).toEqual([]);
    });
  });

  describe('plugin settings values (ADR-0049 clause 12)', () => {
    it('writes a saved value under the plugin record, inside the write queue, by temp file and rename', async () => {
      writeFile({ plugins: [size, lint] });
      const opened: string[] = [];
      const renamed: Array<[string, string]> = [];
      const spyFs: JsonFs = {
        ...defaultJsonFs,
        open: (async (file: string, ...rest: unknown[]) => {
          opened.push(file);
          return (defaultJsonFs.open as (...args: unknown[]) => unknown)(file, ...rest);
        }) as JsonFs['open'],
        rename: async (from, to) => {
          renamed.push([String(from), String(to)]);
          return defaultJsonFs.rename(from, to);
        },
      };
      const store = await loadedStore(spyFs);
      const queue = queueOf();
      queue.mockClear();

      const saving = store.setPluginSettingValue(lint.path, 'mode', 'fast');
      // The queue holds the write before any file opens.
      expect(queue).toHaveBeenCalledTimes(1);
      expect(opened).toEqual([]);
      await expect(saving).resolves.toEqual({ ok: true });

      expect(onDisk().plugins).toEqual([size, { ...lint, settings: { mode: 'fast' } }]);
      expect(opened).toHaveLength(1);
      expect(path.basename(opened[0]!)).toMatch(/^settings\.json\.tmp-/);
      expect(renamed).toEqual([[opened[0], settingsFile()]]);
      expect(store.getPluginSettingValues(lint.path)).toEqual({ mode: 'fast' });
    });

    it('merges into the values as the last queued write left them, so two saves that arrive together both land', async () => {
      const store = await storeWith([lint]);
      await Promise.all([
        store.setPluginSettingValue(lint.path, 'mode', 'fast'),
        store.setPluginSettingValue(lint.path, 'limit', 3),
        store.setPluginSettingValue(lint.path, 'verbose', true),
      ]);
      expect(onDisk().plugins[0].settings).toEqual({ mode: 'fast', limit: 3, verbose: true });
    });

    it('keeps a stored value for a field the plugin no longer declares in the file after another write', async () => {
      writeFile({ plugins: [{ ...lint, settings: { dropped: 'old', mode: 'slow' } }] });
      const store = await loadedStore();
      await store.setPluginSettingValue(lint.path, 'mode', 'fast');
      await store.updatePlugin(lint.path, { enabled: false });
      expect(onDisk().plugins[0].settings).toEqual({ dropped: 'old', mode: 'fast' });

      // A new instance reads the undeclared value back too.
      const reloaded = await loadedStore();
      expect(reloaded.getPluginSettingValues(lint.path)).toEqual({ dropped: 'old', mode: 'fast' });
    });

    it('leaves an undeclared stored value out of what the Settings view gets', async () => {
      writeFile({ plugins: [{ ...lint, settings: { dropped: 'old', mode: 'slow' } }] });
      const store = await loadedStore();
      const describe = {
        contributions: [{ kind: 'settings.section', id: 'prefs', title: 'Prefs' }],
        settingsFields: [{ id: 'mode', label: 'Mode', type: 'text' }],
      } as unknown as PluginDescribe;
      const sections = pluginSettingsSections(store.get().plugins, () => describe);
      expect(sections.map((section) => section.values)).toEqual([{ mode: 'slow' }]);
      expect(onDisk().plugins[0].settings).toEqual({ dropped: 'old', mode: 'slow' });
    });

    it('stores a field id such as __proto__ as an own key, leaving the prototype alone', async () => {
      const store = await storeWith([lint]);
      await store.setPluginSettingValue(lint.path, '__proto__', 'x');
      const values = store.getPluginSettingValues(lint.path);
      expect(Object.getPrototypeOf(values)).toBe(Object.prototype);
      expect(Object.hasOwn(values, '__proto__')).toBe(true);
    });

    it('returns unknown-plugin for a path not stored and leaves the file unchanged', async () => {
      const store = await storeWith([lint]);
      const before = readFileSync(settingsFile(), 'utf8');
      await expect(store.setPluginSettingValue('/plugins/gone', 'mode', 'x')).resolves.toEqual({
        ok: false,
        error: 'unknown-plugin',
      });
      expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    });

    it.each([
      { accepts: false, expected: { ok: false, error: 'unknown-plugin' }, mode: undefined },
      { accepts: true, expected: { ok: true }, mode: 'x' },
    ])('passes accepts the record as the queued write sees it, and saves only when it returns true ($accepts)', async ({ accepts, expected, mode }) => {
      const store = await storeWith([lint]);
      const seen: boolean[] = [];
      // Queued ahead of the save, so only a check inside the queue sees it.
      const enabling = store.updatePlugin(lint.path, { enabled: !lint.enabled });
      const saving = store.setPluginSettingValue(lint.path, 'mode', 'x', (record) => {
        seen.push(record.enabled);
        return accepts;
      });
      await enabling;
      await expect(saving).resolves.toEqual(expected);
      expect(seen).toEqual([!lint.enabled]);
      expect(onDisk().plugins[0].settings?.mode).toBe(mode);
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, null, { a: 1 }, ['a']])(
      'rejects the value %j and leaves the file unchanged',
      async (value) => {
        const store = await storeWith([lint]);
        const before = readFileSync(settingsFile(), 'utf8');
        await expect(store.setPluginSettingValue(lint.path, 'mode', value as never)).rejects.toThrow('Invalid settings');
        expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
      },
    );

    it('loads string, boolean and finite number values, drops any other value and keeps every key', async () => {
      const result = await loadFile({
        plugins: [{ ...lint, settings: { a: 'x', b: true, c: 2, d: null, e: { f: 1 }, g: [1], 'not-declared': 'kept' } }],
      });
      expect(result.settings.plugins).toEqual([{ ...lint, settings: { a: 'x', b: true, c: 2, 'not-declared': 'kept' } }]);
    });

    it.each([null, 'x', ['a']])('loads a settings value of %j as no settings', async (settings) => {
      const result = await loadFile({ plugins: [{ ...lint, settings }] });
      expect(result.settings.plugins).toEqual([lint]);
    });

    it('keeps the values when the plugin is disabled, and drops them with the record on remove', async () => {
      const store = await storeWith([lint]);
      await store.setPluginSettingValue(lint.path, 'mode', 'fast');
      await store.updatePlugin(lint.path, { enabled: false });
      expect(onDisk().plugins[0].settings).toEqual({ mode: 'fast' });
      await store.removePlugin(lint.path);
      expect(store.getPluginSettingValues(lint.path)).toEqual({});
    });
  });

  it('keeps plugin edits and other settings edits that arrive together', async () => {
    const store = await loadedStore();
    await Promise.all([store.addRoot('/work'), store.addPlugin({ path: size.path, kind: 'executable' })]);
    expect(onDisk()).toMatchObject({ roots: [path.join(homeDir, 'Coding'), '/work'], plugins: [size] });
  });

  it.each([
    { name: 'a relative path', plugins: [{ ...size, path: 'relative' }] },
    { name: 'an unknown kind', plugins: [{ ...size, kind: 'script' }] },
    { name: 'a non-boolean enabled', plugins: [{ ...size, enabled: 1 }] },
    { name: 'malformed hashes', plugins: [{ ...size, approvedHashes: { manifest: 'm1' } }] },
    { name: 'a repeated path', plugins: [size, size] },
    { name: 'a non-list', plugins: {} },
  ])('rejects a save whose plugins hold $name and writes nothing', async ({ plugins }) => {
    const store = await loadedStore();
    const before = readFileSync(settingsFile(), 'utf8');
    const settings = { ...store.get(), plugins: plugins as PluginRecord[] };
    await expect(store.save(settings)).rejects.toThrow('Invalid settings');
    expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
  });
});

describe('first launch', () => {
  it('saves exactly HOME/Coding as the only root and never creates that folder', async () => {
    const { settings, source } = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(source).toBe('defaults');
    expect(settings.roots).toEqual([path.join(homeDir, 'Coding')]);
    expect(onDisk()).toEqual({ ...settings, groups: [], groupMembers: [], foldedSections: [] });
    expect(readdirSync(userDataDir)).toEqual(['settings.json']);
    // Only userData exists under the temp folder: no home, no Coding.
    expect(readdirSync(base)).toEqual(['userData']);
  });

  it('reads the saved root on the next launch even if the home folder changes', async () => {
    await createSettingsStore({ userDataDir, homeDir }).load();
    const { settings, source } = await createSettingsStore({ userDataDir, homeDir: '/elsewhere' }).load();
    expect(source).toBe('file');
    expect(settings.roots).toEqual([path.join(homeDir, 'Coding')]);
  });

  it('still loads the defaults when saving them fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing: JsonFs = {
      ...defaultJsonFs,
      rename: async () => {
        throw new Error('read-only disk');
      },
    };
    const store = createSettingsStore({ userDataDir, homeDir }, failing);
    const { settings, source } = await store.load();

    expect(source).toBe('defaults');
    expect(settings.roots).toEqual([path.join(homeDir, 'Coding')]);
    expect(store.get()).toEqual(settings);
    expect(warn).toHaveBeenCalledWith('Could not save the default settings', expect.any(Error));
    warn.mockRestore();
  });
});

describe('loading a file with missing fields', () => {
  it('fills each missing field from the defaults and keeps the saved ones', async () => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ roots: [], ignorePatterns: ['x/**'], extra: true }));

    const { settings, source } = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(source).toBe('file');
    expect(settings).toEqual({
      roots: [],
      ignorePatterns: ['x/**'],
      skipList: [...DEFAULT_SKIP_LIST],
      sort: 'name',
      filter: 'all',
      typeFilter: [],
      fetchOnRefresh: false,
      allowFastForward: false,
      showHostCounts: false,
      theme: 'system',
      plugins: [],
    });
  });

  it('loads a settings.json saved before the type filter existed with typeFilter []', async () => {
    mkdirSync(userDataDir, { recursive: true });
    const legacy = {
      roots: ['/work'],
      ignorePatterns: [],
      skipList: ['node_modules'],
      sort: 'lastCommit',
      filter: 'changes',
    };
    writeFileSync(settingsFile(), JSON.stringify(legacy));

    const { settings, source } = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(source).toBe('file');
    expect(settings).toEqual({
      ...legacy,
      typeFilter: [],
      fetchOnRefresh: false,
      allowFastForward: false,
      showHostCounts: false,
      theme: 'system',
      plugins: [],
    });
  });

  describe('showHostCounts (ADR-0043 clause 1)', () => {
    const load = async (stored: Record<string, unknown>) => {
      mkdirSync(userDataDir, { recursive: true });
      writeFileSync(settingsFile(), JSON.stringify({ roots: ['/a'], ...stored }));
      return createSettingsStore({ userDataDir, homeDir }).load();
    };

    it('loads as false when the file has no such key', async () => {
      const result = await load({});
      expect(result.source).toBe('file');
      expect(result.settings.showHostCounts).toBe(false);
    });

    it.each(['true', 1, null, {}])('loads %j as false and keeps the other saved fields', async (value) => {
      const result = await load({ showHostCounts: value });
      expect(result.source).toBe('file');
      expect(result.settings.showHostCounts).toBe(false);
      expect(result.settings.roots).toEqual(['/a']);
    });

    it('loads a stored true as true', async () => {
      const result = await load({ showHostCounts: true });
      expect(result.source).toBe('file');
      expect(result.settings.showHostCounts).toBe(true);
    });
  });

  it.each(['true', 1, null])('moves the file aside when fetchOnRefresh is %j, and keeps the fetch off', async (value) => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ roots: ['/a'], fetchOnRefresh: value }));

    const result = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(result.source).toBe('recovered');
    expect(result.settings.fetchOnRefresh).toBe(false);
  });

  it.each(['true', 1, null])(
    'moves the file aside when allowFastForward is %j, and keeps updates off',
    async (value) => {
      mkdirSync(userDataDir, { recursive: true });
      writeFileSync(settingsFile(), JSON.stringify({ roots: ['/a'], allowFastForward: value }));

      const result = await createSettingsStore({ userDataDir, homeDir }).load();

      expect(result.source).toBe('recovered');
      expect(result.settings.allowFastForward).toBe(false);
    },
  );

  it('drops repeated items from each list field, keeping the first', async () => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(
      settingsFile(),
      JSON.stringify({
        roots: ['/a', '/b', '/a'],
        ignorePatterns: ['x', 'x'],
        skipList: ['s', 't', 's', 't'],
        typeFilter: ['go', 'node', 'go'],
      }),
    );

    const { settings } = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(settings).toMatchObject({
      roots: ['/a', '/b'],
      ignorePatterns: ['x'],
      skipList: ['s', 't'],
      typeFilter: ['go', 'node'],
    });
  });

  it('moves the file aside when typeFilter holds an unknown type', async () => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ roots: ['/a'], typeFilter: ['rust', 'cobol'] }));

    const result = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(result.source).toBe('recovered');
    expect(result.settings.typeFilter).toEqual([]);
  });

  it('still moves the file aside when a field it has holds a bad value', async () => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify({ roots: ['/a'], skipList: [1, 2] }));

    const result = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(result.source).toBe('recovered');
    expect(result.settings.skipList).toEqual([...DEFAULT_SKIP_LIST]);
    expect(result.backupPath).toMatch(/settings\.json\.corrupt-\d+$/);
  });
});

describe('the theme setting (ADR-0017 clause 8)', () => {
  const writeFile = (contents: Record<string, unknown>) => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(contents));
  };

  it('defaults to system on first launch and saves that', async () => {
    const store = await loadedStore();
    expect(store.get().theme).toBe('system');
    expect(onDisk().theme).toBe('system');
  });

  it('loads system when settings.json has no theme key, keeping the other fields', async () => {
    writeFile({ roots: ['/a'], fetchOnRefresh: true });
    const result = await createSettingsStore({ userDataDir, homeDir }).load();
    expect(result.source).toBe('file');
    expect(result.settings).toMatchObject({ theme: 'system', roots: ['/a'], fetchOnRefresh: true });
  });

  it.each(['Dark', 'auto', '', null, 1, true, ['dark'], { theme: 'dark' }])(
    'loads system for the invalid theme %j, keeping the other fields and the file in place',
    async (theme) => {
      writeFile({ roots: ['/a'], theme });
      const result = await createSettingsStore({ userDataDir, homeDir }).load();
      expect(result.source).toBe('file');
      expect(result.backupPath).toBeUndefined();
      expect(result.settings).toMatchObject({ theme: 'system', roots: ['/a'] });
      expect(readdirSync(userDataDir)).toEqual(['settings.json']);
    },
  );

  it.each(['system', 'light', 'dark'] as const)('loads a saved %j as written', async (theme) => {
    writeFile({ theme });
    expect((await createSettingsStore({ userDataDir, homeDir }).load()).settings.theme).toBe(theme);
  });

  it('rejects a save with an invalid theme and writes nothing', async () => {
    const store = await loadedStore();
    const before = readFileSync(settingsFile(), 'utf8');
    await expect(store.save({ ...store.get(), theme: 'sepia' as never })).rejects.toThrow('Invalid settings');
    expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
  });

  it('saves theme dark only to settings.json, through a temp file and rename, and never touches localStorage', async () => {
    const store = await loadedStore();
    const opened: string[] = [];
    const renamed: Array<[string, string]> = [];
    const spyFs: JsonFs = {
      ...defaultJsonFs,
      open: (async (file: string, ...rest: unknown[]) => {
        opened.push(file);
        return (defaultJsonFs.open as (...args: unknown[]) => unknown)(file, ...rest);
      }) as JsonFs['open'],
      rename: async (from, to) => {
        renamed.push([String(from), String(to)]);
        return defaultJsonFs.rename(from, to);
      },
    };
    const spied = createSettingsStore({ userDataDir, homeDir }, spyFs);
    await spied.load();
    // Any read, write or call on localStorage lands in `touched`.
    const touched: PropertyKey[] = [];
    const localStorage = new Proxy({}, { get: (_target, key) => void touched.push(key) });
    vi.stubGlobal('localStorage', localStorage);
    try {
      await spied.save({ ...store.get(), theme: 'dark' });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(touched).toEqual([]);
    expect(opened).toHaveLength(1);
    expect(path.dirname(opened[0]!)).toBe(userDataDir);
    expect(path.basename(opened[0]!)).toMatch(/^settings\.json\.tmp-/);
    expect(renamed).toEqual([[opened[0], settingsFile()]]);
    expect(readdirSync(userDataDir)).toEqual(['settings.json']);
    expect(readdirSync(base)).toEqual(['userData']);
    expect(onDisk().theme).toBe('dark');
  });
});

describe('repo groups (ADR-0040)', () => {
  const writeFile = (contents: Record<string, unknown>) => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(contents));
  };

  // Counts writes after load: each atomic write opens exactly one temp file.
  // A first launch writes the defaults during load, which is not counted.
  // Setting `failRenames` makes each later write fail at its rename.
  async function countingStore(options: SettingsStoreOptions = {}) {
    const opened: string[] = [];
    const control = { failRenames: false };
    const fs: JsonFs = {
      ...defaultJsonFs,
      open: (async (file: string, ...rest: unknown[]) => {
        opened.push(file);
        return (defaultJsonFs.open as (...args: unknown[]) => unknown)(file, ...rest);
      }) as JsonFs['open'],
      rename: async (from, to) =>
        control.failRenames ? Promise.reject(new Error('disk full')) : defaultJsonFs.rename(from, to),
    };
    const store = await loadedStore(fs, options);
    const atLoad = opened.length;
    return { store, writes: () => opened.length - atLoad, control };
  }

  const fileText = () => readFileSync(settingsFile(), 'utf8');

  async function storeWithGroups(names: string[], options: SettingsStoreOptions = {}) {
    const counted = await countingStore(options);
    for (const name of names) expect(await counted.store.createGroup(name)).toEqual(CHANGED);
    const ids = counted.store.listGroups().groups.map((group) => group.id);
    return { ...counted, ids };
  }

  describe('loading', () => {
    it('loads a settings file without group keys as empty lists, keeping the other fields', async () => {
      writeFile({ roots: ['/a'], theme: 'dark' });
      const store = createSettingsStore({ userDataDir, homeDir });
      const { settings, source } = await store.load();
      expect(source).toBe('file');
      expect(settings).toMatchObject({ roots: ['/a'], theme: 'dark' });
      expect(store.listGroups()).toEqual({ groups: [], groupMembers: [] });
    });

    it('loads group keys that are not lists as empty lists', async () => {
      writeFile({ roots: ['/a'], groups: { id: 'g' }, groupMembers: 'x' });
      const store = createSettingsStore({ userDataDir, homeDir });
      expect((await store.load()).source).toBe('file');
      expect(store.listGroups()).toEqual({ groups: [], groupMembers: [] });
    });

    it('drops entries with missing or wrong-typed fields and keeps the good ones', async () => {
      writeFile({
        groups: [
          { id: 'g1', name: 'Work' },
          { id: 'g2' },
          { name: 'No id' },
          { id: 3, name: 'Number id' },
          { id: 'g4', name: null },
          'g5',
          null,
          { id: 'g1', name: 'Repeated id' },
          { id: 'g6', name: 'Side', extra: true },
        ],
        groupMembers: [
          { realpath: '/r/a', originUrl: 'https://example.com/a.git', groupId: 'g1' },
          { realpath: '/r/b', originUrl: null, groupId: 'g6' },
          { realpath: '/r/c', groupId: 'g1' },
          { realpath: '/r/d', originUrl: 7, groupId: 'g1' },
          { realpath: '/r/e', originUrl: null },
          { originUrl: null, groupId: 'g1' },
          { realpath: 9, originUrl: null, groupId: 'g1' },
          { realpath: '/r/f', originUrl: null, groupId: 4 },
          { realpath: '/r/a', originUrl: null, groupId: 'g6' },
          [],
        ],
      });
      const store = createSettingsStore({ userDataDir, homeDir });
      expect((await store.load()).source).toBe('file');
      expect(store.listGroups()).toEqual({
        groups: [
          { id: 'g1', name: 'Work' },
          { id: 'g6', name: 'Side' },
        ],
        groupMembers: [
          { realpath: '/r/a', originUrl: 'https://example.com/a.git', groupId: 'g1' },
          { realpath: '/r/b', originUrl: null, groupId: 'g6' },
        ],
      });
    });

    it('starts with no groups when the settings file is unusable', async () => {
      writeFile({ roots: 'bad', groups: [{ id: 'g1', name: 'Work' }] });
      const store = createSettingsStore({ userDataDir, homeDir });
      expect((await store.load()).source).toBe('recovered');
      expect(store.listGroups()).toEqual({ groups: [], groupMembers: [] });
    });

    it('round-trips groups and members through a new store instance', async () => {
      const { store, ids } = await storeWithGroups(['Work']);
      await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!);
      const second = createSettingsStore({ userDataDir, homeDir });
      await second.load();
      expect(second.listGroups()).toEqual(store.listGroups());
      expect(readdirSync(userDataDir)).toEqual(['settings.json']);
    });
  });

  describe('createGroup', () => {
    it('trims the name and gives the group an id from crypto.randomUUID', async () => {
      const { store, writes } = await countingStore();
      crypto.randomUUID.mockReturnValueOnce('00000000-0000-4000-8000-000000000001');
      expect(await store.createGroup('  Work  ')).toEqual(CHANGED);
      expect(store.listGroups().groups).toEqual([{ id: '00000000-0000-4000-8000-000000000001', name: 'Work' }]);
      expect(onDisk().groups).toEqual([{ id: '00000000-0000-4000-8000-000000000001', name: 'Work' }]);
      expect(writes()).toBe(1);
    });

    it('gives each group its own id', async () => {
      const { ids } = await storeWithGroups(['A', 'B']);
      expect(new Set(ids).size).toBe(2);
    });

    it.each(['', '   ', 'x'.repeat(61), ` ${'x'.repeat(61)} `])('rejects the name %j as invalid-name and writes nothing', async (name) => {
      const { store, writes } = await countingStore();
      const before = fileText();
      expect(await store.createGroup(name)).toEqual({ ok: false, error: 'invalid-name' });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(0);
    });

    it('accepts a name of exactly 60 characters after trimming', async () => {
      const { store } = await countingStore();
      expect(await store.createGroup(` ${'x'.repeat(60)} `)).toEqual(CHANGED);
      expect(store.listGroups().groups[0]?.name).toBe('x'.repeat(60));
    });

    it('rejects a name equal to an existing one ignoring case as duplicate-name', async () => {
      const { store, writes } = await storeWithGroups(['Work']);
      const before = fileText();
      expect(await store.createGroup(' wORK ')).toEqual({ ok: false, error: 'duplicate-name' });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(1);
    });

    it('allows 100 groups and rejects the 101st as limit', async () => {
      const groups = Array.from({ length: 100 }, (_, i) => ({ id: `g${i}`, name: `Group ${i}` }));
      // Seed the file directly so the test does not make 100 writes.
      writeFile({ roots: ['/a'], groups: groups.slice(1) });
      const almostFull = await loadedStore();
      expect(await almostFull.createGroup('Last')).toEqual(CHANGED);
      expect(almostFull.listGroups().groups).toHaveLength(100);

      writeFile({ roots: ['/a'], groups });
      const { store, writes } = await countingStore();
      expect(store.listGroups().groups).toHaveLength(100);
      const before = fileText();
      expect(await store.createGroup('One more')).toEqual({ ok: false, error: 'limit' });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(0);
    });

    it('lets only one of two creates of the same name that arrive together succeed', async () => {
      const { store } = await countingStore();
      const results = await Promise.all([store.createGroup('Work'), store.createGroup('work')]);
      expect(results).toEqual([CHANGED, { ok: false, error: 'duplicate-name' }]);
      expect(onDisk().groups).toHaveLength(1);
    });
  });

  describe('renameGroup', () => {
    it('changes only that group name and leaves the members byte-identical', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work', 'Side']);
      await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!);
      await store.moveRepo('/r/b', null, ids[1]!);
      const membersBefore = JSON.stringify(onDisk().groupMembers);
      const writesBefore = writes();

      expect(await store.renameGroup(ids[0]!, '  Office ')).toEqual({ ok: true });

      expect(writes()).toBe(writesBefore + 1);
      expect(onDisk().groups).toEqual([
        { id: ids[0], name: 'Office' },
        { id: ids[1], name: 'Side' },
      ]);
      expect(JSON.stringify(onDisk().groupMembers)).toBe(membersBefore);
    });

    it('allows changing only the case of the group own name', async () => {
      const { store, ids } = await storeWithGroups(['work']);
      expect(await store.renameGroup(ids[0]!, 'Work')).toEqual({ ok: true });
      expect(onDisk().groups).toEqual([{ id: ids[0], name: 'Work' }]);
    });

    it.each([
      { name: '', error: 'invalid-name' },
      { name: ' ', error: 'invalid-name' },
      { name: 'y'.repeat(61), error: 'invalid-name' },
      { name: 'SIDE', error: 'duplicate-name' },
    ])('rejects $name.length characters "$name" as $error and writes nothing', async ({ name, error }) => {
      const { store, ids, writes } = await storeWithGroups(['Work', 'Side']);
      const before = fileText();
      const writesBefore = writes();
      expect(await store.renameGroup(ids[0]!, name)).toEqual({ ok: false, error });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(writesBefore);
    });
  });

  describe('deleteGroup', () => {
    it('removes the group and every member record in it in one write', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work', 'Side']);
      await store.moveRepo('/r/a', null, ids[0]!);
      await store.moveRepo('/r/b', null, ids[1]!);
      await store.moveRepo('/r/c', 'https://example.com/c.git', ids[0]!);
      const writesBefore = writes();

      expect(await store.deleteGroup(ids[0]!)).toEqual(CHANGED);

      expect(writes()).toBe(writesBefore + 1);
      expect(onDisk().groups).toEqual([{ id: ids[1], name: 'Side' }]);
      expect(onDisk().groupMembers).toEqual([{ realpath: '/r/b', originUrl: null, groupId: ids[1] }]);
    });
  });

  describe('moveRepo', () => {
    it('stores the realpath, origin URL and group id', async () => {
      const { store, ids } = await storeWithGroups(['Work']);
      expect(await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!)).toEqual(CHANGED);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/a', originUrl: 'https://example.com/a.git', groupId: ids[0] },
      ]);
    });

    it('replaces the existing record for the realpath in one write', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work', 'Side']);
      await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!);
      await store.moveRepo('/r/b', null, ids[0]!);
      const writesBefore = writes();

      expect(await store.moveRepo('/r/a', 'https://example.com/a.git', ids[1]!)).toEqual(CHANGED);

      expect(writes()).toBe(writesBefore + 1);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/b', originUrl: null, groupId: ids[0] },
        { realpath: '/r/a', originUrl: 'https://example.com/a.git', groupId: ids[1] },
      ]);
    });

    it('removes the record when the group is null, and writes nothing when there is none', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work']);
      await store.moveRepo('/r/a', null, ids[0]!);
      await store.moveRepo('/r/b', null, ids[0]!);

      expect(await store.moveRepo('/r/a', null, null)).toEqual(CHANGED);
      expect(onDisk().groupMembers).toEqual([{ realpath: '/r/b', originUrl: null, groupId: ids[0] }]);

      const writesBefore = writes();
      expect(await store.moveRepo('/r/none', null, null)).toEqual(UNCHANGED);
      expect(writes()).toBe(writesBefore);
    });

    it.each([
      { name: 'an unknown URL to another group keeps the stored URL', url: undefined, to: 1, stored: 'https://example.com/a.git' },
      {
        name: 'an unknown URL to the same group keeps the stored URL',
        url: undefined,
        to: 0,
        stored: 'https://example.com/a.git',
        result: UNCHANGED,
      },
      { name: 'an unknown URL for a repo with no record stores null', url: undefined, to: 1, stored: null, fresh: true },
      { name: 'a new URL replaces the stored URL', url: 'https://example.com/new.git', to: 1, stored: 'https://example.com/new.git' },
      { name: 'a known missing remote replaces the stored URL', url: null, to: 1, stored: null },
    ])('$name', async ({ url, to, stored, fresh, result = CHANGED }) => {
      const { store, ids } = await storeWithGroups(['Work', 'Side']);
      if (!fresh) await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!);
      expect(await store.moveRepo('/r/a', url, ids[to]!)).toEqual(result);
      expect(onDisk().groupMembers).toEqual([{ realpath: '/r/a', originUrl: stored, groupId: ids[to] }]);
    });

    it('keeps at most one record per realpath when two moves arrive together', async () => {
      const { store, ids } = await storeWithGroups(['Work', 'Side']);
      await Promise.all([store.moveRepo('/r/a', null, ids[0]!), store.moveRepo('/r/a', null, ids[1]!)]);
      expect(onDisk().groupMembers).toEqual([{ realpath: '/r/a', originUrl: null, groupId: ids[1] }]);
    });
  });

  describe('a group id that does not exist (ADR-0040 clause 7)', () => {
    it.each([
      { method: 'renameGroup', call: (s: SettingsStore) => s.renameGroup('missing', 'New') },
      { method: 'deleteGroup', call: (s: SettingsStore) => s.deleteGroup('missing') },
      { method: 'moveRepo', call: (s: SettingsStore) => s.moveRepo('/r/a', null, 'missing') },
    ])('$method returns unknown-group and writes nothing', async ({ call }) => {
      const { store, ids, writes } = await storeWithGroups(['Work']);
      await store.moveRepo('/r/a', null, ids[0]!);
      const before = fileText();
      const writesBefore = writes();
      expect(await call(store)).toEqual({ ok: false, error: 'unknown-group' });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(writesBefore);
    });

    it('fails a move queued just after the delete of its group', async () => {
      const { store, ids } = await storeWithGroups(['Work']);
      const [deleted, moved] = await Promise.all([store.deleteGroup(ids[0]!), store.moveRepo('/r/a', null, ids[0]!)]);
      expect(deleted).toEqual(CHANGED);
      expect(moved).toEqual({ ok: false, error: 'unknown-group' });
      expect(onDisk().groupMembers).toEqual([]);
    });

    it('lists a stored member whose group is gone as having no group', async () => {
      writeFile({
        groups: [{ id: 'g1', name: 'Work' }],
        groupMembers: [
          { realpath: '/r/a', originUrl: null, groupId: 'g1' },
          { realpath: '/r/b', originUrl: null, groupId: 'gone' },
        ],
      });
      const store = await loadedStore();
      expect(store.listGroups()).toEqual({
        groups: [{ id: 'g1', name: 'Work' }],
        groupMembers: [{ realpath: '/r/a', originUrl: null, groupId: 'g1' }],
      });
    });
  });

  it('keeps settings edits and group edits that arrive together, since both run in the write queue', async () => {
    const { store } = await countingStore();
    await Promise.all([store.addRoot('/work'), store.createGroup('Work'), store.setShowHostCounts(true)]);
    expect(onDisk()).toMatchObject({
      roots: [path.join(homeDir, 'Coding'), '/work'],
      showHostCounts: true,
      groups: [{ name: 'Work' }],
    });
  });

  it('keeps groups out of the settings that get() returns', async () => {
    const { store } = await storeWithGroups(['Work']);
    expect(store.get()).not.toHaveProperty('groups');
    expect(store.get()).not.toHaveProperty('groupMembers');
  });

  describe('reconcileMemberships', () => {
    const scanWith = (repos: ReconcileScan['repos']): ReconcileScan => ({
      roots: ['/r'],
      repos,
      grouped: [],
      rootErrors: [],
      dirErrors: [],
    });
    const movedScan = scanWith([
      { id: '/r/new', name: 'new', path: '/r/new', realpath: '/r/new', remoteUrl: 'git@github.com:acme/app.git' },
    ]);

    it('keeps groups and members identical across a relaunch, after edits and a reconciled move', async () => {
      const { store, ids } = await storeWithGroups(['Work', 'Side']);
      await store.moveRepo('/r/old', 'https://github.com/acme/app.git', ids[0]!);
      await store.moveRepo('/r/b', null, ids[1]!);
      await store.moveRepo('/r/c', 'git@example.com:team/c.git', ids[1]!);
      await expect(store.reconcileMemberships(movedScan)).resolves.toBe(true);
      const before = store.listGroups();
      expect(before.groupMembers.map((member) => member.realpath)).toEqual(['/r/new', '/r/b', '/r/c']);

      const relaunched = createSettingsStore({ userDataDir, homeDir });
      await expect(relaunched.load()).resolves.toMatchObject({ source: 'file' });
      expect(relaunched.listGroups().groups).toEqual(before.groups);
      expect(relaunched.listGroups().groupMembers).toEqual(before.groupMembers);
    });

    it('writes nothing when no record moves', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work']);
      await store.moveRepo('/r/new', 'git@github.com:acme/app.git', ids[0]!);
      const text = fileText();
      const before = writes();
      await expect(store.reconcileMemberships(movedScan)).resolves.toBe(false);
      expect(writes()).toBe(before);
      expect(fileText()).toBe(text);
    });

    it('keeps the file and memory as they were when the write fails', async () => {
      const { store, ids } = await storeWithGroups(['Work']);
      await store.moveRepo('/r/old', 'https://github.com/acme/app.git', ids[0]!);
      const text = fileText();
      const failing = createSettingsStore(
        { userDataDir, homeDir },
        { ...defaultJsonFs, rename: async () => Promise.reject(new Error('disk full')) },
      );
      await failing.load();
      await expect(failing.reconcileMemberships(movedScan)).rejects.toThrow('disk full');
      expect(failing.listGroups()).toEqual(store.listGroups());
      expect(fileText()).toBe(text);
    });

    it('rejects before load', async () => {
      const store = createSettingsStore({ userDataDir, homeDir });
      await expect(store.reconcileMemberships(movedScan)).rejects.toThrow('Settings not loaded');
    });

    it('runs in the write queue, so a move queued just before it is reconciled too', async () => {
      const { store, ids } = await storeWithGroups(['Work']);
      const move = store.moveRepo('/r/old', 'https://github.com/acme/app.git', ids[0]!);
      const reconciled = store.reconcileMemberships(movedScan);
      await move;
      await expect(reconciled).resolves.toBe(true);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/new', originUrl: 'git@github.com:acme/app.git', groupId: ids[0] },
      ]);
    });
  });

  describe('moveGroup (ADR-0065 clause 1)', () => {
    it.each([
      { name: 'moves the middle group up', index: 1, direction: 'up', order: [1, 0, 2] },
      { name: 'moves the middle group down', index: 1, direction: 'down', order: [0, 2, 1] },
      { name: 'moves the last group up', index: 2, direction: 'up', order: [0, 2, 1] },
      { name: 'moves the first group down', index: 0, direction: 'down', order: [1, 0, 2] },
    ] as const)('$name by swapping it with its neighbour in one queued write', async ({ index, direction, order }) => {
      const { store, ids, writes } = await storeWithGroups(['A', 'B', 'C']);
      await store.moveRepo('/r/a', null, ids[1]!);
      const membersBefore = JSON.stringify(onDisk().groupMembers);
      const queued = vi.mocked(createWriteQueue).mock.results.at(-1)!.value as Mock;
      const tasksBefore = queued.mock.calls.length;
      const writesBefore = writes();

      expect(await store.moveGroup(ids[index]!, direction)).toEqual({ ok: true });

      expect(queued.mock.calls.length).toBe(tasksBefore + 1);
      expect(writes()).toBe(writesBefore + 1);
      expect(onDisk().groups.map((group: { id: string }) => group.id)).toEqual(order.map((i) => ids[i]));
      expect(store.listGroups().groups.map((group) => group.id)).toEqual(order.map((i) => ids[i]));
      expect(JSON.stringify(onDisk().groupMembers)).toBe(membersBefore);
    });

    it.each([
      { name: 'the first group up', index: 0, direction: 'up' },
      { name: 'the last group down', index: 2, direction: 'down' },
    ] as const)('returns at-edge for $name and writes nothing', async ({ index, direction }) => {
      const { store, ids, writes } = await storeWithGroups(['A', 'B', 'C']);
      const before = fileText();
      const writesBefore = writes();
      expect(await store.moveGroup(ids[index]!, direction)).toEqual({ ok: false, error: 'at-edge' });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(writesBefore);
    });

    it('returns at-edge for the only group in either direction', async () => {
      const { store, ids, writes } = await storeWithGroups(['A']);
      const writesBefore = writes();
      expect(await store.moveGroup(ids[0]!, 'up')).toEqual({ ok: false, error: 'at-edge' });
      expect(await store.moveGroup(ids[0]!, 'down')).toEqual({ ok: false, error: 'at-edge' });
      expect(writes()).toBe(writesBefore);
    });

    it('checks the edge against the order as the queued write sees it', async () => {
      const { store, ids } = await storeWithGroups(['A', 'B']);
      const results = await Promise.all([store.moveGroup(ids[1]!, 'up'), store.moveGroup(ids[1]!, 'up')]);
      expect(results).toEqual([{ ok: true }, { ok: false, error: 'at-edge' }]);
      expect(onDisk().groups.map((group: { id: string }) => group.id)).toEqual([ids[1], ids[0]]);
    });
  });

  describe('moveRepos (ADR-0065 clause 4)', () => {
    it('sets the group of every listed repo in one write, replacing earlier records', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work', 'Side']);
      await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!);
      await store.moveRepo('/r/keep', null, ids[0]!);
      const writesBefore = writes();

      const result = await store.moveRepos(
        [
          { realpath: '/r/a', originUrl: undefined },
          { realpath: '/r/b', originUrl: 'https://example.com/b.git' },
          { realpath: '/r/c', originUrl: null },
        ],
        ids[1]!,
      );

      expect(result).toEqual(CHANGED);
      expect(writes()).toBe(writesBefore + 1);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/keep', originUrl: null, groupId: ids[0] },
        { realpath: '/r/a', originUrl: 'https://example.com/a.git', groupId: ids[1] },
        { realpath: '/r/b', originUrl: 'https://example.com/b.git', groupId: ids[1] },
        { realpath: '/r/c', originUrl: null, groupId: ids[1] },
      ]);
    });

    it('removes the record of every listed repo for null in one write', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work']);
      for (const realpath of ['/r/a', '/r/b', '/r/c']) await store.moveRepo(realpath, null, ids[0]!);
      const writesBefore = writes();

      const refs = [
        { realpath: '/r/a', originUrl: null },
        { realpath: '/r/c', originUrl: null },
        { realpath: '/r/none', originUrl: null },
      ];
      expect(await store.moveRepos(refs, null)).toEqual(CHANGED);

      expect(writes()).toBe(writesBefore + 1);
      expect(onDisk().groupMembers).toEqual([{ realpath: '/r/b', originUrl: null, groupId: ids[0] }]);
    });

    it('keeps one record for a realpath listed twice', async () => {
      const { store, ids } = await storeWithGroups(['Work']);
      const refs = [
        { realpath: '/r/a', originUrl: null },
        { realpath: '/r/a', originUrl: null },
      ];
      expect(await store.moveRepos(refs, ids[0]!)).toEqual(CHANGED);
      expect(onDisk().groupMembers).toEqual([{ realpath: '/r/a', originUrl: null, groupId: ids[0] }]);
    });

    it('writes nothing, and offers no undo, when nothing changes', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work']);
      const writesBefore = writes();
      expect(await store.moveRepos([], ids[0]!)).toEqual(UNCHANGED);
      expect(await store.moveRepos([{ realpath: '/r/none', originUrl: null }], null)).toEqual(UNCHANGED);
      expect(writes()).toBe(writesBefore);
    });
  });

  describe('createGroupWithMembers (ADR-0065 clause 4)', () => {
    it('adds the group at the end of the order and moves every listed repo into it in one write', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work', 'Side']);
      await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!);
      await store.moveRepo('/r/keep', null, ids[1]!);
      const writesBefore = writes();
      crypto.randomUUID.mockReturnValueOnce('00000000-0000-4000-8000-00000000000a');

      const result = await store.createGroupWithMembers('  New  ', [
        { realpath: '/r/a', originUrl: undefined },
        { realpath: '/r/b', originUrl: 'https://example.com/b.git' },
      ]);

      expect(result).toEqual(CHANGED);
      expect(writes()).toBe(writesBefore + 1);
      const newId = '00000000-0000-4000-8000-00000000000a';
      expect(onDisk().groups).toEqual([
        { id: ids[0], name: 'Work' },
        { id: ids[1], name: 'Side' },
        { id: newId, name: 'New' },
      ]);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/keep', originUrl: null, groupId: ids[1] },
        { realpath: '/r/a', originUrl: 'https://example.com/a.git', groupId: newId },
        { realpath: '/r/b', originUrl: 'https://example.com/b.git', groupId: newId },
      ]);
    });

    it('adds an empty group when no repos are listed', async () => {
      const { store, writes } = await countingStore();
      expect(await store.createGroupWithMembers('Empty', [])).toEqual(CHANGED);
      expect(writes()).toBe(1);
      expect(onDisk().groups).toEqual([{ id: expect.any(String), name: 'Empty' }]);
    });

    it.each([
      { name: '', error: 'invalid-name' },
      { name: '   ', error: 'invalid-name' },
      { name: 'x'.repeat(61), error: 'invalid-name' },
      { name: ' wORK ', error: 'duplicate-name' },
    ])('returns $error for the name "$name", as createGroup does, and writes nothing', async ({ name, error }) => {
      const { store, writes } = await storeWithGroups(['Work']);
      await store.moveRepo('/r/a', null, store.listGroups().groups[0]!.id);
      const before = fileText();
      const writesBefore = writes();
      const refs = [{ realpath: '/r/a', originUrl: null }];
      expect(await store.createGroupWithMembers(name, refs)).toEqual({ ok: false, error });
      expect(await store.createGroup(name)).toEqual({ ok: false, error });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(writesBefore);
    });

    it('returns limit, as createGroup does, when 100 groups exist and writes nothing', async () => {
      writeFile({ roots: ['/a'], groups: Array.from({ length: 100 }, (_, i) => ({ id: `g${i}`, name: `Group ${i}` })) });
      const { store, writes } = await countingStore();
      const before = fileText();
      const refs = [{ realpath: '/r/a', originUrl: null }];
      expect(await store.createGroupWithMembers('One more', refs)).toEqual({ ok: false, error: 'limit' });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(0);
    });
  });

  describe('a group id that is no longer stored, for the order and bulk calls', () => {
    it.each([
      { method: 'moveGroup up', call: (s: SettingsStore) => s.moveGroup('missing', 'up') },
      { method: 'moveGroup down', call: (s: SettingsStore) => s.moveGroup('missing', 'down') },
      { method: 'moveRepos', call: (s: SettingsStore) => s.moveRepos([{ realpath: '/r/b', originUrl: null }], 'missing') },
    ])('$method returns unknown-group and writes nothing', async ({ call }) => {
      const { store, ids, writes } = await storeWithGroups(['Work', 'Side']);
      await store.moveRepo('/r/a', null, ids[0]!);
      const before = fileText();
      const writesBefore = writes();
      expect(await call(store)).toEqual({ ok: false, error: 'unknown-group' });
      expect(fileText()).toBe(before);
      expect(writes()).toBe(writesBefore);
    });

    it('fails a bulk move queued just after the delete of its group', async () => {
      const { store, ids } = await storeWithGroups(['Work']);
      const [, moved] = await Promise.all([
        store.deleteGroup(ids[0]!),
        store.moveRepos([{ realpath: '/r/a', originUrl: null }], ids[0]!),
      ]);
      expect(moved).toEqual({ ok: false, error: 'unknown-group' });
      expect(onDisk().groupMembers).toEqual([]);
    });
  });

  describe('folded sections (ADR-0065 clause 3)', () => {
    it('stores the folded keys in one queued write, next to the list preferences', async () => {
      const { store, ids, writes } = await storeWithGroups(['Work']);
      const queued = vi.mocked(createWriteQueue).mock.results.at(-1)!.value as Mock;
      const tasksBefore = queued.mock.calls.length;
      const writesBefore = writes();

      expect(await store.setFoldedSections([ids[0]!, UNGROUPED_FOLD_KEY, ids[0]!])).toEqual([ids[0], 'ungrouped']);

      expect(queued.mock.calls.length).toBe(tasksBefore + 1);
      expect(writes()).toBe(writesBefore + 1);
      expect(onDisk()).toMatchObject({ sort: 'name', filter: 'all', foldedSections: [ids[0], 'ungrouped'] });
      expect(store.listFoldedSections()).toEqual([ids[0], 'ungrouped']);
    });

    it('writes nothing when the keys are unchanged', async () => {
      const { store, writes } = await countingStore();
      await store.setFoldedSections(['ungrouped']);
      const writesBefore = writes();
      expect(await store.setFoldedSections(['ungrouped'])).toEqual(['ungrouped']);
      expect(writes()).toBe(writesBefore);
    });

    it('rejects more than SETTINGS_LIST_CAP keys and writes nothing', async () => {
      const { store, writes } = await countingStore();
      const before = fileText();
      const keys = Array.from({ length: SETTINGS_LIST_CAP + 1 }, (_, i) => `g${i}`);
      await expect(store.setFoldedSections(keys)).rejects.toBeInstanceOf(SettingsListCapError);
      expect(fileText()).toBe(before);
      expect(writes()).toBe(0);
      await expect(store.setFoldedSections(keys.slice(1))).resolves.toHaveLength(SETTINGS_LIST_CAP);
    });

    it('keeps the groups order and the folded keys across a relaunch, after other edits', async () => {
      const { store, ids } = await storeWithGroups(['A', 'B', 'C']);
      await store.moveGroup(ids[2]!, 'up');
      await store.setFoldedSections([ids[2]!, UNGROUPED_FOLD_KEY]);
      // Settings and group edits after it rewrite the whole file.
      await store.addRoot('/work');
      await store.renameGroup(ids[0]!, 'Alpha');

      const relaunched = createSettingsStore({ userDataDir, homeDir });
      await expect(relaunched.load()).resolves.toMatchObject({ source: 'file' });
      expect(relaunched.listGroups().groups).toEqual([
        { id: ids[0], name: 'Alpha' },
        { id: ids[2], name: 'C' },
        { id: ids[1], name: 'B' },
      ]);
      expect(relaunched.listFoldedSections()).toEqual([ids[2], 'ungrouped']);
      expect(relaunched.get()).not.toHaveProperty('foldedSections');
    });

    it.each([
      { name: 'missing', value: undefined },
      { name: 'a string', value: 'ungrouped' },
      { name: 'an object', value: { ungrouped: true } },
      { name: 'a list holding a number', value: ['g1', 2] },
      { name: 'a list holding null', value: [null] },
      { name: 'null', value: null },
    ])('reads a foldedSections value that is $name as an empty list and keeps the rest of the file', async ({ value }) => {
      writeFile({ roots: ['/a'], groups: [{ id: 'g1', name: 'Work' }], foldedSections: value });
      const store = createSettingsStore({ userDataDir, homeDir });
      expect((await store.load()).source).toBe('file');
      expect(store.listFoldedSections()).toEqual([]);
      expect(store.get().roots).toEqual(['/a']);
      expect(store.listGroups().groups).toEqual([{ id: 'g1', name: 'Work' }]);
    });

    it('keeps keys that name no stored group, and drops repeats, when it reads the file', async () => {
      writeFile({ roots: ['/a'], foldedSections: ['gone', 'ungrouped', 'gone'] });
      const store = await loadedStore();
      expect(store.listFoldedSections()).toEqual(['gone', 'ungrouped']);
    });

    it('starts with no folded keys when the settings file is unusable', async () => {
      writeFile({ roots: 'bad', foldedSections: ['ungrouped'] });
      const store = createSettingsStore({ userDataDir, homeDir });
      expect((await store.load()).source).toBe('recovered');
      expect(store.listFoldedSections()).toEqual([]);
    });
  });

  describe('undoGroupChange (ADR-0065 clauses 5 to 8)', () => {
    const STALE = { ok: false, error: 'STALE' };

    type Change = (s: SettingsStore, ids: string[]) => ReturnType<SettingsStore['moveRepo']>;
    const CHANGES: { name: string; change: Change }[] = [
      { name: 'moveRepo', change: (s, ids) => s.moveRepo('/r/a', 'https://example.com/a.git', ids[2]!) },
      { name: 'moveRepo to Ungrouped', change: (s) => s.moveRepo('/r/b', null, null) },
      {
        name: 'moveRepos',
        change: (s, ids) =>
          s.moveRepos(
            [
              { realpath: '/r/a', originUrl: undefined },
              { realpath: '/r/c', originUrl: null },
            ],
            ids[1]!,
          ),
      },
      { name: 'createGroup', change: (s) => s.createGroup('New') },
      { name: 'createGroupWithMembers', change: (s) => s.createGroupWithMembers('New', [{ realpath: '/r/b', originUrl: null }]) },
      { name: 'deleteGroup', change: (s, ids) => s.deleteGroup(ids[0]!) },
    ];

    /** Three groups, members in two of them and two folded sections, as the file holds them. */
    async function arranged(options: SettingsStoreOptions = {}) {
      const counted = await storeWithGroups(['A', 'B', 'C'], options);
      const { store, ids } = counted;
      await store.moveRepo('/r/a', 'https://example.com/a.git', ids[0]!);
      await store.moveRepo('/r/b', null, ids[1]!);
      await store.moveRepo('/r/c', null, ids[0]!);
      await store.setFoldedSections([ids[0]!, UNGROUPED_FOLD_KEY]);
      return counted;
    }

    const tokenOf = (result: Awaited<ReturnType<Change>>): string => {
      if (!result.ok) throw new Error(`change failed: ${result.error}`);
      if (result.changeToken === null) throw new Error('change wrote nothing');
      return result.changeToken;
    };

    it('exports a 10 second undo window', () => {
      expect(GROUP_UNDO_MS).toBe(10_000);
    });

    it.each(CHANGES)('$name returns a new change token and undoMs', async ({ change }) => {
      const { store, ids } = await arranged();
      const first = await change(store, ids);
      expect(first).toEqual({ ok: true, changeToken: expect.any(String), undoMs: 10_000 });
      const second = await store.moveRepo('/r/z', null, ids[2]!);
      expect(tokenOf(second)).not.toBe(tokenOf(first));
    });

    it.each(CHANGES)('restores the file exactly as it was before $name, in one queued write', async ({ change }) => {
      const { store, ids, writes } = await arranged();
      const before = fileText();
      const listedBefore = store.listGroups();
      const token = tokenOf(await change(store, ids));
      expect(fileText()).not.toBe(before);
      const queued = vi.mocked(createWriteQueue).mock.results.at(-1)!.value as Mock;
      const tasksBefore = queued.mock.calls.length;
      const writesBefore = writes();

      expect(await store.undoGroupChange(token)).toEqual({ ok: true });

      expect(queued.mock.calls.length).toBe(tasksBefore + 1);
      expect(writes()).toBe(writesBefore + 1);
      expect(fileText()).toBe(before);
      expect(store.listGroups()).toEqual(listedBefore);
      expect(store.listFoldedSections()).toEqual([ids[0], 'ungrouped']);
    });

    it('gives a deleted group back its id, its place in the order, its members and its fold', async () => {
      const { store, ids } = await arranged();
      const token = tokenOf(await store.deleteGroup(ids[0]!));
      expect(store.listGroups().groups.map((group) => group.id)).toEqual([ids[1], ids[2]]);

      await store.undoGroupChange(token);

      expect(onDisk().groups).toEqual([
        { id: ids[0], name: 'A' },
        { id: ids[1], name: 'B' },
        { id: ids[2], name: 'C' },
      ]);
      expect(onDisk().groupMembers).toEqual([
        { realpath: '/r/a', originUrl: 'https://example.com/a.git', groupId: ids[0] },
        { realpath: '/r/b', originUrl: null, groupId: ids[1] },
        { realpath: '/r/c', originUrl: null, groupId: ids[0] },
      ]);
      expect(onDisk().foldedSections).toEqual([ids[0], 'ungrouped']);
    });

    it('keeps only the newest snapshot, so undoing the second change leaves the first in place', async () => {
      const { store, ids } = await arranged();
      const first = tokenOf(await store.moveRepo('/r/a', null, ids[2]!));
      const afterFirst = fileText();
      const second = tokenOf(await store.deleteGroup(ids[1]!));

      expect(await store.undoGroupChange(second)).toEqual({ ok: true });
      expect(fileText()).toBe(afterFirst);
      expect(await store.undoGroupChange(first)).toEqual(STALE);
      expect(fileText()).toBe(afterFirst);
    });

    it.each([
      { name: 'the token of an older change', token: (older: string) => older },
      { name: 'a token no change returned', token: () => 'not-a-token' },
    ])('returns STALE for $name and writes nothing', async ({ token }) => {
      const { store, ids, writes } = await arranged();
      const older = tokenOf(await store.moveRepo('/r/a', null, ids[2]!));
      await store.createGroup('New');
      const before = fileText();
      const writesBefore = writes();

      expect(await store.undoGroupChange(token(older))).toEqual(STALE);

      expect(writes()).toBe(writesBefore);
      expect(fileText()).toBe(before);
    });

    it('accepts the undo up to GROUP_UNDO_MS after the change and returns STALE after that', async () => {
      const clock = { at: 50_000 };
      const { store, ids, writes } = await arranged({ now: () => clock.at });
      const onTime = tokenOf(await store.deleteGroup(ids[0]!));
      clock.at += GROUP_UNDO_MS;
      expect(await store.undoGroupChange(onTime)).toEqual({ ok: true });

      const late = tokenOf(await store.deleteGroup(ids[0]!));
      const before = fileText();
      const writesBefore = writes();
      clock.at += GROUP_UNDO_MS + 1;
      expect(await store.undoGroupChange(late)).toEqual(STALE);
      expect(writes()).toBe(writesBefore);
      expect(fileText()).toBe(before);
    });

    it.each([
      { name: 'a rename', write: (s: SettingsStore, ids: string[]) => s.renameGroup(ids[1]!, 'Renamed') },
      { name: 'a moveGroup call', write: (s: SettingsStore, ids: string[]) => s.moveGroup(ids[1]!, 'down') },
      { name: 'a setFoldedSections call', write: (s: SettingsStore) => s.setFoldedSections([]) },
      {
        name: 'a scan reconciliation write',
        write: (s: SettingsStore) =>
          s.reconcileMemberships({
            roots: ['/r'],
            repos: [{ id: '/r/moved', name: 'moved', path: '/r/moved', realpath: '/r/moved', remoteUrl: 'https://example.com/a.git' }],
            grouped: [],
            rootErrors: [],
            dirErrors: [],
          }),
      },
    ])('returns STALE and writes nothing after $name', async ({ write }) => {
      const { store, ids, writes } = await arranged();
      const token = tokenOf(await store.createGroup('New'));
      const writesBeforeOther = writes();
      await write(store, ids);
      expect(writes()).toBe(writesBeforeOther + 1);
      const before = fileText();

      expect(await store.undoGroupChange(token)).toEqual(STALE);

      expect(writes()).toBe(writesBeforeOther + 1);
      expect(fileText()).toBe(before);
    });

    it('keeps the token through a refused change and a settings edit, and keeps that edit on undo', async () => {
      const { store, ids } = await arranged();
      const token = tokenOf(await store.deleteGroup(ids[0]!));
      expect(await store.moveRepo('/r/a', null, 'missing')).toEqual({ ok: false, error: 'unknown-group' });
      expect(await store.renameGroup(ids[1]!, 'C')).toEqual({ ok: false, error: 'duplicate-name' });
      await store.addRoot('/work');

      expect(await store.undoGroupChange(token)).toEqual({ ok: true });
      expect(store.listGroups().groups.map((group) => group.id)).toEqual(ids);
      expect(onDisk().roots).toEqual([path.join(homeDir, 'Coding'), '/work']);
    });

    const scanOf = (realpaths: string[]) => ({
      roots: ['/r'],
      repos: realpaths.map((realpath) => ({ id: realpath, name: realpath, path: realpath, realpath, remoteUrl: null })),
      grouped: [],
      rootErrors: [],
      dirErrors: [],
    });

    it.each([
      { name: 'moveRepos with no repos', call: (s: SettingsStore, ids: string[]) => s.moveRepos([], ids[1]!) },
      { name: 'moveRepos of an ungrouped repo to Ungrouped', call: (s: SettingsStore) => s.moveRepos([{ realpath: '/r/none', originUrl: null }], null) },
      { name: 'moveRepo of an ungrouped repo to Ungrouped', call: (s: SettingsStore) => s.moveRepo('/r/none', null, null) },
      { name: 'createGroupWithMembers refused for its name', call: (s: SettingsStore) => s.createGroupWithMembers('a', []) },
      { name: 'deleteGroup of a missing id', call: (s: SettingsStore) => s.deleteGroup('missing') },
      { name: 'renameGroup to its own name', call: (s: SettingsStore, ids: string[]) => s.renameGroup(ids[1]!, 'B') },
      { name: 'moveGroup at the edge', call: (s: SettingsStore, ids: string[]) => s.moveGroup(ids[0]!, 'up') },
      { name: 'setFoldedSections with the same keys', call: (s: SettingsStore, ids: string[]) => s.setFoldedSections([ids[0]!, UNGROUPED_FOLD_KEY]) },
      { name: 'reconcileMemberships that moves nothing', call: (s: SettingsStore) => s.reconcileMemberships(scanOf(['/r/a', '/r/b', '/r/c'])) },
    ])('keeps the earlier token undoable after $name, which writes nothing', async ({ call }) => {
      const { store, ids, writes } = await arranged();
      const before = fileText();
      const token = tokenOf(await store.createGroup('New'));
      const writesBefore = writes();

      await call(store, ids);

      expect(writes()).toBe(writesBefore);
      expect(await store.undoGroupChange(token)).toEqual({ ok: true });
      expect(fileText()).toBe(before);
    });

    it('keeps the earlier token undoable when a deleteGroup write fails', async () => {
      const { store, ids, control } = await arranged();
      const before = fileText();
      const token = tokenOf(await store.createGroup('New'));
      control.failRenames = true;
      await expect(store.deleteGroup(ids[0]!)).rejects.toThrow('disk full');
      control.failRenames = false;

      expect(await store.undoGroupChange(token)).toEqual({ ok: true });
      expect(fileText()).toBe(before);
    });

    it('times the undo window with performance.now by default, so a wall-clock jump does not end it', async () => {
      const wall = vi.spyOn(Date, 'now');
      const mono = vi.spyOn(performance, 'now').mockReturnValue(1_000);
      try {
        const { store, ids } = await arranged();
        wall.mockReturnValue(0);
        const token = tokenOf(await store.deleteGroup(ids[0]!));
        wall.mockReturnValue(GROUP_UNDO_MS * 100);
        expect(await store.undoGroupChange(token)).toEqual({ ok: true });

        const late = tokenOf(await store.deleteGroup(ids[0]!));
        mono.mockReturnValue(1_000 + GROUP_UNDO_MS + 1);
        expect(await store.undoGroupChange(late)).toEqual(STALE);
      } finally {
        wall.mockRestore();
        mono.mockRestore();
      }
    });

    it('returns STALE for a second undo with the same token and writes nothing', async () => {
      const { store, ids, writes } = await arranged();
      const token = tokenOf(await store.moveRepos([{ realpath: '/r/b', originUrl: null }], ids[2]!));
      expect(await store.undoGroupChange(token)).toEqual({ ok: true });
      const before = fileText();
      const writesBefore = writes();

      expect(await store.undoGroupChange(token)).toEqual(STALE);

      expect(writes()).toBe(writesBefore);
      expect(fileText()).toBe(before);
    });

    it('checks the token inside the queue, so a change queued just before the undo makes it STALE', async () => {
      const { store, ids } = await arranged();
      const token = tokenOf(await store.moveRepo('/r/a', null, ids[2]!));
      const [deleted, undone] = await Promise.all([store.deleteGroup(ids[1]!), store.undoGroupChange(token)]);
      expect(deleted).toEqual(CHANGED);
      expect(undone).toEqual(STALE);
      expect(store.listGroups().groups.map((group) => group.id)).toEqual([ids[0], ids[2]]);
    });

    it('keeps the token when the undo write fails, so a retry can still undo', async () => {
      const { store, ids, control } = await arranged();
      const before = fileText();
      const token = tokenOf(await store.deleteGroup(ids[0]!));
      const afterDelete = fileText();
      control.failRenames = true;
      await expect(store.undoGroupChange(token)).rejects.toThrow('disk full');
      expect(fileText()).toBe(afterDelete);
      expect(store.listGroups().groups.map((group) => group.id)).toEqual([ids[1], ids[2]]);

      control.failRenames = false;
      expect(await store.undoGroupChange(token)).toEqual({ ok: true });
      expect(fileText()).toBe(before);
    });

    it('keeps the snapshot in memory only: the file gains no keys and a new instance knows no token', async () => {
      const { store, ids } = await arranged();
      const keysBefore = Object.keys(onDisk());
      const token = tokenOf(await store.deleteGroup(ids[0]!));
      expect(Object.keys(onDisk())).toEqual(keysBefore);
      expect(fileText()).not.toContain(token);
      expect(readdirSync(userDataDir)).toEqual(['settings.json']);

      const relaunched = await loadedStore();
      const before = fileText();
      expect(await relaunched.undoGroupChange(token)).toEqual(STALE);
      expect(fileText()).toBe(before);

      // Reloading the same instance forgets the token too.
      await store.load();
      expect(await store.undoGroupChange(token)).toEqual(STALE);
      expect(fileText()).toBe(before);
    });
  });
});
