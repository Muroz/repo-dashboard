import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultJsonFs, type JsonFs } from '../src/main/persistence/atomicJson';
import { parseListPrefsPatch, registerSettingsIpc } from '../src/main/persistence/settingsIpc';
import { createSettingsStore, type SettingsStore } from '../src/main/persistence/settingsStore';
import { IPC_CHANNELS } from '../src/shared/types';

let base: string;
let userDataDir: string;
let homeDir: string;

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'settings-ipc-'));
  userDataDir = path.join(base, 'userData');
  homeDir = path.join(base, 'home');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

type Handler = (event: unknown, ...args: unknown[]) => unknown;

async function setup(fs: JsonFs = defaultJsonFs) {
  const store = createSettingsStore({ userDataDir, homeDir }, fs);
  await store.load();
  const handlers = new Map<string, Handler>();
  registerSettingsIpc({
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    getStore: () => store,
  });
  return {
    store,
    get: () => handlers.get(IPC_CHANNELS.settingsGet)!({}),
    update: (payload: unknown) => handlers.get(IPC_CHANNELS.settingsUpdate)!({}, payload) as Promise<unknown>,
  };
}

const onDisk = () => JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8'));

describe('parseListPrefsPatch', () => {
  it('keeps known values and leaves out missing fields', () => {
    expect(parseListPrefsPatch({ sort: 'lastCommit' })).toEqual({ sort: 'lastCommit' });
    expect(parseListPrefsPatch({ filter: 'changes' })).toEqual({ filter: 'changes' });
    expect(parseListPrefsPatch({ typeFilter: ['rust', 'go'] })).toEqual({ typeFilter: ['rust', 'go'] });
    expect(parseListPrefsPatch({ typeFilter: [] })).toEqual({ typeFilter: [] });
    expect(parseListPrefsPatch({})).toEqual({});
  });

  it('falls back to the default for an unknown value', () => {
    expect(parseListPrefsPatch({ sort: 'size', filter: true })).toEqual({ sort: 'name', filter: 'all' });
    for (const typeFilter of ['rust', ['rust', 'cobol'], [1], null]) {
      expect(parseListPrefsPatch({ typeFilter })).toEqual({ typeFilter: [] });
    }
  });

  it('drops a repeated type', () => {
    expect(parseListPrefsPatch({ typeFilter: ['go', 'go', 'node'] })).toEqual({ typeFilter: ['go', 'node'] });
  });

  it('ignores fields other than sort and filter, and payloads that are not objects', () => {
    expect(parseListPrefsPatch({ roots: ['/etc'], skipList: [] })).toEqual({});
    for (const payload of [null, undefined, 'name', 3, ['sort']]) {
      expect(parseListPrefsPatch(payload)).toEqual({});
    }
  });
});

describe('settings IPC', () => {
  it('returns every setting', async () => {
    const { get, store } = await setup();
    expect(get()).toEqual(store.get());
    expect(get()).toMatchObject({ sort: 'name', filter: 'all', roots: [path.join(homeDir, 'Coding')] });
  });

  it('saves an update to settings.json in userData and nowhere else', async () => {
    const { update, store, get } = await setup();
    await expect(update({ sort: 'lastCommit', roots: ['/evil'] })).resolves.toEqual({
      sort: 'lastCommit',
      filter: 'all',
      typeFilter: [],
    });
    expect(onDisk()).toMatchObject({ sort: 'lastCommit', filter: 'all', roots: [path.join(homeDir, 'Coding')] });
    expect(store.get().sort).toBe('lastCommit');
    expect(get()).toMatchObject({ sort: 'lastCommit', filter: 'all' });
    expect(readdirSync(userDataDir)).toEqual(['settings.json']);
    expect(readdirSync(base).sort()).toEqual(['userData']);
  });

  it('writes the default for an unknown value', async () => {
    const { update } = await setup();
    await update({ sort: 'lastCommit', filter: 'changes' });
    await update({ sort: 'size' });
    expect(onDisk()).toMatchObject({ sort: 'name', filter: 'changes' });
  });

  it('keeps both changes when two updates arrive together', async () => {
    const { update } = await setup();
    await Promise.all([update({ sort: 'lastCommit' }), update({ filter: 'changes' })]);
    expect(onDisk()).toMatchObject({ sort: 'lastCommit', filter: 'changes' });
  });

  it('rejects when the save fails and still handles the next update', async () => {
    let failNext = false;
    const flakyFs: JsonFs = {
      ...defaultJsonFs,
      rename: async (...args) => {
        if (failNext) {
          failNext = false;
          throw new Error('simulated rename failure');
        }
        return defaultJsonFs.rename(...args);
      },
    };
    const { update, store } = await setup(flakyFs);
    // Fail the first edit, not the save of the defaults on load.
    failNext = true;
    await expect(update({ sort: 'lastCommit' })).rejects.toThrow('simulated rename failure');
    expect(store.get().sort).toBe('name');
    await expect(update({ filter: 'changes' })).resolves.toEqual({ sort: 'name', filter: 'changes', typeFilter: [] });
    expect(onDisk()).toMatchObject({ sort: 'name', filter: 'changes' });
  });

  it('saves the type filter, and a new store reads it back', async () => {
    const { update } = await setup();
    await expect(update({ typeFilter: ['python', 'node'] })).resolves.toEqual({
      sort: 'name',
      filter: 'all',
      typeFilter: ['python', 'node'],
    });
    expect(onDisk().typeFilter).toEqual(['python', 'node']);

    const reloaded = await createSettingsStore({ userDataDir, homeDir }).load();
    expect(reloaded.settings.typeFilter).toEqual(['python', 'node']);
  });
});

describe('settings store and the list fields', () => {
  it('round-trips sort and filter through settings.json', async () => {
    const first: SettingsStore = createSettingsStore({ userDataDir, homeDir });
    const { settings } = await first.load();
    expect(settings).toMatchObject({ sort: 'name', filter: 'all' });
    await first.save({ ...settings, sort: 'lastCommit', filter: 'changes' });

    const second = createSettingsStore({ userDataDir, homeDir });
    const reloaded = await second.load();
    expect(reloaded.source).toBe('file');
    expect(reloaded.settings).toMatchObject({ sort: 'lastCommit', filter: 'changes' });
  });
});
