import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';
import { createSettingsStore, type SettingsStore } from '../../src/main/persistence/settingsStore';
import { MANIFEST_FILE } from '../../src/main/plugins/pluginHash';
import {
  contributionApplies,
  createPluginRegistry,
  MANIFEST_MAX_BYTES,
  type ContributionWhen,
  type PluginRegistry,
  type PluginRegistryDeps,
  type PluginReview,
} from '../../src/main/plugins/registry';
import { createJobStore } from '../../src/main/persistence/jobStore';
import { pluginContributions, registerPluginJobIpc } from '../../src/main/plugins/pluginIpc';
// Its mock below wraps each export in a spy; the registry itself never imports it.
import { submitJobCall } from '../../src/main/plugins/jobPool';
import type { ScannedRepo } from '../../src/main/scannedRepos';
import { actionTargetError } from '../../src/main/plugins/actionTargets';
import { validateProtocol } from '../../src/main/plugins/protocolSchemas';
import { ensureShellEnv } from '../../src/main/plugins/shellEnv';
import { detectProjectTypes } from '../../src/main/project/detectProjectTypes';
import { runScan } from '../../src/main/scan/orchestrator';
import { walkRoots, type FoundRepo } from '../../src/main/scan/walker';
import { IPC_CHANNELS, type PluginDescribe, type PluginRecord, type PluginStatus, type ScanEvent } from '../../src/shared/types';
import { createFixture } from '../main/scan/fixtures';
import { SCRIPT_TEST_TIMEOUT_MS } from '../scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

// The spy calls the real spawn, so `describe` runs the stub plugins, and each
// row can count the spawns.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

vi.mock('../../src/main/plugins/shellEnv', () => ({
  ensureShellEnv: vi.fn(async () => ({})),
  getLoadedShellEnv: vi.fn(() => null),
}));

// Every function the runner and the job pool export, wrapped in a spy that
// calls the real one, so a row can show that a step reached neither module.
// The mocks load the modules untyped: a type import of the runner here would
// break the runner import rule in `scripts/check-plugin-boundaries.mts`.
const pluginCalls = vi.hoisted(() => {
  const wrap = (actual: Record<string, unknown>, spies: Map<string, Mock>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(actual).map(([name, value]) => {
        if (typeof value !== 'function') return [name, value];
        const spy = vi.fn(value as (...args: unknown[]) => unknown);
        spies.set(name, spy);
        return [name, spy];
      }),
    );
  return { wrap, runner: new Map<string, Mock>(), jobPool: new Map<string, Mock>() };
});

vi.mock('../../src/main/plugins/runner', async (importOriginal) =>
  pluginCalls.wrap(await importOriginal<Record<string, unknown>>(), pluginCalls.runner),
);
vi.mock('../../src/main/plugins/jobPool', async (importOriginal) =>
  pluginCalls.wrap(await importOriginal<Record<string, unknown>>(), pluginCalls.jobPool),
);

const callsTo = (spies: Map<string, Mock>): number => [...spies.values()].reduce((sum, spy) => sum + spy.mock.calls.length, 0);
const clearCalls = (): void => {
  for (const spy of [...pluginCalls.runner.values(), ...pluginCalls.jobPool.values()]) spy.mockClear();
};

const spawnSpy = vi.mocked(spawn);
const ensureShellEnvMock = vi.mocked(ensureShellEnv);

const DESCRIBE = {
  id: 'stub',
  name: 'Stub',
  version: '1.0.0',
  protocolVersion: 0,
  contributions: [{ kind: 'repo.card', id: 'card', title: 'Card', view: 'summary' }],
  settingsFields: [],
  capabilities: { writesFiles: false, usesNetwork: true, runsCommandsInRepos: false },
};
const MANIFEST = { ...DESCRIBE, command: 'bin/plugin' };

const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const shaOf = (file: string): string => sha(readFileSync(file));

const dirs: string[] = [];

// Short, so a unix socket path inside it stays under the macOS 104-byte limit.
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'prr-')));
  dirs.push(dir);
  return dir;
}

