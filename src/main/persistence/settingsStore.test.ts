import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultJsonFs, type JsonFs } from './atomicJson';
import { DEFAULT_SKIP_LIST, SETTINGS_LIST_CAP, SettingsListCapError, createSettingsStore } from './settingsStore';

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

async function loadedStore(fs: JsonFs = defaultJsonFs) {
  const store = createSettingsStore({ userDataDir, homeDir }, fs);
  await store.load();
  return store;
}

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

describe('first launch', () => {
  it('saves exactly HOME/Coding as the only root and never creates that folder', async () => {
    const { settings, source } = await createSettingsStore({ userDataDir, homeDir }).load();

    expect(source).toBe('defaults');
    expect(settings.roots).toEqual([path.join(homeDir, 'Coding')]);
    expect(onDisk()).toEqual(settings);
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
