import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultJsonFs, readJson, writeJsonAtomic, type JsonFs } from '../src/main/persistence/atomicJson';
import { createNotesStore } from '../src/main/persistence/notesStore';
import { assertInsideUserData, resolveStorePaths } from '../src/main/persistence/paths';
import { createSettingsStore } from '../src/main/persistence/settingsStore';
import type { NoteRecord, Settings } from '../src/shared/types';

let base: string;
let userDataDir: string;
let homeDir: string;
let repoDir: string;

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'persistence-'));
  userDataDir = path.join(base, 'userData');
  homeDir = path.join(base, 'home');
  repoDir = path.join(homeDir, 'Coding', 'some-repo');
  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(path.join(repoDir, '.git'), { recursive: true });
  writeFileSync(path.join(repoDir, 'README.md'), 'hello\n');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const files = (dir: string): string[] => readdirSync(dir).sort();

function note(id: string, overrides: Partial<NoteRecord> = {}): NoteRecord {
  return {
    id,
    realpath: repoDir,
    normalizedOriginUrl: 'github.com/acme/some-repo',
    lastKnownPath: repoDir,
    lastKnownRemote: 'https://github.com/acme/some-repo.git',
    text: `note ${id}`,
    updatedAt: '2026-11-15T10:00:00.000Z',
    ...overrides,
  };
}

/** A fake fs whose `rename` fails, as a crash between write and rename would. */
function failingRename(): JsonFs {
  return {
    ...defaultJsonFs,
    rename: async () => {
      throw Object.assign(new Error('simulated rename failure'), { code: 'EIO' });
    },
  };
}

describe('store paths', () => {
  it('uses exactly settings.json and notes.json in userData', () => {
    expect(resolveStorePaths({ userDataDir })).toEqual({
      userDataDir,
      settingsFile: path.join(userDataDir, 'settings.json'),
      notesFile: path.join(userDataDir, 'notes.json'),
    });
  });

  it('rejects a relative userData folder', () => {
    expect(() => resolveStorePaths({ userDataDir: 'userData' })).toThrow(/absolute/);
  });

  it('assertInsideUserData refuses paths outside userData', () => {
    expect(() => assertInsideUserData(path.join(userDataDir, 'settings.json'), userDataDir)).not.toThrow();
    for (const outside of [
      path.join(repoDir, 'notes.json'),
      path.join(userDataDir, '..', 'notes.json'),
      userDataDir,
      `${userDataDir}-evil/notes.json`,
    ]) {
      expect(() => assertInsideUserData(outside, userDataDir)).toThrow(/outside userData/);
    }
  });
});

describe('writeJsonAtomic', () => {
  it('replaces the file and leaves no temp file', async () => {
    const file = path.join(userDataDir, 'settings.json');
    await writeJsonAtomic(file, { a: 1 });
    await writeJsonAtomic(file, { a: 2 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ a: 2 });
    expect(files(userDataDir)).toEqual(['settings.json']);
  });

  it('leaves the previous file byte-identical when the rename fails', async () => {
    const file = path.join(userDataDir, 'settings.json');
    await writeJsonAtomic(file, { roots: ['/a'] });
    const before = readFileSync(file);

    await expect(writeJsonAtomic(file, { roots: ['/b'] }, failingRename())).rejects.toThrow(
      'simulated rename failure',
    );

    expect(readFileSync(file).equals(before)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ roots: ['/a'] });
    expect(files(userDataDir)).toEqual(['settings.json']);
  });

  it('leaves the previous file intact when the write itself fails', async () => {
    const file = path.join(userDataDir, 'settings.json');
    await writeJsonAtomic(file, { ok: true });
    const before = readFileSync(file);
    const failingWrite: JsonFs = {
      ...defaultJsonFs,
      open: (async (...args: Parameters<JsonFs['open']>) => {
        const handle = await defaultJsonFs.open(...args);
        handle.writeFile = async () => {
          throw new Error('simulated disk full');
        };
        return handle;
      }) as JsonFs['open'],
    };

    await expect(writeJsonAtomic(file, { ok: false }, failingWrite)).rejects.toThrow('disk full');

    expect(readFileSync(file).equals(before)).toBe(true);
    expect(files(userDataDir)).toEqual(['settings.json']);
  });

  it('readJson reports a missing file', async () => {
    expect(await readJson(path.join(userDataDir, 'nope.json'))).toEqual({ kind: 'missing' });
  });
});