/** Writes an executable node script that logs each run next to itself and prints `describe`. */
function writeStub(file: string, describeOutput: unknown = DESCRIBE): { file: string; runs(): number } {
  const log = `${file}.log`;
  const text = typeof describeOutput === 'string' ? describeOutput : JSON.stringify(describeOutput);
  writeFileSync(
    file,
    `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(log)}, 'run\\n');
process.stdout.write(${JSON.stringify(text)});
`,
  );
  chmodSync(file, 0o755);
  return { file, runs: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').length - 1 : 0) };
}

/** A plugin folder at `folder` (or a new temp folder) whose manifest names `bin/plugin`. */
function folderPlugin(folder = tempDir()) {
  mkdirSync(path.join(folder, 'bin'), { recursive: true });
  const manifestFile = path.join(folder, MANIFEST_FILE);
  writeFileSync(manifestFile, JSON.stringify(MANIFEST));
  const stub = writeStub(path.join(folder, 'bin', 'plugin'));
  return { folder, manifestFile, stub };
}

async function newStore(): Promise<SettingsStore> {
  const dir = tempDir();
  const store = createSettingsStore({ userDataDir: path.join(dir, 'userData'), homeDir: dir });
  await store.load();
  return store;
}

async function setup(wrap: (store: SettingsStore) => ReturnType<PluginRegistryDeps['getStore']> = (store) => store) {
  const store = await newStore();
  const registry = createPluginRegistry({ getStore: () => wrap(store) });
  return { store, registry };
}

const recordOf = (store: SettingsStore, pluginPath: string): PluginRecord | undefined =>
  store.get().plugins.find((plugin) => plugin.path === pluginPath);

/** Replaces `file` with a FIFO that no process writes to. */
function replaceWithFifo(file: string): void {
  rmSync(file);
  execFileSync('mkfifo', [file]);
}

// A blocking read of a FIFO never settles, so rows that read one fail on
// this timeout instead of hanging the suite.
const NO_HANG_MS = 5000;

/** The hashes a `review` stage carries, or a failure. */
function hashesOf(review: PluginReview) {
  if (review.stage !== 'review') throw new Error(`expected a review, got ${review.stage}`);
  return review.hashes;
}

beforeEach(() => {
  spawnSpy.mockClear();
  ensureShellEnvMock.mockClear();
  clearCalls();
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('addPickedPlugin', () => {
  it('stores a folder holding dashboard-plugin.json as a disabled folder plugin', async () => {
    const { registry, store } = await setup();
    const { folder } = folderPlugin();
    await expect(registry.addPickedPlugin(folder)).resolves.toEqual({ ok: true, kind: 'folder' });
    expect(store.get().plugins).toEqual([{ path: folder, kind: 'folder', enabled: false, approvedHashes: null }]);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('stores a regular file with an execute bit as a disabled executable plugin', async () => {
    const { registry, store } = await setup();
    const { file } = writeStub(path.join(tempDir(), 'tool'));
    await expect(registry.addPickedPlugin(file)).resolves.toEqual({ ok: true, kind: 'executable' });
    expect(store.get().plugins).toEqual([{ path: file, kind: 'executable', enabled: false, approvedHashes: null }]);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a relative path', () => 'bin/plugin'],
    ['a missing path', () => path.join(tempDir(), 'gone')],
    [
      'a regular file without an execute bit',
      () => {
        const file = path.join(tempDir(), 'plain');
        writeFileSync(file, '#!/bin/sh\n');
        chmodSync(file, 0o644);
        return file;
      },
    ],
    ['a folder without dashboard-plugin.json', () => tempDir()],
  ])('refuses %s with a message and stores nothing', async (_case, pick) => {
    const { registry, store } = await setup();
    const result = await registry.addPickedPlugin(pick());
    expect(result).toEqual({ ok: false, message: expect.any(String) });
    expect(store.get().plugins).toEqual([]);
  });

  it('refuses a unix socket even with an execute bit', async () => {
    const socket = path.join(tempDir(), 's');
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      chmodSync(socket, 0o755);
      expect(statSync(socket).mode & 0o111).not.toBe(0);
      const { registry, store } = await setup();
      await expect(registry.addPickedPlugin(socket)).resolves.toMatchObject({ ok: false });
      expect(store.get().plugins).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('refuses a path that is already stored', async () => {
    const { registry, store } = await setup();
    const { file } = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(file);
    await expect(registry.addPickedPlugin(file)).resolves.toEqual({ ok: false, message: 'That plugin is already added.' });
    expect(store.get().plugins).toHaveLength(1);
  });

  it('refuses a folder whose manifest command is a symlink to a file outside the folder', async () => {
    const { registry, store } = await setup();
    const { folder } = folderPlugin();
    const outside = writeStub(path.join(tempDir(), 'outside'));
    symlinkSync(outside.file, path.join(folder, 'bin', 'link'));
    writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...MANIFEST, command: 'bin/link' }));
    await expect(registry.addPickedPlugin(folder)).resolves.toEqual({
      ok: false,
      message: 'The command dashboard-plugin.json names is outside the plugin folder.',
    });
    expect(store.get().plugins).toEqual([]);
    expect(outside.runs()).toBe(0);
  });

  it('accepts a path inside a scanned repo the same way as any other path', async () => {
    const fixture = await createFixture();
    try {
      const repo = await fixture.repo('proj');
      const { folder } = folderPlugin(path.join(repo, 'tools', 'plugin'));
      const { file } = writeStub(path.join(repo, 'run-me'));
      const { registry, store } = await setup();
      await expect(registry.addPickedPlugin(folder)).resolves.toEqual({ ok: true, kind: 'folder' });
      await expect(registry.addPickedPlugin(file)).resolves.toEqual({ ok: true, kind: 'executable' });
      expect(store.get().plugins.map((plugin) => [plugin.kind, plugin.enabled])).toEqual([
        ['folder', false],
        ['executable', false],
      ]);
    } finally {
      await fixture.cleanup();
    }
  });
});

describe('getReview for a folder', () => {
  it('returns the validated manifest, the command realpath and the hashes of both files, and spawns nothing', async () => {
    const { registry } = await setup();
    const { folder, manifestFile, stub } = folderPlugin();
    await registry.addPickedPlugin(folder);
    await expect(registry.getReview(folder)).resolves.toEqual({
      stage: 'review',
      path: folder,
      kind: 'folder',
      commandPath: stub.file,
      result: { ok: true, value: MANIFEST },
      hashes: { command: shaOf(stub.file), manifest: shaOf(manifestFile) },
    });
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(stub.runs()).toBe(0);
  });

  it(`accepts a manifest of exactly ${MANIFEST_MAX_BYTES} bytes`, async () => {
    const { registry } = await setup();
    const { folder, manifestFile } = folderPlugin();
    const text = JSON.stringify(MANIFEST);
    writeFileSync(manifestFile, text + ' '.repeat(MANIFEST_MAX_BYTES - text.length));
    expect(statSync(manifestFile).size).toBe(MANIFEST_MAX_BYTES);
    await registry.addPickedPlugin(folder);
    await expect(registry.getReview(folder)).resolves.toMatchObject({ stage: 'review' });
  });

  const refusals: [string, (folder: string) => void, string][] = [
    [
      'is larger than the cap',
      (folder) => {
        const text = JSON.stringify(MANIFEST);
        writeFileSync(path.join(folder, MANIFEST_FILE), text + ' '.repeat(MANIFEST_MAX_BYTES + 1 - text.length));
      },
      'dashboard-plugin.json is larger than 262144 bytes.',
    ],
    ['is missing', (folder) => rmSync(path.join(folder, MANIFEST_FILE)), 'dashboard-plugin.json is missing or is not a regular file.'],
    [
      'is a folder',
      (folder) => {
        rmSync(path.join(folder, MANIFEST_FILE));
        mkdirSync(path.join(folder, MANIFEST_FILE));
      },
      'dashboard-plugin.json is missing or is not a regular file.',
    ],
    ['is not JSON', (folder) => writeFileSync(path.join(folder, MANIFEST_FILE), '{"id":'), 'dashboard-plugin.json is not JSON.'],
    [
      'has no command',
      (folder) => writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify(DESCRIBE)),
      'dashboard-plugin.json breaks the manifest schema: /command is required',
    ],
    [
      'names an absolute command',
      (folder) => writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...MANIFEST, command: '/bin/sh' })),
      expect.stringMatching(/^dashboard-plugin\.json breaks the manifest schema: \/command /) as unknown as string,
    ],
    [
      'names a command that climbs out of the folder',
      (folder) => {
        writeStub(path.join(path.dirname(folder), `${path.basename(folder)}-sibling`));
        writeFileSync(
          path.join(folder, MANIFEST_FILE),
          JSON.stringify({ ...MANIFEST, command: `../${path.basename(folder)}-sibling` }),
        );
      },
      'The command dashboard-plugin.json names is outside the plugin folder.',
    ],
    [
      'names a missing command',
      (folder) => rmSync(path.join(folder, 'bin', 'plugin')),
      'The command dashboard-plugin.json names does not exist.',
    ],
    [
      'names a folder as its command',
      (folder) => writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...MANIFEST, command: 'bin' })),
      'The command dashboard-plugin.json names is not a regular file.',
    ],
    [
      'names a command that cannot be read',
      (folder) => chmodSync(path.join(folder, 'bin', 'plugin'), 0o000),
      "The command dashboard-plugin.json names can't be read.",
    ],
  ];

  it.each(refusals)('refuses the plugin when the manifest %s, and spawns nothing', async (_case, change, message) => {
    const { registry } = await setup();
    const { folder } = folderPlugin();
    await registry.addPickedPlugin(folder);
    change(folder);
    await expect(registry.getReview(folder)).resolves.toEqual({ stage: 'refused', path: folder, error: 'REFUSED', message });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('refuses the plugin, without hanging, when dashboard-plugin.json is a FIFO', { timeout: NO_HANG_MS }, async () => {
    const { registry } = await setup();
    const { folder, manifestFile } = folderPlugin();
    await registry.addPickedPlugin(folder);
    replaceWithFifo(manifestFile);
    await expect(registry.getReview(folder)).resolves.toEqual({
      stage: 'refused',
      path: folder,
      error: 'REFUSED',
      message: 'dashboard-plugin.json is missing or is not a regular file.',
    });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('refuses the plugin, without hanging, when the command is a FIFO', { timeout: NO_HANG_MS }, async () => {
    const { registry } = await setup();
    const { folder, stub } = folderPlugin();
    await registry.addPickedPlugin(folder);
    replaceWithFifo(stub.file);
    await expect(registry.getReview(folder)).resolves.toMatchObject({
      stage: 'refused',
      message: 'The command dashboard-plugin.json names is not a regular file.',
    });
  });

  it('refuses the plugin when the command became a symlink to a file outside the folder', async () => {
    const { registry } = await setup();
    const { folder, stub } = folderPlugin();
    await registry.addPickedPlugin(folder);
    const outside = writeStub(path.join(tempDir(), 'outside'));
    rmSync(stub.file);
    symlinkSync(outside.file, stub.file);
    await expect(registry.getReview(folder)).resolves.toMatchObject({ stage: 'refused', error: 'REFUSED' });
    expect(outside.runs()).toBe(0);
  });

  it('returns STALE for a path that is not stored', async () => {
    const { registry } = await setup();
    const { folder } = folderPlugin();
    await expect(registry.getReview(folder)).resolves.toEqual({
      stage: 'refused',
      path: folder,
      error: 'STALE',
      message: 'No plugin is stored at that path.',
    });
  });
});

describe('getReview and confirmWarning for an executable', () => {
  it('returns the warning stage from getReview and spawns nothing until confirmWarning', async () => {
    const { registry } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    await expect(registry.getReview(stub.file)).resolves.toEqual({ stage: 'warning', path: stub.file });
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(stub.runs()).toBe(0);

    await expect(registry.confirmWarning(stub.file)).resolves.toEqual({
      stage: 'review',
      path: stub.file,
      kind: 'executable',
      commandPath: stub.file,
      result: { ok: true, value: DESCRIBE },
      hashes: { command: shaOf(stub.file) },
    });
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith(stub.file, ['describe'], expect.objectContaining({ shell: false }));
    expect(stub.runs()).toBe(1);
    expect(ensureShellEnvMock).not.toHaveBeenCalled();
  });

  it("returns the runner's error result, with the command hash, when describe fails", async () => {
    const { registry } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'), 'not json');
    await registry.addPickedPlugin(stub.file);
    await expect(registry.confirmWarning(stub.file)).resolves.toEqual({
      stage: 'review',
      path: stub.file,
      kind: 'executable',
      commandPath: stub.file,
      result: { ok: false, kind: 'NOT_JSON', message: 'The plugin printed stdout that is not JSON.', stderr: '' },
      hashes: { command: shaOf(stub.file) },
    });
  });

  it('returns STALE without spawning for a path that is not stored or is a folder plugin', async () => {
    const { registry } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    const { folder } = folderPlugin();
    await registry.addPickedPlugin(folder);
    await expect(registry.confirmWarning(stub.file)).resolves.toMatchObject({ stage: 'refused', error: 'STALE' });
    await expect(registry.confirmWarning(folder)).resolves.toMatchObject({ stage: 'refused', error: 'STALE' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['is missing', (file: string) => rmSync(file)],
    ['lost its execute bit', (file: string) => chmodSync(file, 0o644)],
  ])('refuses without spawning when the file %s', async (_case, change) => {
    const { registry } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    change(stub.file);
    await expect(registry.confirmWarning(stub.file)).resolves.toEqual({
      stage: 'refused',
      path: stub.file,
      error: 'REFUSED',
      message: 'The plugin file is missing or is not an executable file.',
    });
    expect(spawnSpy).not.toHaveBeenCalled();
  });
});

describe('review hashes', () => {
  it('pins the files as they were when the review data was read', async () => {
    const { registry } = await setup();
    const { folder, manifestFile, stub } = folderPlugin();
    await registry.addPickedPlugin(folder);
    const before = { command: shaOf(stub.file), manifest: shaOf(manifestFile) };
    const review = await registry.getReview(folder);
    writeStub(stub.file, { ...DESCRIBE, name: 'Changed' });
    expect(hashesOf(review)).toEqual(before);
    expect(shaOf(stub.file)).not.toBe(before.command);
  });
});

describe('approve', () => {
  it('stores enabled: true and the reviewed hashes for a folder, then calls ensureShellEnv', async () => {
    const { registry, store } = await setup();
    const { folder } = folderPlugin();
    await registry.addPickedPlugin(folder);
    const hashes = hashesOf(await registry.getReview(folder));
    let storedWhenShellRan: PluginRecord | undefined;
    ensureShellEnvMock.mockImplementationOnce(async () => {
      storedWhenShellRan = recordOf(store, folder);
      return {};
    });
    await expect(registry.approve(folder, hashes)).resolves.toEqual({ ok: true });
    const expected = { path: folder, kind: 'folder', enabled: true, approvedHashes: hashes };
    expect(recordOf(store, folder)).toEqual(expected);
    expect(ensureShellEnvMock).toHaveBeenCalledTimes(1);
    expect(storedWhenShellRan).toEqual(expected);
  });

  it('stores enabled: true and the reviewed command hash for an executable', async () => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    const hashes = hashesOf(await registry.confirmWarning(stub.file));
    await expect(registry.approve(stub.file, hashes)).resolves.toEqual({ ok: true });
    expect(recordOf(store, stub.file)).toEqual({
      path: stub.file,
      kind: 'executable',
      enabled: true,
      approvedHashes: { command: shaOf(stub.file) },
    });
    expect(ensureShellEnvMock).toHaveBeenCalledTimes(1);
  });

  const folderMismatches: [string, (folder: string, hashes: { command: string; manifest?: string }) => unknown][] = [
    ['the command changed', (folder, hashes) => (writeStub(path.join(folder, 'bin', 'plugin'), '{}'), hashes)],
    [
      'the manifest changed',
      (folder, hashes) => (writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...MANIFEST, name: 'X' })), hashes),
    ],
    ['the command is missing', (folder, hashes) => (rmSync(path.join(folder, 'bin', 'plugin')), hashes)],
    ['the reviewed hashes leave out the manifest', (_folder, hashes) => ({ command: hashes.command })],
    ['the reviewed command hash is wrong', (_folder, hashes) => ({ ...hashes, command: sha('other') })],
    ['the reviewed hashes are not an object', () => 'hashes'],
    ['the reviewed manifest hash is not a string', (_folder, hashes) => ({ ...hashes, manifest: 1 })],
    ['the reviewed hashes are null', () => null],
  ];

  it.each(folderMismatches)('returns NEEDS_REVIEW and changes nothing when %s', async (_case, change) => {
    const { registry, store } = await setup();
    const { folder } = folderPlugin();
    await registry.addPickedPlugin(folder);
    const reviewed = change(folder, hashesOf(await registry.getReview(folder)));
    await expect(registry.approve(folder, reviewed)).resolves.toMatchObject({ ok: false, error: 'NEEDS_REVIEW' });
    expect(recordOf(store, folder)).toEqual({ path: folder, kind: 'folder', enabled: false, approvedHashes: null });
    expect(ensureShellEnvMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the file changed', (file: string, hashes: { command: string }) => (writeStub(file, '{}'), hashes)],
    ['the file is missing', (file: string, hashes: { command: string }) => (rmSync(file), hashes)],
    ['the reviewed hashes add a manifest', (_file: string, hashes: { command: string }) => ({ ...hashes, manifest: hashes.command })],
  ])('returns NEEDS_REVIEW for an executable when %s', async (_case, change) => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    const reviewed = change(stub.file, hashesOf(await registry.confirmWarning(stub.file)));
    await expect(registry.approve(stub.file, reviewed)).resolves.toMatchObject({ ok: false, error: 'NEEDS_REVIEW' });
    expect(recordOf(store, stub.file)?.enabled).toBe(false);
    expect(ensureShellEnvMock).not.toHaveBeenCalled();
  });

  it('returns NEEDS_REVIEW, without hanging, when a stored executable is now a FIFO', { timeout: NO_HANG_MS }, async () => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    const hashes = hashesOf(await registry.confirmWarning(stub.file));
    replaceWithFifo(stub.file);
    await expect(registry.approve(stub.file, hashes)).resolves.toMatchObject({ ok: false, error: 'NEEDS_REVIEW' });
    expect(recordOf(store, stub.file)?.enabled).toBe(false);
    expect(ensureShellEnvMock).not.toHaveBeenCalled();
  });

  it('returns STALE for a path that is not stored', async () => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await expect(registry.approve(stub.file, { command: shaOf(stub.file) })).resolves.toMatchObject({
      ok: false,
      error: 'STALE',
    });
    expect(store.get().plugins).toEqual([]);
    expect(ensureShellEnvMock).not.toHaveBeenCalled();
  });

  it('returns STALE, and calls no ensureShellEnv, when the plugin is removed before the store writes', async () => {
    const { registry } = await setup((store) => ({
      ...store,
      updatePlugin: async () => ({ ok: false, error: 'unknown-plugin' }) as const,
    }));
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    await expect(registry.approve(stub.file, { command: shaOf(stub.file) })).resolves.toMatchObject({
      ok: false,
      error: 'STALE',
    });
    expect(ensureShellEnvMock).not.toHaveBeenCalled();
  });
});

