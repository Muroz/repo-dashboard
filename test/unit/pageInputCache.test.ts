// The in-memory results of pages opened with input (ADR-0069 clauses 5 to 9).
// The persistence writers and the file-system write calls are stubs that
// record their calls, so the last cases can show that no cached result reaches
// `jobs.json`, the settings file, the notes file or any other file (ADR-0069
// clause 7).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => ({
  writeJsonAtomic: vi.fn(),
  createWriteQueue: vi.fn(),
  createJobStore: vi.fn(),
  createNotesStore: vi.fn(),
  createSettingsStore: vi.fn(),
  writeFile: vi.fn(),
  writeFileSync: vi.fn(),
  appendFile: vi.fn(),
  appendFileSync: vi.fn(),
  rename: vi.fn(),
  renameSync: vi.fn(),
}));

vi.mock('../../src/main/persistence/atomicJson', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeJsonAtomic: writes.writeJsonAtomic,
}));
vi.mock('../../src/main/persistence/writeQueue', () => ({ createWriteQueue: writes.createWriteQueue }));
vi.mock('../../src/main/persistence/jobStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createJobStore: writes.createJobStore,
}));
vi.mock('../../src/main/persistence/notesStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createNotesStore: writes.createNotesStore,
}));
vi.mock('../../src/main/persistence/settingsStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createSettingsStore: writes.createSettingsStore,
}));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeFile: writes.writeFile,
  appendFile: writes.appendFile,
  rename: writes.rename,
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeFileSync: writes.writeFileSync,
  appendFileSync: writes.appendFileSync,
  renameSync: writes.renameSync,
}));

import {
  __resetPageInputCache,
  clearPluginPageInputs,
  getCachedPageResult,
  PAGE_INPUT_CACHE_LIMIT,
  pageInputCacheKey,
  putCachedPageResult,
  type PageInputCacheContext,
  type PageInputCacheEntry,
} from '../../src/main/plugins/pageInputCache';

const PLUGIN = '/p/tasks';
const VIEW = 'task-view';
const REPO = '/repos/a';
const HASHES = { command: 'c1', manifest: 'm1' };

const entry = (marker: string, inputKeys: string[] = ['task']): PageInputCacheEntry => ({
  result: { ok: true, value: { protocolVersion: 1, primitives: [{ type: 'badge', label: marker }] } as never },
  cachedAt: 1_767_000_000_000,
  hashes: { ...HASHES },
  inputKeys: [...inputKeys],
});

const ctx = (over: Partial<PageInputCacheContext> = {}): PageInputCacheContext => ({
  hashes: HASHES,
  enabled: true,
  declaredInputs: ['task', 'mode'],
  ...over,
});

const args = (input: Record<string, string>, over: { pluginPath?: string; viewId?: string; repoRealpath?: string | null } = {}) => ({
  pluginPath: PLUGIN,
  viewId: VIEW,
  repoRealpath: REPO,
  input,
  ...over,
});

beforeEach(() => {
  __resetPageInputCache();
  vi.clearAllMocks();
});

describe('pageInputCacheKey', () => {
  it('gives the same key in any key order', () => {
    expect(pageInputCacheKey(PLUGIN, VIEW, REPO, { a: '1', b: '2' })).toBe(pageInputCacheKey(PLUGIN, VIEW, REPO, { b: '2', a: '1' }));
  });

  it.each([
    ['plugin path', pageInputCacheKey('/p/other', VIEW, REPO, { a: '1', b: '2' })],
    ['view id', pageInputCacheKey(PLUGIN, 'other-view', REPO, { a: '1', b: '2' })],
    ['repo realpath', pageInputCacheKey(PLUGIN, VIEW, '/repos/b', { a: '1', b: '2' })],
    ['no repo', pageInputCacheKey(PLUGIN, VIEW, null, { a: '1', b: '2' })],
    ['value', pageInputCacheKey(PLUGIN, VIEW, REPO, { a: '1', b: '3' })],
    ['key', pageInputCacheKey(PLUGIN, VIEW, REPO, { a: '1', c: '2' })],
  ])('gives a different key for a different %s', (_, other) => {
    expect(other).not.toBe(pageInputCacheKey(PLUGIN, VIEW, REPO, { a: '1', b: '2' }));
  });

  it('keeps apart values that would join to the same text', () => {
    expect(pageInputCacheKey(PLUGIN, VIEW, REPO, { a: '1,b' })).not.toBe(pageInputCacheKey(PLUGIN, VIEW, REPO, { a: '1', b: '' }));
  });
});