describe('settings store', () => {
  it('loads the defaults when settings.json is missing', async () => {
    const store = createSettingsStore({ userDataDir, homeDir });
    const { settings, source } = await store.load();

    expect(source).toBe('defaults');
    expect(settings).toEqual({
      roots: [path.join(homeDir, 'Coding')],
      ignorePatterns: [],
      skipList: ['node_modules', 'dist', 'build', 'target', '.next', '.venv', 'venv', '__pycache__', 'vendor'],
      sort: 'name',
      filter: 'all',
    });
    expect(settings.roots).toHaveLength(1);
    // Loading alone writes nothing.
    expect(files(userDataDir)).toEqual([]);
  });

  it('keeps a saved empty roots list after reload', async () => {
    const first = createSettingsStore({ userDataDir, homeDir });
    await first.load();
    await first.save({ ...first.get(), roots: [] });

    const second = createSettingsStore({ userDataDir, homeDir });
    const { settings, source } = await second.load();

    expect(source).toBe('file');
    expect(settings.roots).toEqual([]);
  });

  it('moves corrupt JSON aside and loads the defaults', async () => {
    const file = path.join(userDataDir, 'settings.json');
    writeFileSync(file, '{"roots": [');

    const store = createSettingsStore({ userDataDir, homeDir });
    const result = await store.load();

    expect(result.source).toBe('recovered');
    expect(result.settings.roots).toEqual([path.join(homeDir, 'Coding')]);
    expect(result.backupPath).toMatch(/settings\.json\.corrupt-\d+$/);
    expect(readFileSync(result.backupPath!, 'utf8')).toBe('{"roots": [');
    expect(files(userDataDir)).toEqual([path.basename(result.backupPath!)]);
  });

  it('moves valid JSON of the wrong shape aside and loads the defaults', async () => {
    writeFileSync(path.join(userDataDir, 'settings.json'), '{"roots": "not a list"}');
    const result = await createSettingsStore({ userDataDir, homeDir }).load();
    expect(result.source).toBe('recovered');
    expect(result.backupPath).toMatch(/settings\.json\.corrupt-\d+$/);
  });

  it('refuses to save invalid settings', async () => {
    const store = createSettingsStore({ userDataDir, homeDir });
    await store.load();
    await expect(store.save({ ...store.get(), sort: 'size' } as unknown as Settings)).rejects.toThrow();
    expect(files(userDataDir)).toEqual([]);
  });

  it('keeps the old settings in memory and on disk when a save fails', async () => {
    const good = createSettingsStore({ userDataDir, homeDir });
    await good.load();
    await good.save({ ...good.get(), sort: 'lastCommit' });
    const file = path.join(userDataDir, 'settings.json');
    const before = readFileSync(file);

    const failing = createSettingsStore({ userDataDir, homeDir }, failingRename());
    await failing.load();
    await expect(failing.save({ ...failing.get(), roots: ['/elsewhere'] })).rejects.toThrow();

    expect(failing.get().roots).toEqual([path.join(homeDir, 'Coding')]);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(files(userDataDir)).toEqual(['settings.json']);
  });

  it('writes concurrent saves in call order', async () => {
    const store = createSettingsStore({ userDataDir, homeDir });
    await store.load();
    await Promise.all(['/1', '/2', '/3'].map((root) => store.save({ ...store.get(), roots: [root] })));
    const fresh = createSettingsStore({ userDataDir, homeDir });
    expect((await fresh.load()).settings.roots).toEqual(['/3']);
  });
});