describe('disable and remove', () => {
  async function approvedExecutable() {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    await registry.approve(stub.file, { command: shaOf(stub.file) });
    return { registry, store, file: stub.file };
  }

  it('disable stores enabled: false and keeps the approved hashes', async () => {
    const { registry, store, file } = await approvedExecutable();
    await expect(registry.disable(file)).resolves.toEqual({ ok: true });
    expect(recordOf(store, file)).toEqual({
      path: file,
      kind: 'executable',
      enabled: false,
      approvedHashes: { command: shaOf(file) },
    });
  });

  it('remove deletes the stored record', async () => {
    const { registry, store, file } = await approvedExecutable();
    await expect(registry.remove(file)).resolves.toEqual({ ok: true });
    expect(store.get().plugins).toEqual([]);
  });

  it.each(['disable', 'remove'] as const)('%s returns STALE for a path that is not stored', async (method) => {
    const { registry, store, file } = await approvedExecutable();
    await expect(registry[method](`${file}-other`)).resolves.toEqual({
      ok: false,
      error: 'STALE',
      message: 'No plugin is stored at that path.',
    });
    expect(recordOf(store, file)?.enabled).toBe(true);
  });
});

describe('the reviewed describe behind plugins:contributions', () => {
  // A runner with no describe of its own, so every answer comes from the registry.
  const contributionsOf = (store: SettingsStore, registry: PluginRegistry) =>
    pluginContributions({
      listPlugins: () => store.get().plugins,
      runner: { nextDescribe: () => ({ settled: new Promise(() => {}), cancel: () => {} }) },
      registry,
      runningScan: () => null,
    });

  it('returns the reviewed manifest contributions after a folder approve, and none after disable, spawning nothing', async () => {
    const { registry, store } = await setup();
    const { folder } = folderPlugin();
    await registry.addPickedPlugin(folder);
    await registry.approve(folder, hashesOf(await registry.getReview(folder)));
    await expect(contributionsOf(store, registry)).resolves.toEqual([{ path: folder, contributions: MANIFEST.contributions }]);

    await registry.disable(folder);
    await expect(contributionsOf(store, registry)).resolves.toEqual([]);
    // Enabled again in the store without a new approve: the reviewed describe is gone.
    await store.updatePlugin(folder, { enabled: true });
    await expect(contributionsOf(store, registry)).resolves.toEqual([]);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("returns the executable's confirmWarning contributions after approve, with no spawn beyond that describe", async () => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    await registry.approve(stub.file, hashesOf(await registry.confirmWarning(stub.file)));
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    await expect(contributionsOf(store, registry)).resolves.toEqual([{ path: stub.file, contributions: DESCRIBE.contributions }]);
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(stub.runs()).toBe(1);

    await registry.remove(stub.file);
    expect(registry.reviewedDescribe(stub.file, { command: shaOf(stub.file) })).toBeNull();
  });

  it('keeps no describe for an executable approved without a confirmWarning at the same hash', async () => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    const reviewed = hashesOf(await registry.confirmWarning(stub.file));
    writeStub(stub.file, { ...DESCRIBE, name: 'Changed' });
    await expect(registry.approve(stub.file, { command: shaOf(stub.file) })).resolves.toEqual({ ok: true });
    expect(reviewed.command).not.toBe(shaOf(stub.file));
    await expect(contributionsOf(store, registry)).resolves.toEqual([]);
  });

  // The stub prints whatever `output` holds, so its hash stays the same while
  // its describe changes.
  function switchableStub() {
    const dir = tempDir();
    const output = path.join(dir, 'output');
    const file = path.join(dir, 'tool');
    writeFileSync(output, JSON.stringify(DESCRIBE));
    writeFileSync(file, `#!/usr/bin/env node\nprocess.stdout.write(require('fs').readFileSync(${JSON.stringify(output)}, 'utf8'));\n`);
    chmodSync(file, 0o755);
    return { file, print: (text: string) => writeFileSync(output, text) };
  }

  it.each([
    ['breaks the schema', '{}'],
    ['is not JSON', 'nope'],
    ['is empty', ''],
  ])('keeps no describe when a later confirmWarning at the same hash fails because its output %s', async (_case, text) => {
    const { registry, store } = await setup();
    const stub = switchableStub();
    await registry.addPickedPlugin(stub.file);
    const first = hashesOf(await registry.confirmWarning(stub.file));
    stub.print(text);
    const second = await registry.confirmWarning(stub.file);
    expect(second).toMatchObject({ stage: 'review', hashes: first, result: { ok: false } });
    await expect(registry.approve(stub.file, first)).resolves.toEqual({ ok: true });
    await expect(contributionsOf(store, registry)).resolves.toEqual([]);
  });

  it('keeps the describe of the latest confirmWarning when it succeeds at the same hash', async () => {
    const { registry, store } = await setup();
    const stub = switchableStub();
    await registry.addPickedPlugin(stub.file);
    const first = hashesOf(await registry.confirmWarning(stub.file));
    const renamed = { ...DESCRIBE, contributions: [{ kind: 'repo.card', id: 'other', title: 'Other', view: 'summary' }] };
    stub.print(JSON.stringify(renamed));
    await registry.confirmWarning(stub.file);
    await registry.approve(stub.file, first);
    await expect(contributionsOf(store, registry)).resolves.toEqual([{ path: stub.file, contributions: renamed.contributions }]);
  });

  it('drops the earlier reviewed describe when an executable is approved again without a confirmWarning at the new hash', async () => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'));
    await registry.addPickedPlugin(stub.file);
    const first = hashesOf(await registry.confirmWarning(stub.file));
    await registry.approve(stub.file, first);
    await expect(contributionsOf(store, registry)).resolves.toEqual([{ path: stub.file, contributions: DESCRIBE.contributions }]);

    writeStub(stub.file, { ...DESCRIBE, name: 'Changed' });
    await expect(registry.approve(stub.file, { command: shaOf(stub.file) })).resolves.toEqual({ ok: true });
    await expect(contributionsOf(store, registry)).resolves.toEqual([]);
    expect(registry.reviewedDescribe(stub.file, first)).toBeNull();
  });

  it('returns the reviewed describe only at the hashes approved with it', async () => {
    const { registry } = await setup();
    const { folder } = folderPlugin();
    await registry.addPickedPlugin(folder);
    const hashes = hashesOf(await registry.getReview(folder));
    await registry.approve(folder, hashes);
    expect(registry.reviewedDescribe(folder, hashes)?.contributions).toEqual(MANIFEST.contributions);
    expect(registry.reviewedDescribe(folder, { ...hashes, command: sha('other') })).toBeNull();
    expect(registry.reviewedDescribe(folder, { command: hashes.command })).toBeNull();
  });
});