describe('putCachedPageResult and getCachedPageResult', () => {
  it('exports a limit of 20', () => {
    expect(PAGE_INPUT_CACHE_LIMIT).toBe(20);
  });

  it('returns what was put for the same input in another key order', () => {
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1', mode: 'x' }, entry('one', ['task', 'mode']));
    expect(getCachedPageResult(args({ mode: 'x', task: 't-1' }), ctx())).toEqual(entry('one', ['task', 'mode']));
    expect(getCachedPageResult(args({ task: 't-2' }), ctx())).toBeUndefined();
  });

  it('replaces the result of the same input', () => {
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1' }, entry('old'));
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1' }, entry('new'));
    expect(getCachedPageResult(args({ task: 't-1' }), ctx())).toEqual(entry('new'));
  });

  it('drops the oldest input of a plugin, view and repo at the 21st put and keeps the entries of others', () => {
    putCachedPageResult(PLUGIN, VIEW, '/repos/b', { task: 't-0' }, entry('other repo'));
    putCachedPageResult(PLUGIN, 'other-view', REPO, { task: 't-0' }, entry('other view'));
    putCachedPageResult('/p/other', VIEW, REPO, { task: 't-0' }, entry('other plugin'));
    for (let n = 0; n < PAGE_INPUT_CACHE_LIMIT + 1; n += 1) {
      putCachedPageResult(PLUGIN, VIEW, REPO, { task: `t-${n}` }, entry(`t-${n}`));
    }
    expect(getCachedPageResult(args({ task: 't-0' }), ctx())).toBeUndefined();
    for (let n = 1; n <= PAGE_INPUT_CACHE_LIMIT; n += 1) {
      expect(getCachedPageResult(args({ task: `t-${n}` }), ctx())).toEqual(entry(`t-${n}`));
    }
    expect(getCachedPageResult(args({ task: 't-0' }, { repoRealpath: '/repos/b' }), ctx())).toEqual(entry('other repo'));
    expect(getCachedPageResult(args({ task: 't-0' }, { viewId: 'other-view' }), ctx())).toEqual(entry('other view'));
    expect(getCachedPageResult(args({ task: 't-0' }, { pluginPath: '/p/other' }), ctx())).toEqual(entry('other plugin'));
  });

  it('counts a put again of an old input as the newest', () => {
    for (let n = 0; n < PAGE_INPUT_CACHE_LIMIT; n += 1) {
      putCachedPageResult(PLUGIN, VIEW, REPO, { task: `t-${n}` }, entry(`t-${n}`));
    }
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-0' }, entry('again'));
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-new' }, entry('new'));
    expect(getCachedPageResult(args({ task: 't-0' }), ctx())).toEqual(entry('again'));
    expect(getCachedPageResult(args({ task: 't-1' }), ctx())).toBeUndefined();
  });

  it('keeps a nav.page result under a null repo', () => {
    putCachedPageResult(PLUGIN, VIEW, null, { task: 't-1' }, entry('nav'));
    expect(getCachedPageResult(args({ task: 't-1' }, { repoRealpath: null }), ctx())).toEqual(entry('nav'));
    expect(getCachedPageResult(args({ task: 't-1' }), ctx())).toBeUndefined();
  });

  it('stores its own copy of the hashes and input keys', () => {
    const put = entry('one');
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1' }, put);
    put.hashes.command = 'changed';
    put.inputKeys.push('mode');
    expect(getCachedPageResult(args({ task: 't-1' }), ctx())).toEqual(entry('one'));
  });

  it.each([
    ['the command hash changed', ctx({ hashes: { ...HASHES, command: 'c2' } })],
    ['the manifest hash changed', ctx({ hashes: { command: 'c1' } })],
    ['the plugin has no approved hashes', ctx({ hashes: null })],
    ['the plugin is not enabled', ctx({ enabled: false })],
    ['the page no longer declares a key of the cached input', ctx({ declaredInputs: ['task'] })],
  ])('drops the entry and returns undefined when %s', (_, changed) => {
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1', mode: 'x' }, entry('one', ['task', 'mode']));
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-2' }, entry('two'));
    expect(getCachedPageResult(args({ task: 't-1', mode: 'x' }), changed)).toBeUndefined();
    // Dropped, not only hidden: the old context no longer finds it.
    expect(getCachedPageResult(args({ task: 't-1', mode: 'x' }), ctx())).toBeUndefined();
    expect(getCachedPageResult(args({ task: 't-2' }), ctx())).toEqual(entry('two'));
  });

  it('drops a group once its last entry is dropped, and a later put starts it again', () => {
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1' }, entry('one'));
    expect(getCachedPageResult(args({ task: 't-1' }), ctx({ enabled: false }))).toBeUndefined();
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1' }, entry('again'));
    expect(getCachedPageResult(args({ task: 't-1' }), ctx())).toEqual(entry('again'));
  });
});

describe('clearPluginPageInputs', () => {
  it('drops every view and repo of one plugin and keeps the others', () => {
    putCachedPageResult(PLUGIN, VIEW, REPO, { task: 't-1' }, entry('a'));
    putCachedPageResult(PLUGIN, 'other-view', null, { task: 't-1' }, entry('b'));
    putCachedPageResult('/p/other', VIEW, REPO, { task: 't-1' }, entry('c'));
    clearPluginPageInputs(PLUGIN);
    expect(getCachedPageResult(args({ task: 't-1' }), ctx())).toBeUndefined();
    expect(getCachedPageResult(args({ task: 't-1' }, { viewId: 'other-view', repoRealpath: null }), ctx())).toBeUndefined();
    expect(getCachedPageResult(args({ task: 't-1' }, { pluginPath: '/p/other' }), ctx())).toEqual(entry('c'));
  });
});

describe('nothing reaches a file (ADR-0069 clause 7)', () => {
  it('imports no file-system, persistence or write queue module', () => {
    const file = path.join(__dirname, '../../src/main/plugins/pageInputCache.ts');
    const imports = ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles.map((ref) => ref.fileName);
    expect(imports.length).toBeGreaterThan(0);
    for (const name of imports) {
      expect(name).not.toMatch(/^(node:)?fs(\/promises)?$/);
      expect(name).not.toMatch(/persistence\//);
      expect(name).not.toMatch(/writeQueue/);
    }
  });

  it('calls no persistence writer or file write while it puts, gets, evicts, drops and clears', () => {
    for (let n = 0; n < PAGE_INPUT_CACHE_LIMIT + 2; n += 1) {
      putCachedPageResult(PLUGIN, VIEW, REPO, { task: `t-${n}` }, entry(`t-${n}`));
    }
    getCachedPageResult(args({ task: 't-5' }), ctx());
    getCachedPageResult(args({ task: 't-6' }), ctx({ enabled: false }));
    clearPluginPageInputs(PLUGIN);
    for (const [name, writer] of Object.entries(writes)) {
      expect(writer, name).not.toHaveBeenCalled();
    }
  });
});