describe('notes store', () => {
  it('supports get, set, delete and list', async () => {
    const store = createNotesStore({ userDataDir });
    expect(await store.load()).toEqual({ source: 'defaults' });
    expect(store.list()).toEqual([]);

    await store.set(note('a'));
    await store.set(note('b', { normalizedOriginUrl: null, lastKnownRemote: null }));
    await store.set(note('a', { text: 'edited' }));

    expect(store.get('a')?.text).toBe('edited');
    expect(store.list().map((record) => record.id)).toEqual(['a', 'b']);
    expect(await store.delete('a')).toBe(true);
    expect(await store.delete('a')).toBe(false);
    expect(store.get('a')).toBeUndefined();
    expect(store.list()).toEqual([note('b', { normalizedOriginUrl: null, lastKnownRemote: null })]);
  });

  it('rejects a record with missing fields', async () => {
    const store = createNotesStore({ userDataDir });
    await store.load();
    const { updatedAt: _dropped, ...partial } = note('a');
    await expect(store.set(partial as NoteRecord)).rejects.toThrow(/Invalid note/);
    expect(files(userDataDir)).toEqual([]);
  });

  it('moves corrupt JSON aside and starts with no notes', async () => {
    writeFileSync(path.join(userDataDir, 'notes.json'), 'not json');
    const store = createNotesStore({ userDataDir });
    const result = await store.load();

    expect(result.source).toBe('recovered');
    expect(result.backupPath).toMatch(/notes\.json\.corrupt-\d+$/);
    expect(readFileSync(result.backupPath!, 'utf8')).toBe('not json');
    expect(store.list()).toEqual([]);
  });

  it('moves valid JSON of the wrong shape aside and starts with no notes', async () => {
    const text = JSON.stringify([note('a'), { id: 'b', text: 'missing fields' }]);
    writeFileSync(path.join(userDataDir, 'notes.json'), text);
    const store = createNotesStore({ userDataDir });
    const result = await store.load();

    expect(result.source).toBe('recovered');
    expect(result.backupPath).toMatch(/notes\.json\.corrupt-\d+$/);
    expect(readFileSync(result.backupPath!, 'utf8')).toBe(text);
    expect(store.list()).toEqual([]);
    expect(files(userDataDir)).toEqual([path.basename(result.backupPath!)]);
  });

  it('moves a file with duplicate ids aside instead of dropping records', async () => {
    const text = JSON.stringify([note('a'), note('a', { text: 'second' })]);
    writeFileSync(path.join(userDataDir, 'notes.json'), text);
    const store = createNotesStore({ userDataDir });
    const result = await store.load();

    expect(result.source).toBe('recovered');
    expect(readFileSync(result.backupPath!, 'utf8')).toBe(text);
    expect(store.list()).toEqual([]);
  });

  const secretUrls = {
    normalizedOriginUrl: 'https://user:hunter2@github.com/acme/some-repo',
    lastKnownRemote: 'deploy:hunter2@github.com:acme/some-repo.git',
  };
  const cleanUrls = {
    normalizedOriginUrl: 'https://github.com/acme/some-repo',
    lastKnownRemote: 'github.com:acme/some-repo.git',
  };

  it('never writes credentials from a note URL to disk', async () => {
    const store = createNotesStore({ userDataDir });
    await store.load();
    await store.set(note('a', secretUrls));
    await store.set(note('b', { lastKnownRemote: 'https://ghp_token@github.com/acme/x.git' }));
    await store.set(note('c', { lastKnownRemote: 'git@github.com:acme/x.git' }));

    const text = readFileSync(path.join(userDataDir, 'notes.json'), 'utf8');
    expect(text).not.toMatch(/hunter2|ghp_token|deploy|user:/);
    expect(store.get('a')).toEqual(note('a', cleanUrls));
    expect(store.get('b')?.lastKnownRemote).toBe('https://github.com/acme/x.git');
    expect(store.get('c')?.lastKnownRemote).toBe('git@github.com:acme/x.git');
  });

  it.each([
    ['scheme URL', 'https://user:hunter2@github.com/acme/x.git', 'https://github.com/acme/x.git'],
    ['scheme-less URL with a path', 'user:hunter2@github.com/acme/x', 'github.com/acme/x'],
    ['scp-style remote', 'deploy:hunter2@github.com:acme/x.git', 'github.com:acme/x.git'],
    ['password with an unencoded @', 'https://user:hunt@er2@github.com/acme/x', 'https://github.com/acme/x'],
    ['scheme-less password with an unencoded @', 'user:hunt@er2@github.com/acme/x', 'github.com/acme/x'],
    ['unparseable value with an @', 'https://user:hunt/er2@github.com/acme/x', null],
    ['@ with no host after it', 'user:hunter2@', null],
    ['literal git@ login', 'git@github.com:acme/x.git', 'git@github.com:acme/x.git'],
    ['ssh URL with a git@ login', 'ssh://git@github.com/acme/x.git', 'ssh://git@github.com/acme/x.git'],
    ['token in the query string', 'https://github.com/acme/x.git?access_token=hunter2', 'https://github.com/acme/x.git'],
    ['token in the fragment', 'https://github.com/acme/x.git#token=hunter2', 'https://github.com/acme/x.git'],
    ['scheme-less query token', 'github.com/acme/x?private_token=hunter2', 'github.com/acme/x'],
    ['query token after a host only', 'https://github.com?token=hunter2', 'https://github.com'],
    ['userinfo and query token', 'https://user:hunter2@github.com/acme/x?t=hunter2#hunter2', 'https://github.com/acme/x'],
    ['git@ login with a query token', 'git@github.com:acme/x.git?token=hunter2', 'git@github.com:acme/x.git'],
    ['query token holding an @', 'https://github.com/acme/x?token=hunt@er2', null],
    ['password holding a ?', 'https://user:hunt?er2@github.com/acme/x', null],
    ['absolute local path with a #', '/home/u/src/c#tools', '/home/u/src/c#tools'],
    ['relative local path with a ?', '../src/what?.git', '../src/what?.git'],
    ['home-relative local path with a #', '~/src/c#tools', '~/src/c#tools'],
    ['Windows local path with a #', 'C:\\src\\c#tools', 'C:\\src\\c#tools'],
    ['file URL with a #', 'file:///home/u/src/c#tools', 'file:///home/u/src/c#tools'],
    ['UNC local path with a #', '\\\\server\\share\\c#tools', '\\\\server\\share\\c#tools'],
    ['absolute local path with an @', '/home/u/src/me@work/x#1', '/home/u/src/me@work/x#1'],
    ['relative local path with an @ and a ?', '../me@work/what?.git', '../me@work/what?.git'],
  ])('strips credentials from a %s', async (_form, input, expected) => {
    const store = createNotesStore({ userDataDir });
    await store.load();
    await store.set(note('a', { normalizedOriginUrl: input, lastKnownRemote: input }));

    expect(store.get('a')).toEqual(
      note('a', { normalizedOriginUrl: expected, lastKnownRemote: expected }),
    );
    expect(readFileSync(path.join(userDataDir, 'notes.json'), 'utf8')).not.toMatch(/hunter2|hunt/);
  });

  // Known limitation: a bare relative path looks like a scheme-less host/path,
  // so the URL rules apply. They drop everything from a `#` or `?` onward, and
  // drop everything up to an `@` as credentials. If this test starts failing, the
  // store now keeps such paths; update the comment in notesStore.ts too.
  it.each([
    ['a #', 'src/c#tools', 'src/c'],
    ['a ?', 'src/what?.git', 'src/what'],
    ['an @', 'me@work/x', 'work/x'],
  ])('treats a bare relative path with %s as a URL', async (_char, input, expected) => {
    const store = createNotesStore({ userDataDir });
    await store.load();
    await store.set(note('a', { normalizedOriginUrl: input, lastKnownRemote: input }));

    expect(store.get('a')).toEqual(
      note('a', { normalizedOriginUrl: expected, lastKnownRemote: expected }),
    );
  });

  it('nulls an unparseable URL in an existing file but keeps the note', async () => {
    const file = path.join(userDataDir, 'notes.json');
    const odd = 'https://user:hunt/er2@github.com/acme/x';
    writeFileSync(file, JSON.stringify([note('a', { normalizedOriginUrl: odd })]));
    const store = createNotesStore({ userDataDir });

    expect(await store.load()).toEqual({ source: 'file' });
    expect(store.list()).toEqual([note('a', { normalizedOriginUrl: null })]);
    expect(readFileSync(file, 'utf8')).not.toMatch(/hunt/);
    expect(files(userDataDir)).toEqual(['notes.json']);
  });

  it('cleans credentials from an existing file without quarantining it', async () => {
    const file = path.join(userDataDir, 'notes.json');
    writeFileSync(file, JSON.stringify([note('a', secretUrls), note('b')]));
    const store = createNotesStore({ userDataDir });

    expect(await store.load()).toEqual({ source: 'file' });
    expect(store.list()).toEqual([note('a', cleanUrls), note('b')]);
    expect(readFileSync(file, 'utf8')).not.toMatch(/hunter2/);
    expect(files(userDataDir)).toEqual(['notes.json']);
  });

  it('keeps the old notes in memory and on disk when a save fails', async () => {
    const good = createNotesStore({ userDataDir });
    await good.load();
    await good.set(note('a'));
    const file = path.join(userDataDir, 'notes.json');
    const before = readFileSync(file);

    const failing = createNotesStore({ userDataDir }, failingRename());
    await failing.load();
    await expect(failing.set(note('b'))).rejects.toThrow();
    await expect(failing.delete('a')).rejects.toThrow();

    expect(failing.list().map((record) => record.id)).toEqual(['a']);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(files(userDataDir)).toEqual(['notes.json']);
  });
});