// The example plugin's version 1 manifest, with its command swapped for a stub
// that logs each argv and prints a `run` result, so no detached job starts.
const EXAMPLE_MANIFEST = JSON.parse(
  readFileSync(path.join(__dirname, '../../protocol/examples/example-plugin/dashboard-plugin.json'), 'utf8'),
) as { actions: { id: string }[]; [key: string]: unknown };

function v1FolderPlugin() {
  const folder = tempDir();
  mkdirSync(path.join(folder, 'bin'));
  writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...EXAMPLE_MANIFEST, command: 'bin/plugin' }));
  const file = path.join(folder, 'bin', 'plugin');
  const log = `${file}.log`;
  writeFileSync(
    file,
    `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(JSON.stringify({ protocolVersion: 1, jobId: 'job-1' }));
`,
  );
  chmodSync(file, 0o755);
  const calls = (): string[][] =>
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]) : [];
  return { folder, calls };
}

describe('resolveDescribe', () => {
  async function approvedV1(latestDescribe?: PluginRegistryDeps['latestDescribe']) {
    const store = await newStore();
    const registry = createPluginRegistry({ getStore: () => store, ...(latestDescribe === undefined ? {} : { latestDescribe }) });
    const plugin = v1FolderPlugin();
    await registry.addPickedPlugin(plugin.folder);
    await expect(registry.approve(plugin.folder, hashesOf(await registry.getReview(plugin.folder)))).resolves.toEqual({ ok: true });
    return { store, registry, ...plugin };
  }

  it('gives the describe the user approved when the runner has none, spawning nothing', async () => {
    const { registry, folder } = await approvedV1();
    expect(registry.resolveDescribe(folder)).toMatchObject({ ok: true, describe: { actions: EXAMPLE_MANIFEST.actions } });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("prefers the runner's latest describe", async () => {
    const latest = { contributions: [], protocolVersion: 1, actions: [] };
    const { registry, folder } = await approvedV1(() => latest);
    expect(registry.resolveDescribe(folder)).toEqual({ ok: true, describe: latest });
  });

  it('returns STALE for a path that is not stored', async () => {
    const { registry, folder } = await approvedV1();
    expect(registry.resolveDescribe(`${folder}-other`)).toMatchObject({ ok: false, kind: 'STALE' });
  });

  it.each([
    ['not enabled', { enabled: false }],
    ['without approved hashes', { approvedHashes: null }],
  ])('returns NEEDS_REVIEW for a plugin stored %s, even with a latest describe', async (_case, patch) => {
    const latest = { contributions: [], protocolVersion: 1 };
    const { store, registry, folder } = await approvedV1(() => latest);
    await store.updatePlugin(folder, patch);
    expect(registry.resolveDescribe(folder)).toMatchObject({ ok: false, kind: 'NEEDS_REVIEW' });
  });

  it('gives no fallback once the stored approved hashes differ from the reviewed ones', async () => {
    const { store, registry, folder } = await approvedV1();
    const approved = recordOf(store, folder)!.approvedHashes!;
    await store.updatePlugin(folder, { approvedHashes: { ...approved, command: sha('other') } });
    expect(registry.resolveDescribe(folder)).toMatchObject({ ok: false, kind: 'STALE' });
  });

  it('gives no fallback once the stored protocol version differs from the reviewed one', async () => {
    const { store, registry, folder } = await approvedV1();
    await store.updatePlugin(folder, { protocolVersion: 0 });
    expect(registry.resolveDescribe(folder)).toMatchObject({ ok: false, kind: 'STALE' });
  });
});

describe('listSummaries', () => {
  const NAMED = { ...DESCRIBE, name: 'Named by describe', version: '9.9.9' };

  async function summariesOf(latestDescribe: NonNullable<PluginRegistryDeps['latestDescribe']>, arrange: (store: SettingsStore) => Promise<void>) {
    const store = await newStore();
    const registry = createPluginRegistry({ getStore: () => store, latestDescribe });
    await arrange(store);
    spawnSpy.mockClear();
    clearCalls();
    const summaries = await registry.listSummaries();
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(callsTo(pluginCalls.runner)).toBe(0);
    return summaries;
  }

  it('names each row from the resolved describe, else a valid folder manifest, else the path, and spawns nothing', async () => {
    const enabledFolder = folderPlugin();
    const reviewFolder = folderPlugin();
    const brokenFolder = folderPlugin();
    writeFileSync(brokenFolder.manifestFile, '{ not json');
    const outsideFolder = folderPlugin();
    const outside = writeStub(path.join(tempDir(), 'outside'));
    symlinkSync(outside.file, path.join(outsideFolder.folder, 'bin', 'link'));
    writeFileSync(outsideFolder.manifestFile, JSON.stringify({ ...MANIFEST, command: 'bin/link' }));
    const enabledExe = writeStub(path.join(tempDir(), 'enabled-tool'));
    const bareExe = writeStub(path.join(tempDir(), 'bare-tool'));

    const summaries = await summariesOf(
      (pluginPath) => (pluginPath === enabledFolder.folder || pluginPath === enabledExe.file ? NAMED : null),
      async (store) => {
        for (const [pluginPath, kind] of [
          [enabledFolder.folder, 'folder'],
          [reviewFolder.folder, 'folder'],
          [brokenFolder.folder, 'folder'],
          [outsideFolder.folder, 'folder'],
          [enabledExe.file, 'executable'],
          [bareExe.file, 'executable'],
        ] as const) {
          await store.addPlugin({ path: pluginPath, kind });
        }
        await store.updatePlugin(enabledFolder.folder, { enabled: true, approvedHashes: { command: 'c', manifest: 'm' } });
        await store.updatePlugin(enabledExe.file, { enabled: true, approvedHashes: { command: 'e' } });
      },
    );

    expect(summaries.map(({ path: p, describe, ...rest }) => [p, rest, describe === null ? null : describe.name])).toEqual([
      [enabledFolder.folder, { kind: 'folder', enabled: true, status: 'Enabled', name: 'Named by describe', version: '9.9.9' }, 'Named by describe'],
      [reviewFolder.folder, { kind: 'folder', enabled: false, status: 'Needs review', name: 'Stub', version: '1.0.0' }, 'Stub'],
      [brokenFolder.folder, { kind: 'folder', enabled: false, status: 'Needs review', name: path.basename(brokenFolder.folder), version: null }, null],
      [outsideFolder.folder, { kind: 'folder', enabled: false, status: 'Needs review', name: path.basename(outsideFolder.folder), version: null }, null],
      [enabledExe.file, { kind: 'executable', enabled: true, status: 'Enabled', name: 'Named by describe', version: '9.9.9' }, 'Named by describe'],
      [bareExe.file, { kind: 'executable', enabled: false, status: 'Needs review', name: 'bare-tool', version: null }, null],
    ]);
    expect(outside.runs()).toBe(0);
    for (const stub of [enabledFolder.stub, reviewFolder.stub, brokenFolder.stub, enabledExe, bareExe]) expect(stub.runs()).toBe(0);
  });

  it('reads a disabled folder from its manifest, since main resolves no describe for it, and shows it as Disabled', async () => {
    const plugin = folderPlugin();
    const summaries = await summariesOf(
      () => NAMED,
      async (store) => {
        await store.addPlugin({ path: plugin.folder, kind: 'folder' });
        await store.updatePlugin(plugin.folder, { approvedHashes: { command: 'c', manifest: 'm' } });
      },
    );
    expect(summaries).toEqual([
      { path: plugin.folder, kind: 'folder', enabled: false, status: 'Disabled', name: 'Stub', version: '1.0.0', describe: MANIFEST },
    ]);
  });

  it.each([
    ['an enabled folder at its approved hashes', true, 'approved', 'Enabled', MANIFEST],
    ['an enabled folder whose manifest changed since approval', true, 'manifest changed', 'Enabled', null],
    ['an enabled folder whose command changed since approval', true, 'command changed', 'Enabled', null],
    ['a disabled folder whose files changed since approval', false, 'command changed', 'Disabled', MANIFEST],
    ['a folder never approved', false, 'none', 'Needs review', MANIFEST],
  ] as const)(
    'with no describe this session, names %s from its manifest and gives details only when they are what was approved',
    async (_case, enabled, approval, status, describe) => {
      const plugin = folderPlugin();
      const actual = { command: shaOf(plugin.stub.file), manifest: shaOf(plugin.manifestFile) };
      const approvedHashes = {
        approved: actual,
        'manifest changed': { ...actual, manifest: sha('older manifest') },
        'command changed': { ...actual, command: sha('older command') },
        none: null,
      }[approval];
      const summaries = await summariesOf(
        () => null,
        async (store) => {
          await store.addPlugin({ path: plugin.folder, kind: 'folder' });
          await store.updatePlugin(plugin.folder, { enabled, approvedHashes });
        },
      );
      expect(summaries).toEqual([{ path: plugin.folder, kind: 'folder', enabled, status, name: 'Stub', version: '1.0.0', describe }]);
      expect(plugin.stub.runs()).toBe(0);
    },
  );

  it('falls back to the path for a describe with an empty or non-string name, and leaves out a non-string version', async () => {
    const exe = writeStub(path.join(tempDir(), 'odd-tool'));
    const summaries = await summariesOf(
      () => ({ ...DESCRIBE, name: '', version: 3 }),
      async (store) => {
        await store.addPlugin({ path: exe.file, kind: 'executable' });
        await store.updatePlugin(exe.file, { enabled: true, approvedHashes: { command: 'e' } });
      },
    );
    expect(summaries).toMatchObject([{ name: 'odd-tool', version: null, status: 'Enabled' }]);
  });
});

describe('running a job of a plugin approved this session', () => {
  async function jobChannels() {
    const store = await newStore();
    const registry = createPluginRegistry({ getStore: () => store, latestDescribe: () => null });
    const plugin = v1FolderPlugin();
    await registry.addPickedPlugin(plugin.folder);
    await registry.approve(plugin.folder, hashesOf(await registry.getReview(plugin.folder)));
    const repo = tempDir();
    const jobStore = createJobStore({ userDataDir: path.join(tempDir(), 'userData') });
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const resume = vi.fn(async () => {});
    registerPluginJobIpc({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      getStore: () => store,
      resolveDescribe: registry.resolveDescribe,
      scannedRepos: { get: (realpath) => (realpath === repo ? ({} as ScannedRepo) : undefined) },
      jobStore,
      jobPool: { submitJobCall },
      jobPoller: { resume, setVisibleJobs: vi.fn(), getEvents: vi.fn(), latestDecision: vi.fn(), latestThread: vi.fn(), readAnsweredSeq: vi.fn(async () => null) },
      sendJobUpdate: vi.fn(),
    });
    const runAction = () =>
      handlers.get(IPC_CHANNELS.pluginRunAction)!({}, { pluginPath: plugin.folder, actionId: 'sample', repo, input: { label: 'x', pace: 'steady' } });
    return { store, registry, jobStore, runAction, resume, repo, ...plugin };
  }

  it('starts the declared action with no describe or status run first', async () => {
    const t = await jobChannels();
    spawnSpy.mockClear();
    await expect(t.runAction()).resolves.toMatchObject({ ok: true, jobId: 'job-1' });
    expect(await t.jobStore.listJobs()).toMatchObject([{ pluginPath: t.folder, jobId: 'job-1', actionId: 'sample', state: 'running' }]);
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(t.calls()).toEqual([['run', 'sample', '--repo', t.repo, '--input', '{"label":"x","pace":"steady"}']]);
    expect(t.resume).toHaveBeenCalledWith({ pluginPath: t.folder, jobId: 'job-1' });
  });

  it('refuses and spawns nothing once the plugin is disabled', async () => {
    const t = await jobChannels();
    await t.registry.disable(t.folder);
    spawnSpy.mockClear();
    await expect(t.runAction()).resolves.toMatchObject({ ok: false, kind: expect.stringMatching(/^(NEEDS_REVIEW|STALE)$/) });
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(t.calls()).toEqual([]);
    expect(await t.jobStore.listJobs()).toEqual([]);
  });

  it('refuses and spawns nothing once the stored approved hashes differ from the reviewed ones', async () => {
    const t = await jobChannels();
    const approved = recordOf(t.store, t.folder)!.approvedHashes!;
    await t.store.updatePlugin(t.folder, { approvedHashes: { ...approved, command: sha('other') } });
    spawnSpy.mockClear();
    await expect(t.runAction()).resolves.toMatchObject({ ok: false, kind: expect.stringMatching(/^(NEEDS_REVIEW|STALE)$/) });
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(t.calls()).toEqual([]);
    expect(await t.jobStore.listJobs()).toEqual([]);
  });
});

describe('contributionApplies', () => {
  it.each([
    { name: 'true for a contribution with no when', contribution: {}, names: [], expected: true },
    {
      name: 'true when a when.files entry equals a top-level name',
      contribution: { when: { files: ['Cargo.toml', 'package.json'] } },
      names: ['README.md', 'package.json'],
      expected: true,
    },
    {
      name: 'false when no when.files entry is a top-level name',
      contribution: { when: { files: ['Cargo.toml'] } },
      names: ['package.json'],
      expected: false,
    },
    {
      name: 'false when an entry differs from a name only by case',
      contribution: { when: { files: ['Package.json'] } },
      names: ['package.json'],
      expected: false,
    },
    {
      name: 'false when an entry is only part of a longer name',
      contribution: { when: { files: ['package'] } },
      names: ['package.json'],
      expected: false,
    },
    {
      name: 'true when names include .flows.yaml',
      contribution: { when: { files: ['.flows.yaml'] } },
      names: ['README.md', '.flows.yaml', 'src'],
      expected: true,
    },
    {
      name: 'false when names lack .flows.yaml',
      contribution: { when: { files: ['.flows.yaml'] } },
      names: ['README.md', 'src'],
      expected: false,
    },
    {
      name: 'false for .Flows.yaml against .flows.yaml',
      contribution: { when: { files: ['.flows.yaml'] } },
      names: ['.Flows.yaml'],
      expected: false,
    },
    {
      name: 'false for flows.yaml against .flows.yaml',
      contribution: { when: { files: ['.flows.yaml'] } },
      names: ['flows.yaml'],
      expected: false,
    },
    {
      name: 'true for a contribution with no when and arbitrary names',
      contribution: {},
      names: ['anything', '.hidden', 'Cargo.toml'],
      expected: true,
    },
  ])('returns $name', ({ contribution, names, expected }) => {
    const whole = { kind: 'repo.card', id: 'card', title: 'Card', ...contribution };
    expect(contributionApplies(whole, names)).toBe(expected);
  });

  describe('file system use', () => {
    const SYNC_AND_CALLBACK = [
      'readFile',
      'readFileSync',
      'readdir',
      'readdirSync',
      'open',
      'openSync',
      'opendir',
      'opendirSync',
      'stat',
      'statSync',
      'lstat',
      'lstatSync',
      'realpath',
      'realpathSync',
      'createReadStream',
    ] as const;
    const PROMISES = ['readFile', 'readdir', 'open', 'opendir', 'stat', 'lstat', 'realpath'] as const;

    let spies: { name: string; spy: MockInstance }[] = [];

    // Named ESM imports of a Node builtin, such as the walker's `readdir`, see
    // a spy on the builtin's object only after `syncBuiltinESMExports`.
    beforeEach(() => {
      spies = [
        ...SYNC_AND_CALLBACK.map((name) => ({ name: `fs.${name}`, spy: vi.spyOn(fs, name) as MockInstance })),
        ...PROMISES.map((name) => ({ name: `fs/promises.${name}`, spy: vi.spyOn(fsPromises, name) as MockInstance })),
      ];
      syncBuiltinESMExports();
    });

    afterEach(() => {
      for (const { spy } of spies) spy.mockRestore();
      syncBuiltinESMExports();
    });

    const callCounts = () => Object.fromEntries(spies.map(({ name, spy }) => [name, spy.mock.calls.length]));
    const noCalls = () => Object.fromEntries(spies.map(({ name }) => [name, 0]));

    it('reads no file and lists no folder', () => {
      const flows = { kind: 'repo.card', id: 'card', title: 'Card', when: { files: ['.flows.yaml'] } };
      const always: ContributionWhen & { kind: string; id: string; title: string } = {
        kind: 'repo.card',
        id: 'card',
        title: 'Card',
      };
      expect(contributionApplies(flows, ['.flows.yaml'])).toBe(true);
      expect(contributionApplies(flows, ['.Flows.yaml', 'README.md'])).toBe(false);
      expect(contributionApplies(always, [])).toBe(true);
      expect(callCounts()).toEqual(noCalls());
    });

    it("matches against the scanner's one readdir of the repo's top folder", async () => {
      const fixture = await createFixture();
      try {
        const repo = await fixture.repo('proj');
        writeFileSync(path.join(repo, '.flows.yaml'), 'steps: []\n');
        writeFileSync(path.join(repo, 'package.json'), '{}');
        for (const { spy } of spies) spy.mockClear();

        const found: FoundRepo[] = [];
        await walkRoots([repo], { skipList: [], ignorePatterns: [] }, (repoFound) => found.push(repoFound), () => {});
        const readdirCalls = spies.filter(({ name }) => name.endsWith('.readdir')).flatMap(({ spy }) => spy.mock.calls);
        expect(readdirCalls).toEqual([[repo, { withFileTypes: true }]]);
        expect(found).toHaveLength(1);

        for (const { spy } of spies) spy.mockClear();
        const { types, topLevelNames } = detectProjectTypes(found[0]!.entryNames);
        const flows = { kind: 'repo.card', id: 'card', title: 'Card', when: { files: ['.flows.yaml'] } };
        const gemfile = { kind: 'repo.card', id: 'card', title: 'Card', when: { files: ['Gemfile'] } };
        expect(types).toEqual(['node']);
        expect(contributionApplies(flows, topLevelNames)).toBe(true);
        expect(contributionApplies(gemfile, topLevelNames)).toBe(false);
        expect(callCounts()).toEqual(noCalls());
      } finally {
        await fixture.cleanup();
      }
    });
  });
});

describe('protocol versions (ADR-0055 clauses 1 and 11)', () => {
  const DESCRIBE_V1 = { ...DESCRIBE, protocolVersion: 1, actions: [{ id: 'build', label: 'Build', scope: 'repo' }] };
  const UNSUPPORTED = 'declares protocol version 2, but this app supports only versions 0 and 1.';

  it('refuses a folder whose manifest declares version 2 with a message, stores nothing and spawns nothing', async () => {
    const { registry, store } = await setup();
    const { folder, manifestFile } = folderPlugin();
    writeFileSync(manifestFile, JSON.stringify({ ...MANIFEST, protocolVersion: 2 }));
    await expect(registry.addPickedPlugin(folder)).resolves.toEqual({ ok: false, message: `dashboard-plugin.json ${UNSUPPORTED}` });
    expect(store.get().plugins).toEqual([]);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('refuses a folder whose manifest declares no version', async () => {
    const { registry, store } = await setup();
    const { folder, manifestFile } = folderPlugin();
    writeFileSync(manifestFile, JSON.stringify({ ...MANIFEST, protocolVersion: undefined }));
    await expect(registry.addPickedPlugin(folder)).resolves.toEqual({
      ok: false,
      message: 'dashboard-plugin.json breaks the manifest schema: /protocolVersion must be one of [0,1]',
    });
    expect(store.get().plugins).toEqual([]);
  });

  it.each([
    [2, 'declares protocol version 2'],
    [-1, 'declares protocol version -1'],
    [0.5, 'declares protocol version 0.5'],
    ['1', 'declares protocol version of type string'],
    [null, 'declares protocol version of type null'],
  ])('refuses an executable whose describe declares %j at the review step and stores nothing', async (declared, shown) => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'), { ...DESCRIBE, protocolVersion: declared });
    await registry.addPickedPlugin(stub.file);
    await expect(registry.confirmWarning(stub.file)).resolves.toEqual({
      stage: 'refused',
      path: stub.file,
      error: 'REFUSED',
      message: `The plugin ${shown}, but this app supports only versions 0 and 1.`,
    });
    expect(store.get().plugins).toEqual([]);
    expect(registry.reviewedDescribe(stub.file, { command: shaOf(stub.file) })).toBeNull();
    // With the record gone, the review is stale, so nothing can approve it.
    await expect(registry.approve(stub.file, { command: shaOf(stub.file) })).resolves.toMatchObject({ ok: false, error: 'STALE' });
  });

  it.each([
    ['enabled', false],
    ['disabled by the user', true],
  ])('keeps an approved executable that is %s and now declares version 2, disabled with its settings', async (_case, disableFirst) => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'), DESCRIBE);
    await registry.addPickedPlugin(stub.file);
    const approvedHashes = hashesOf(await registry.confirmWarning(stub.file));
    await registry.approve(stub.file, approvedHashes);
    await store.setPluginSettingValue(stub.file, 'token', 'kept');
    if (disableFirst) await registry.disable(stub.file);
    else expect(registry.reviewedDescribe(stub.file, approvedHashes)).not.toBeNull();

    writeStub(stub.file, { ...DESCRIBE, protocolVersion: 2 });
    await expect(registry.confirmWarning(stub.file)).resolves.toMatchObject({ stage: 'refused', error: 'REFUSED' });
    expect(recordOf(store, stub.file)).toMatchObject({ enabled: false, approvedHashes, settings: { token: 'kept' } });
    expect(registry.reviewedDescribe(stub.file, approvedHashes)).toBeNull();
  });

  it('keeps the record when an approval lands in the write queue before the refusal removes it', async () => {
    const approvedHashes = { command: 'a'.repeat(64) };
    const { registry, store } = await setup((inner) => ({
      ...inner,
      async removePlugin(pluginPath, accepts) {
        await inner.updatePlugin(pluginPath, { enabled: true, approvedHashes });
        return inner.removePlugin(pluginPath, accepts);
      },
    }));
    const stub = writeStub(path.join(tempDir(), 'tool'), { ...DESCRIBE, protocolVersion: 2 });
    await registry.addPickedPlugin(stub.file);
    await expect(registry.confirmWarning(stub.file)).resolves.toMatchObject({ stage: 'refused', error: 'REFUSED' });
    expect(recordOf(store, stub.file)).toMatchObject({ enabled: false, approvedHashes });
  });

  it.each([
    ['0', DESCRIBE, undefined],
    ['1', DESCRIBE_V1, 1],
  ])('takes a folder that declares %s to the review screen and stores that version on approval', async (_case, describeOut, stored) => {
    const { registry, store } = await setup();
    const { folder, manifestFile } = folderPlugin();
    writeFileSync(manifestFile, JSON.stringify({ ...describeOut, command: 'bin/plugin' }));
    await expect(registry.addPickedPlugin(folder)).resolves.toEqual({ ok: true, kind: 'folder' });
    const review = await registry.getReview(folder);
    expect(review).toMatchObject({ stage: 'review', result: { ok: true, value: { protocolVersion: describeOut.protocolVersion } } });
    await expect(registry.approve(folder, hashesOf(review))).resolves.toEqual({ ok: true });
    expect(recordOf(store, folder)?.protocolVersion).toBe(stored);
  });

  it.each([
    ['0', DESCRIBE, undefined],
    ['1', DESCRIBE_V1, 1],
  ])('takes an executable that declares %s to the review screen and stores that version on approval', async (_case, describeOut, stored) => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'), describeOut);
    await registry.addPickedPlugin(stub.file);
    const review = await registry.confirmWarning(stub.file);
    expect(review).toMatchObject({ stage: 'review', result: { ok: true, value: describeOut } });
    await expect(registry.approve(stub.file, hashesOf(review))).resolves.toEqual({ ok: true });
    expect(recordOf(store, stub.file)?.protocolVersion).toBe(stored);
  });

  it('stores version 0 when an executable approved as version 1 is approved again without a confirmed describe', async () => {
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'), DESCRIBE_V1);
    await registry.addPickedPlugin(stub.file);
    await registry.approve(stub.file, hashesOf(await registry.confirmWarning(stub.file)));
    expect(recordOf(store, stub.file)?.protocolVersion).toBe(1);
    writeStub(stub.file, { ...DESCRIBE_V1, name: 'Changed' });
    await expect(registry.approve(stub.file, { command: shaOf(stub.file) })).resolves.toEqual({ ok: true });
    expect(recordOf(store, stub.file)).not.toHaveProperty('protocolVersion');
  });

  it('refuses a version 1 manifest that breaks the version 1 schema', async () => {
    const { registry } = await setup();
    const { folder, manifestFile } = folderPlugin();
    writeFileSync(manifestFile, JSON.stringify({ ...DESCRIBE_V1, actions: [{ id: 'build', label: 'Build' }], command: 'bin/plugin' }));
    await expect(registry.addPickedPlugin(folder)).resolves.toEqual({
      ok: false,
      message: 'dashboard-plugin.json breaks the manifest schema: /actions/0/scope is required',
    });
  });

  // ADR-0061 clause 6.
  it('refuses a version 1 manifest whose select default is not one of its options', async () => {
    const { registry, store } = await setup();
    const { folder, manifestFile } = folderPlugin();
    const inputs = [{ id: 'target', label: 'Target', type: 'select', options: ['debug', 'release'], default: 'fast' }];
    writeFileSync(manifestFile, JSON.stringify({ ...DESCRIBE_V1, actions: [{ id: 'build', label: 'Build', scope: 'repo', inputs }], command: 'bin/plugin' }));
    await expect(registry.addPickedPlugin(folder)).resolves.toEqual({
      ok: false,
      message: 'dashboard-plugin.json breaks the manifest schema: /actions/0/inputs/0/default: "fast" is not one of ["debug","release"]',
    });
    expect(store.get().plugins).toEqual([]);
  });

  // ADR-0057 clause 13: enabling runs no setup or health check.
  it.each([
    ['a folder', 0],
    ['an executable', 1],
  ])('spawns nothing when enabling %s beyond the describe its review ran', async (kind, reviewSpawns) => {
    const { registry, store } = await setup();
    let pluginPath: string;
    let review: PluginReview;
    if (kind === 'a folder') {
      const { folder, manifestFile } = folderPlugin();
      writeFileSync(manifestFile, JSON.stringify({ ...DESCRIBE_V1, command: 'bin/plugin' }));
      pluginPath = folder;
      await registry.addPickedPlugin(pluginPath);
      review = await registry.getReview(pluginPath);
    } else {
      pluginPath = writeStub(path.join(tempDir(), 'tool'), DESCRIBE_V1).file;
      await registry.addPickedPlugin(pluginPath);
      review = await registry.confirmWarning(pluginPath);
    }
    expect(spawnSpy).toHaveBeenCalledTimes(reviewSpawns);
    await expect(registry.approve(pluginPath, hashesOf(review))).resolves.toEqual({ ok: true });
    expect(recordOf(store, pluginPath)?.enabled).toBe(true);
    expect(spawnSpy).toHaveBeenCalledTimes(reviewSpawns);
  });
});

// ADR-0057 clause 13: enabling a plugin runs no setup or health check, so
// `approve` sends no verb through the runner or the job pool.
describe('approve calls no plugin', () => {
  it('approves a version 0 folder plugin without calling the runner', async () => {
    const { registry, store } = await setup();
    const { folder } = folderPlugin();
    await registry.addPickedPlugin(folder);
    const review = await registry.getReview(folder);
    clearCalls();
    expect(pluginCalls.runner.size).toBeGreaterThan(0);

    await expect(registry.approve(folder, hashesOf(review))).resolves.toEqual({ ok: true });
    expect(recordOf(store, folder)?.enabled).toBe(true);
    expect(callsTo(pluginCalls.runner)).toBe(0);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('approves a version 1 plugin that declares one action without calling the runner or the job pool', async () => {
    const describeOut = { ...DESCRIBE, protocolVersion: 1, actions: [{ id: 'build', label: 'Build', scope: 'repo' }] };
    const { registry, store } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'), describeOut);
    await registry.addPickedPlugin(stub.file);
    const review = await registry.confirmWarning(stub.file);
    // The review's own describe goes through the spied runner, so the spies
    // see the registry's calls.
    expect(pluginCalls.runner.get('describeForReview')).toHaveBeenCalledTimes(1);
    expect(pluginCalls.jobPool.size).toBeGreaterThan(0);
    clearCalls();
    spawnSpy.mockClear();

    await expect(registry.approve(stub.file, hashesOf(review))).resolves.toEqual({ ok: true });
    expect(recordOf(store, stub.file)).toMatchObject({ enabled: true, protocolVersion: 1 });
    expect(registry.reviewedDescribe(stub.file, hashesOf(review))?.actions).toHaveLength(1);
    expect(callsTo(pluginCalls.runner)).toBe(0);
    expect(callsTo(pluginCalls.jobPool)).toBe(0);
    // No process started, so no status, run or other verb reached the plugin.
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(stub.runs()).toBe(1);
  });
});

// ADR-0058 clause 3. The runner applies the same check to each status call;
// `test/unit/pluginRunner.test.ts` covers that wiring.
describe('status action targets against the approved describe', () => {
  const actionsDescribe = (actions: unknown[]) => ({ ...DESCRIBE, protocolVersion: 1, actions });

  /** The describe the registry keeps after approving an executable that prints `describeOut`. */
  async function approvedDescribe(describeOut: unknown) {
    const { registry } = await setup();
    const stub = writeStub(path.join(tempDir(), 'tool'), describeOut);
    await registry.addPickedPlugin(stub.file);
    const hashes = hashesOf(await registry.confirmWarning(stub.file));
    await registry.approve(stub.file, hashes);
    const reviewed = registry.reviewedDescribe(stub.file, hashes);
    if (reviewed === null) throw new Error('no reviewed describe');
    return reviewed;
  }

  // The v1 status schema allows `{ run }`, which `PluginStatus` doesn't type.
  const runStatus = (version: number) =>
    ({ protocolVersion: version, primitives: [], actions: [{ label: 'Build', target: { run: 'a' } }] }) as unknown as PluginStatus;
  const runError = '/actions/0/target/run names no action with repo scope in the latest describe';
  const targetError = (describeOut: PluginDescribe, status: PluginStatus) =>
    actionTargetError(describeOut, status.actions ?? [], 'repo', '/actions');

  it('accepts a version 1 run target that names a declared action with repo scope', async () => {
    const describeOut = await approvedDescribe(actionsDescribe([{ id: 'a', label: 'A', scope: 'repo' }]));
    expect(validateProtocol('status.schema.json', runStatus(1), 1)).toEqual({ ok: true });
    expect(targetError(describeOut, runStatus(1))).toBeNull();
  });

  it.each([
    ['is undeclared', actionsDescribe([{ id: 'b', label: 'B', scope: 'repo' }])],
    ['has scope none', actionsDescribe([{ id: 'a', label: 'A', scope: 'none' }])],
    ['is missing because describe declares no actions', { ...DESCRIBE, protocolVersion: 1 }],
  ])('gives an error for a version 1 run target whose action %s', async (_case, describeOut) => {
    expect(targetError(await approvedDescribe(describeOut), runStatus(1))).toBe(runError);
  });

  it('gives an error for a page target that names no page, after an accepted action', async () => {
    const describeOut = await approvedDescribe(actionsDescribe([{ id: 'a', label: 'A', scope: 'repo' }]));
    const status = {
      ...runStatus(1),
      actions: [
        { label: 'Build', target: { run: 'a' } },
        { label: 'Open', target: { page: 'card' } },
      ],
    } as unknown as PluginStatus;
    expect(targetError(describeOut, status)).toBe('/actions/1/target/page names no repo.page or nav.page in the latest describe');
  });

  it('fails version 0 validation for a version 0 status with a run target', () => {
    expect(validateProtocol('status.schema.json', runStatus(0), 0)).toMatchObject({ ok: false, error: 'schema mismatch' });
    expect(validateProtocol('status.schema.json', { ...runStatus(0), actions: [] }, 0)).toEqual({ ok: true });
  });
});

describe('scanning a repo that ships a plugin', () => {
  it('adds no plugin and spawns nothing', async () => {
    const fixture = await createFixture();
    try {
      const repo = await fixture.repo('proj');
      writeFileSync(path.join(repo, MANIFEST_FILE), JSON.stringify({ ...MANIFEST, command: 'plugin' }));
      const stub = writeStub(path.join(repo, 'plugin'));
      const store = await newStore();
      const events: ScanEvent[] = [];
      const result = await runScan({ roots: [fixture.base], skipList: [], ignorePatterns: [] }, (event) => events.push(event));

      expect(result.repos.map((found) => found.realpath)).toEqual([repo]);
      expect(events).toContainEqual(expect.objectContaining({ type: 'repoFound', realpath: repo }));
      expect(store.get().plugins).toEqual([]);
      expect(spawnSpy).not.toHaveBeenCalled();
      expect(stub.runs()).toBe(0);
    } finally {
      await fixture.cleanup();
    }
  });
});
