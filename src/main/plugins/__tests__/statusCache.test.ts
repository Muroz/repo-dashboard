import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectImports } from '../../../../scripts/check-plugin-boundaries.mts';
import type { PluginResult, PluginRunResult, PluginStatus, Settings } from '../../../shared/types';
import * as atomicJson from '../../persistence/atomicJson';
import * as defaultSettings from '../../persistence/defaultSettings';
import * as jobStore from '../../persistence/jobStore';
import * as notesStore from '../../persistence/notesStore';
import * as paths from '../../persistence/paths';
import * as settingsIpc from '../../persistence/settingsIpc';
import * as settingsStore from '../../persistence/settingsStore';
import * as stores from '../../persistence/stores';
import * as writeQueue from '../../persistence/writeQueue';
import { createPluginRegistry } from '../registry';
import * as statusCache from '../statusCache';

const { spyOnFunctions } = vi.hoisted(() => ({
  /** The module with each plain function wrapped in a spy that calls it. Classes stay as they are. */
  spyOnFunctions: (actual: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(actual).map(([name, value]) => [
        name,
        typeof value === 'function' && !/^class[\s{]/.test(Function.prototype.toString.call(value))
          ? vi.fn(value as (...args: unknown[]) => unknown)
          : value,
      ]),
    ),
}));

// Every persistence module, with spies on its functions.
vi.mock('../../persistence/atomicJson', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/defaultSettings', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/jobStore', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/notesStore', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/paths', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/settingsIpc', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/settingsStore', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/stores', async (importOriginal) => spyOnFunctions(await importOriginal()));
vi.mock('../../persistence/writeQueue', async (importOriginal) => spyOnFunctions(await importOriginal()));

const { FS_WRITES, FS_PROMISE_WRITES } = vi.hoisted(() => ({
  FS_WRITES: ['writeFileSync', 'appendFileSync', 'renameSync', 'mkdirSync', 'openSync', 'copyFileSync', 'createWriteStream'] as const,
  FS_PROMISE_WRITES: ['writeFile', 'appendFile', 'rename', 'mkdir', 'open', 'copyFile'] as const,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const spies = Object.fromEntries(FS_WRITES.map((name) => [name, vi.fn(actual[name] as (...args: unknown[]) => unknown)]));
  return { ...actual, ...spies, default: { ...actual, ...spies } };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const spies = Object.fromEntries(
    FS_PROMISE_WRITES.map((name) => [name, vi.fn(actual[name] as (...args: unknown[]) => unknown)]),
  );
  return { ...actual, ...spies, default: { ...actual, ...spies } };
});

const HERE = path.dirname(fileURLToPath(import.meta.url));

const PERSISTENCE_MODULES ={ atomicJson, defaultSettings, jobStore, notesStore, paths, settingsIpc, settingsStore, stores, writeQueue };

const OK: PluginRunResult<PluginStatus> = { ok: true, value: { protocolVersion: 0, primitives: [] } };
const ERROR: PluginRunResult<PluginStatus> = { ok: false, kind: 'TIMEOUT', message: 'slow', stderr: '' };

const key = (pluginPath: string, viewId = 'view', repoRealpath = '/repos/a') => ({ pluginPath, viewId, repoRealpath });

beforeEach(() => {
  statusCache.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('statusCache', () => {
  it('stores a result with the time it was stored', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    statusCache.set(key('/plugins/one'), OK);
    vi.setSystemTime(new Date('2026-12-05T11:00:00Z'));

    expect(statusCache.get(key('/plugins/one'))).toEqual({ result: OK, at: Date.parse('2026-12-05T10:00:00Z') });
  });

  it('replaces the earlier result for the same key, with the new time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    statusCache.set(key('/plugins/one'), OK);
    vi.setSystemTime(2000);
    statusCache.set(key('/plugins/one'), ERROR);

    expect(statusCache.get(key('/plugins/one'))).toEqual({ result: ERROR, at: 2000 });
  });

  it('keeps plugin path, view id and repo realpath apart in the key', () => {
    statusCache.set(key('/plugins/one', 'view', '/repos/a'), OK);

    expect(statusCache.get(key('/plugins/one', 'view', '/repos/a'))).toBeDefined();
    expect(statusCache.get(key('/plugins/two', 'view', '/repos/a'))).toBeUndefined();
    expect(statusCache.get(key('/plugins/one', 'other', '/repos/a'))).toBeUndefined();
    expect(statusCache.get(key('/plugins/one', 'view', '/repos/b'))).toBeUndefined();
    // The parts don't run together: moving text from one part into the next is another key.
    expect(statusCache.get(key('/plugins/one/view', '', '/repos/a'))).toBeUndefined();
  });

  it("drops only the named plugin's results", () => {
    statusCache.set(key('/plugins/one', 'a'), OK);
    statusCache.set(key('/plugins/one', 'b', '/repos/b'), OK);
    statusCache.set(key('/plugins/one-more', 'a'), OK);
    statusCache.set(key('/plugins/two', 'a'), OK);

    statusCache.dropPlugin('/plugins/one');

    expect(statusCache.get(key('/plugins/one', 'a'))).toBeUndefined();
    expect(statusCache.get(key('/plugins/one', 'b', '/repos/b'))).toBeUndefined();
    // A path that only starts with the dropped one stays.
    expect(statusCache.get(key('/plugins/one-more', 'a'))).toBeDefined();
    expect(statusCache.get(key('/plugins/two', 'a'))).toBeDefined();
  });

  it('clear forgets every result', () => {
    statusCache.set(key('/plugins/one'), OK);
    statusCache.clear();
    expect(statusCache.get(key('/plugins/one'))).toBeUndefined();
  });

  it('writes nothing through any persistence module or fs write call', () => {
    statusCache.set(key('/plugins/one'), OK);
    statusCache.get(key('/plugins/one'));
    statusCache.dropPlugin('/plugins/one');
    statusCache.set(key('/plugins/two'), ERROR);
    statusCache.clear();

    let spied = 0;
    for (const [name, module] of Object.entries(PERSISTENCE_MODULES)) {
      for (const [exported, value] of Object.entries(module)) {
        if (!vi.isMockFunction(value)) continue;
        spied++;
        expect(value, `${name}.${exported}`).not.toHaveBeenCalled();
      }
    }
    // Includes writeJsonAtomic, createWriteQueue and createSettingsStore.
    expect(vi.isMockFunction(atomicJson.writeJsonAtomic)).toBe(true);
    expect(vi.isMockFunction(writeQueue.createWriteQueue)).toBe(true);
    expect(vi.isMockFunction(settingsStore.createSettingsStore)).toBe(true);
    expect(spied).toBeGreaterThan(3);
    for (const name of FS_WRITES) expect(vi.mocked(fs[name]), name).not.toHaveBeenCalled();
    for (const name of FS_PROMISE_WRITES) expect(vi.mocked(fsPromises[name]), name).not.toHaveBeenCalled();
  });

  it('mocks every persistence module the app has', () => {
    const folder = path.join(HERE, '..', '..', 'persistence');
    const modules = fs
      .readdirSync(folder)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .map((file) => file.replace(/\.ts$/, ''))
      .sort();
    expect(Object.keys(PERSISTENCE_MODULES).sort()).toEqual(modules);
  });

  it('imports no persistence module and not the runner (ADR-0047 clauses 9 and 15)', () => {
    const file = path.join(HERE, '..', 'statusCache.ts');
    const specifiers = collectImports(file, fs.readFileSync(file, 'utf8')).map((ref) => ref.specifier);
    for (const specifier of specifiers) {
      const target = path.resolve(path.dirname(file), specifier ?? '');
      expect(target).not.toContain(`${path.sep}persistence`);
      expect(path.basename(target)).not.toMatch(/^runner/);
      expect(specifier).not.toMatch(/^(node:)?fs/);
    }
  });
});

describe('the registry drops cached results', () => {
  function registryWith(result: PluginResult) {
    const store = {
      get: () => ({ plugins: [] }) as unknown as Settings,
      addPlugin: vi.fn(),
      updatePlugin: vi.fn(async () => result),
      removePlugin: vi.fn(async () => result),
    };
    return { store, registry: createPluginRegistry({ getStore: () => store }) };
  }

  it.each(['disable', 'remove'] as const)('on %s', async (action) => {
    statusCache.set(key('/plugins/one'), OK);
    statusCache.set(key('/plugins/two'), OK);
    const { registry } = registryWith({ ok: true });

    await expect(registry[action]('/plugins/one')).resolves.toEqual({ ok: true });

    expect(statusCache.get(key('/plugins/one'))).toBeUndefined();
    expect(statusCache.get(key('/plugins/two'))).toBeDefined();
  });

  it.each(['disable', 'remove'] as const)('on %s of a path that is no longer stored', async (action) => {
    statusCache.set(key('/plugins/one'), OK);
    const { registry } = registryWith({ ok: false, error: 'unknown-plugin' });

    await expect(registry[action]('/plugins/one')).resolves.toMatchObject({ ok: false, error: 'STALE' });

    expect(statusCache.get(key('/plugins/one'))).toBeUndefined();
  });

  it.each(['disable', 'remove'] as const)('but not when %s fails to save', async (action) => {
    statusCache.set(key('/plugins/one'), OK);
    const { registry, store } = registryWith({ ok: true });
    store.updatePlugin.mockRejectedValue(new Error('disk full'));
    store.removePlugin.mockRejectedValue(new Error('disk full'));

    await expect(registry[action]('/plugins/one')).rejects.toThrow('disk full');

    // The store saved nothing, so the plugin and its results stay.
    expect(statusCache.get(key('/plugins/one'))).toBeDefined();
  });
});