describe('initStores', () => {
  // The stores are module singletons, so each test gets a fresh module.
  async function freshStores(): Promise<typeof import('../src/main/persistence/stores')> {
    vi.resetModules();
    return import('../src/main/persistence/stores');
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('makes the getters throw until it has run', async () => {
    const stores = await freshStores();
    expect(() => stores.getSettingsStore()).toThrow(/not initialised/);
    expect(() => stores.getNotesStore()).toThrow(/not initialised/);
  });

  it('loads both stores and exposes them through the getters', async () => {
    const stores = await freshStores();
    await stores.initStores({ userDataDir, homeDir });

    expect(stores.getSettingsStore().get().roots).toEqual([path.join(homeDir, 'Coding')]);
    expect(stores.getNotesStore().list()).toEqual([]);
  });

  it('refuses to run twice', async () => {
    const stores = await freshStores();
    await stores.initStores({ userDataDir, homeDir });
    await expect(stores.initStores({ userDataDir, homeDir })).rejects.toThrow(/already initialised/);
  });

  it('warns with the backup path when it moves a file aside', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeFileSync(path.join(userDataDir, 'settings.json'), 'not json');
    writeFileSync(path.join(userDataDir, 'notes.json'), 'not json');
    const stores = await freshStores();
    await stores.initStores({ userDataDir, homeDir });

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toMatch(/settings\.json\.corrupt-\d+$/);
    expect(warn.mock.calls[1]?.[0]).toMatch(/notes\.json\.corrupt-\d+$/);
  });

  it('rejects, and leaves the getters throwing, when a file cannot be read', async () => {
    mkdirSync(path.join(userDataDir, 'settings.json'));
    const stores = await freshStores();

    await expect(stores.initStores({ userDataDir, homeDir })).rejects.toThrow(/EISDIR/);
    expect(() => stores.getSettingsStore()).toThrow(/not initialised/);
  });
});

describe('relaunch', () => {
  it('fresh store instances read back exactly what earlier ones wrote', async () => {
    const settings: Settings = {
      roots: ['/work', path.join(homeDir, 'Coding')],
      ignorePatterns: ['**/scratch'],
      skipList: ['node_modules'],
      sort: 'lastCommit',
      filter: 'changes',
    };
    const notes = [note('a'), note('b', { text: 'multi\nline "quoted" ünïcode' })];

    const settingsBefore = createSettingsStore({ userDataDir, homeDir });
    const notesBefore = createNotesStore({ userDataDir });
    await settingsBefore.load();
    await notesBefore.load();
    await settingsBefore.save(settings);
    for (const record of notes) await notesBefore.set(record);

    const settingsAfter = createSettingsStore({ userDataDir, homeDir });
    const notesAfter = createNotesStore({ userDataDir });
    expect((await settingsAfter.load()).settings).toEqual(settings);
    expect((await notesAfter.load()).source).toBe('file');
    expect(notesAfter.list()).toEqual(notes);
    expect(files(userDataDir)).toEqual(['notes.json', 'settings.json']);
  });
});

describe('writes stay inside userData', () => {
  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (current: string): void => {
      for (const name of readdirSync(current)) {
        const full = path.join(current, name);
        const stat = statSync(full);
        out[path.relative(dir, full)] = stat.isDirectory()
          ? 'dir'
          : `${stat.mtimeMs}:${readFileSync(full, 'utf8')}`;
        if (stat.isDirectory()) walk(full);
      }
    };
    walk(dir);
    return out;
  }

  it('never touches a repo folder, even when records name it', async () => {
    const before = snapshot(homeDir);

    const settings = createSettingsStore({ userDataDir, homeDir });
    const notes = createNotesStore({ userDataDir });
    await settings.load();
    await notes.load();
    await settings.save({ ...settings.get(), roots: [repoDir] });
    await notes.set(note('a', { realpath: repoDir, lastKnownPath: path.join(repoDir, 'notes.json') }));
    await notes.delete('a');

    expect(snapshot(homeDir)).toEqual(before);
    expect(files(userDataDir)).toEqual(['notes.json', 'settings.json']);
  });
});
