import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { createValidator, loadSchemas } from '../../protocol/validate.mjs';
import { hashPluginFiles, MANIFEST_FILE, MANIFEST_MAX_BYTES } from '../../src/main/plugins/pluginHash';
import { openPage, type OpenPageDeps } from '../../src/main/plugins/pluginIpc';
import { runCardViewsForPlugin } from '../../src/main/scan/orchestrator';
import { createPool } from '../../src/main/scan/pool';
import * as statusCache from '../../src/main/plugins/statusCache';
import { PROTOCOL_SCHEMAS, PROTOCOL_SCHEMAS_V1 } from '../../src/main/plugins/protocolSchemas';
import {
  createPluginRunner,
  describeForReview,
  PLUGIN_OUTPUT_CAP_BYTES,
  PLUGIN_TIMEOUT_MS,
  type JobCall,
  type JobCallContext,
  type PluginRunnerDeps,
  type RunPluginRequest,
  runJobCall,
} from '../../src/main/plugins/runner';
import { getLoadedShellEnv } from '../../src/main/plugins/shellEnv';
import { createScannedRepos } from '../../src/main/scannedRepos';
import { PLUGIN_STDERR_CAP_CHARS, type PluginRecord, type PluginResult, type Settings } from '../../src/shared/types';
import { SCRIPT_TEST_TIMEOUT_MS } from '../scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

// The spy calls the real spawn, so the stubs run, and the rows can still read
// the arguments the runner passed.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

// Each call to a validator that `createProtocolValidator` built, as
// [schemaName, value, version]. A plain array, so `vi.restoreAllMocks` leaves it alone.
const validateCalls = vi.hoisted((): unknown[][] => []);
vi.mock('../../protocol/validate.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../protocol/validate.mjs')>();
  return {
    ...actual,
    createProtocolValidator: (...args: Parameters<typeof actual.createProtocolValidator>) => {
      const validate = actual.createProtocolValidator(...args);
      return (...call: Parameters<typeof validate>) => {
        validateCalls.push(call);
        return validate(...call);
      };
    },
  };
});

vi.mock('../../src/main/plugins/shellEnv', () => ({ getLoadedShellEnv: vi.fn(() => null) }));
// `pluginIpc.ts` imports `openPluginLink.ts`, which imports Electron.
vi.mock('electron', () => ({}));

const spawnSpy = vi.mocked(spawn);
const schemasDir = fileURLToPath(new URL('../../protocol/schemas/', import.meta.url));

const DESCRIBE = {
  id: 'stub',
  name: 'Stub',
  version: '1.0.0',
  protocolVersion: 0,
  contributions: [
    { kind: 'repo.card', id: 'card', title: 'Card', view: 'summary' },
    { kind: 'repo.page', id: 'detail', title: 'Detail', view: 'detail-view' },
  ],
  settingsFields: [],
  capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: false },
};
const STATUS = { protocolVersion: 0, primitives: [{ type: 'badge', label: 'ok', tone: 'success' }] };

const dirs: string[] = [];

function tempDir(name = 'repo-dashboard-plugin-runner-'): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), name)));
  dirs.push(dir);
  return dir;
}

interface StubOptions {
  /** What `describe` prints: an object as JSON, or a string as it is. */
  describe?: unknown;
  status?: unknown;
  /** Code that runs after the stub logs its call and before it prints. */
  before?: string;
}

interface Stub {
  file: string;
  /** Each call's argv after the script path and its PLUGIN_TEST_MARK variable. */
  calls(): { args: string[]; mark: string | null; pid: number }[];
}

/** Writes an executable CommonJS node script at `file` that logs each call to a file next to it. */
function writeStub(file: string, options: StubOptions = {}): Stub {
  const log = `${file}.log`;
  const text = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));
  writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, mark: process.env.PLUGIN_TEST_MARK ?? null, pid: process.pid }) + '\\n');
${options.before ?? ''}
process.stdout.write(args[0] === 'describe' ? ${JSON.stringify(text(options.describe ?? DESCRIBE))} : ${JSON.stringify(text(options.status ?? STATUS))});
`,
  );
  chmodSync(file, 0o755);
  return {
    file,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            // The last piece is '' or a line the stub is still writing.
            .slice(0, -1)
            .map((line) => JSON.parse(line) as { args: string[]; mark: string | null; pid: number })
        : [],
  };
}

const stubIn = (options: StubOptions = {}): Stub => writeStub(path.join(tempDir(), 'plugin'), options);

/** A folder plugin whose manifest names `bin/plugin`. */
function folderStub(options: StubOptions = {}): { folder: string; stub: Stub } {
  const folder = tempDir();
  mkdirSync(path.join(folder, 'bin'));
  writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...DESCRIBE, command: 'bin/plugin' }));
  return { folder, stub: writeStub(path.join(folder, 'bin', 'plugin'), options) };
}

/** A stored, enabled record approved at the files' current hashes. */
async function approved(pluginPath: string, kind: PluginRecord['kind'] = 'executable'): Promise<PluginRecord> {
  const { command, manifest } = await hashPluginFiles({ path: pluginPath, kind });
  if (command === null) throw new Error('stub missing');
  const approvedHashes = typeof manifest === 'string' ? { command, manifest } : { command };
  return { path: pluginPath, kind, enabled: true, approvedHashes };
}

function fakeStore(plugins: PluginRecord[]) {
  const state = { plugins };
  return {
    state,
    get: () => state as unknown as Settings,
    updatePlugin: vi.fn(async (pluginPath: string, patch: Partial<PluginRecord>): Promise<PluginResult> => {
      state.plugins = state.plugins.map((plugin) => (plugin.path === pluginPath ? { ...plugin, ...patch } : plugin));
      return { ok: true };
    }),
  };
}

const repoEvent = (realpath: string) =>
  ({ type: 'repoFound', id: realpath, name: 'r', path: realpath, realpath, displayPath: realpath, maybeWorktree: false }) as const;

/** A scan state whose latest finished scan found exactly `realpaths`. */
function scanOf(...realpaths: string[]) {
  const scanned = createScannedRepos();
  scanned.observe({ type: 'scanStarted', roots: [] });
  for (const realpath of realpaths) scanned.observe(repoEvent(realpath));
  scanned.observe({ type: 'scanFinished' });
  return scanned;
}

function runnerFor(records: PluginRecord[], scanned = scanOf()) {
  const store = fakeStore(records);
  const deps: PluginRunnerDeps = { getStore: () => store, scannedRepos: scanned };
  return { store, runner: createPluginRunner(deps) };
}

/** Resolves once `check` returns true, polling between I/O turns so fake timers can't stall it. */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const hangForever = 'setInterval(() => {}, 1000);';
// A short-lived grandchild that shares the stub's stdout and stderr, so the
// pipes stay open after the runner kills the stub.
const holdPipes = "require('child_process').spawn('sleep', ['5'], { stdio: ['ignore', 'inherit', 'inherit'] });";

/**
 * Makes the next spawn a real child whose `kill` is spied on, still calling
 * through. Returns the spies, one per child spawned.
 */
async function spyOnNextChildKill(): Promise<MockInstance<ChildProcess['kill']>[]> {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const spies: MockInstance<ChildProcess['kill']>[] = [];
  spawnSpy.mockImplementationOnce(((...args: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...args);
    spies.push(vi.spyOn(child, 'kill'));
    return child;
  }) as typeof actual.spawn);
  return spies;
}

/**
 * Checks that the runner destroyed the stdout and stderr of the child whose
 * `kill` spy is given, so a process the plugin started can't feed it more.
 */
function expectPipesDestroyed(killSpy: MockInstance<ChildProcess['kill']>): void {
  const child = killSpy.mock.contexts[0] as ChildProcess;
  expect(child.stdout?.destroyed).toBe(true);
  expect(child.stderr?.destroyed).toBe(true);
}

/** Replaces `file` with a FIFO that no process writes to. */
function replaceWithFifo(file: string): void {
  rmSync(file);
  execFileSync('mkfifo', [file]);
}

// A blocking read of a FIFO never settles, so rows that read one fail on
// this timeout instead of hanging the suite.
const NO_HANG_MS = 5000;

beforeEach(() => {
  spawnSpy.mockClear();
  vi.mocked(getLoadedShellEnv).mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('protocolSchemas', () => {
  it('holds one entry per file in protocol/schemas/ and protocol/schemas/primitives/, equal to what loadSchemas reads', () => {
    const listing = [
      ...readdirSync(schemasDir).filter((name) => name.endsWith('.json')),
      ...readdirSync(path.join(schemasDir, 'primitives')).filter((name) => name.endsWith('.json')),
    ];
    expect(Object.keys(PROTOCOL_SCHEMAS).sort()).toEqual(listing.sort());
    expect(PROTOCOL_SCHEMAS).toEqual(loadSchemas(schemasDir));
  });

  it('holds the version 1 set: the version 0 files with each file in protocol/schemas/v1/ in place of its namesake', () => {
    const v1Dir = path.join(schemasDir, 'v1');
    const v1Listing = readdirSync(v1Dir).filter((name) => name.endsWith('.json'));
    expect(v1Listing.sort()).toEqual(
      [
        'answer',
        'cancel',
        'decision',
        'describe',
        'events',
        'list',
        'message',
        'page-status',
        'pageInput',
        'progress',
        'run',
        'status',
        'thread',
      ].map((name) => `${name}.schema.json`),
    );
    const v0 = loadSchemas(schemasDir);
    const listing = new Set([...Object.keys(v0), ...v1Listing, 'v0/describe.schema.json', 'v0/list.schema.json']);
    expect(Object.keys(PROTOCOL_SCHEMAS_V1).sort()).toEqual([...listing].sort());
    expect(PROTOCOL_SCHEMAS_V1).toEqual({
      ...v0,
      ...loadSchemas(v1Dir),
      'v0/describe.schema.json': v0['describe.schema.json'],
      'v0/list.schema.json': v0['list.schema.json'],
    });
  });

  it('keeps the version 0 describe and list under v0/ names, so the version 1 files can reach them', () => {
    expect(PROTOCOL_SCHEMAS_V1['v0/describe.schema.json']).toBe(PROTOCOL_SCHEMAS['describe.schema.json']);
    expect(PROTOCOL_SCHEMAS_V1['v0/list.schema.json']).toBe(PROTOCOL_SCHEMAS['list.schema.json']);
    expect(() => createValidator(PROTOCOL_SCHEMAS_V1)).not.toThrow();
  });
});

describe('pluginHash', () => {
  const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

  it('hashes an executable and, for a folder plugin, its command and manifest', async () => {
    const stub = stubIn();
    await expect(hashPluginFiles({ path: stub.file, kind: 'executable' })).resolves.toEqual({
      commandPath: stub.file,
      command: sha(stub.file),
    });
    const { folder, stub: command } = folderStub();
    await expect(hashPluginFiles({ path: folder, kind: 'folder' })).resolves.toEqual({
      commandPath: command.file,
      command: sha(command.file),
      manifest: sha(path.join(folder, MANIFEST_FILE)),
    });
  });

  it('accepts a command inside the folder whose name starts with two dots', async () => {
    const { folder } = folderStub();
    const command = writeStub(path.join(folder, '..plugin'));
    writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...DESCRIBE, command: '..plugin' }));
    await expect(hashPluginFiles({ path: folder, kind: 'folder' })).resolves.toMatchObject({
      commandPath: command.file,
      command: sha(command.file),
    });
  });

  it('marks missing files as null', async () => {
    const dir = tempDir();
    await expect(hashPluginFiles({ path: path.join(dir, 'gone'), kind: 'executable' })).resolves.toEqual({
      commandPath: path.join(dir, 'gone'),
      command: null,
    });
    await expect(hashPluginFiles({ path: dir, kind: 'folder' })).resolves.toEqual({
      commandPath: null,
      command: null,
      manifest: null,
    });
  });

  it.each([
    ['the manifest', (folder: string) => replaceWithFifo(path.join(folder, MANIFEST_FILE)), { commandPath: null, command: null, manifest: null }],
    [
      'the command',
      (folder: string) => replaceWithFifo(path.join(folder, 'bin', 'plugin')),
      { commandPath: expect.stringMatching(/bin\/plugin$/), command: null, manifest: expect.any(String) },
    ],
  ])('gives a null hash, without hanging, when %s of a folder plugin is a FIFO', { timeout: NO_HANG_MS }, async (_case, change, expected) => {
    const { folder } = folderStub();
    change(folder);
    await expect(hashPluginFiles({ path: folder, kind: 'folder' })).resolves.toEqual(expected);
  });

  it(`gives a null manifest hash for a manifest one byte over MANIFEST_MAX_BYTES`, async () => {
    const { folder } = folderStub();
    const text = JSON.stringify({ ...DESCRIBE, command: 'bin/plugin' });
    writeFileSync(path.join(folder, MANIFEST_FILE), text + ' '.repeat(MANIFEST_MAX_BYTES + 1 - text.length));
    await expect(hashPluginFiles({ path: folder, kind: 'folder' })).resolves.toEqual({ commandPath: null, command: null, manifest: null });
  });

  it('gives a null hash for an executable at /dev/zero', { timeout: NO_HANG_MS }, async () => {
    await expect(hashPluginFiles({ path: '/dev/zero', kind: 'executable' })).resolves.toEqual({
      commandPath: '/dev/zero',
      command: null,
    });
  });
});

describe('runner constants', () => {
  it('sets a 10-second timeout and a 1 MiB output cap', () => {
    expect(PLUGIN_TIMEOUT_MS).toBe(10000);
    expect(PLUGIN_OUTPUT_CAP_BYTES).toBe(1048576);
  });
});

describe('runPlugin limits', () => {
  it('kills a run with SIGKILL at PLUGIN_TIMEOUT_MS and returns TIMEOUT', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const kill = vi.spyOn(process, 'kill');
    const stub = stubIn({ before: `${holdPipes} process.stderr.write('slow'); ${hangForever}` });
    const { runner } = runnerFor([await approved(stub.file)]);
    const childKills = await spyOnNextChildKill();
    let done = false;
    const result = runner.runPlugin({ pluginPath: stub.file, verb: 'describe' }).finally(() => {
      done = true;
    });
    await until(() => stub.calls().length === 1);
    const { pid } = stub.calls()[0]!;
    await vi.advanceTimersByTimeAsync(PLUGIN_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ ok: false, kind: 'TIMEOUT' });
    expect(childKills).toHaveLength(1);
    expect(childKills[0]).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    expectPipesDestroyed(childKills[0]!);
    // Read before `isAlive`, which probes the pid with process.kill itself.
    expect(kill).not.toHaveBeenCalled();
    await until(() => !isAlive(pid));
  });

  it.each([
    ['stdout alone', `process.stdout.write('x'.repeat(${PLUGIN_OUTPUT_CAP_BYTES + 1}));`],
    [
      'stdout and stderr together',
      `process.stdout.write('x'.repeat(${PLUGIN_OUTPUT_CAP_BYTES / 2})); process.stderr.write('y'.repeat(${PLUGIN_OUTPUT_CAP_BYTES / 2 + 1}));`,
    ],
  ])('kills a run with SIGKILL when %s pass the cap and returns OUTPUT_CAP', async (_case, body) => {
    const kill = vi.spyOn(process, 'kill');
    const stub = stubIn({ before: `${holdPipes} ${body} ${hangForever}` });
    const { runner } = runnerFor([await approved(stub.file)]);
    const childKills = await spyOnNextChildKill();
    const result = await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(result).toMatchObject({ ok: false, kind: 'OUTPUT_CAP' });
    const { pid } = stub.calls()[0]!;
    expect(childKills).toHaveLength(1);
    expect(childKills[0]).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    expectPipesDestroyed(childKills[0]!);
    // Read before `isAlive`, which probes the pid with process.kill itself.
    expect(kill).not.toHaveBeenCalled();
    await until(() => !isAlive(pid));
  });

  it('keeps only the first PLUGIN_STDERR_CAP_CHARS characters of stderr', async () => {
    // Two writes, each longer than the bytes the runner keeps.
    const stub = stubIn({
      before: "process.stderr.write('é'.repeat(9000)); process.stderr.write('ü'.repeat(9000), () => process.exit(1));",
    });
    const { runner } = runnerFor([await approved(stub.file)]);
    const result = await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(PLUGIN_STDERR_CAP_CHARS).toBe(4096);
    expect(result).toEqual({ ok: false, kind: 'EXIT', message: 'The plugin exited with code 1.', stderr: 'é'.repeat(4096) });
  });
});

describe('runPlugin spawn', () => {
  it('passes --repo and the realpath as two argv elements, with shell: false', async () => {
    const stub = stubIn();
    const repo = path.join(tempDir(), 'my repo --view x');
    mkdirSync(repo);
    const { runner } = runnerFor([await approved(stub.file)], scanOf(repo));
    const result = await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary', repoRealpath: repo });
    expect(result).toEqual({ ok: true, value: STATUS });
    expect(stub.calls().map((call) => call.args)).toEqual([['describe'], ['status', '--view', 'summary', '--repo', repo]]);
    expect(spawnSpy).toHaveBeenLastCalledWith(
      stub.file,
      ['status', '--view', 'summary', '--repo', repo],
      expect.objectContaining({ shell: false }),
    );
  });

  it('leaves out --repo when the call names no repo', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(stub.calls().map((call) => call.args)).toEqual([['describe'], ['status', '--view', 'summary']]);
  });

  it('uses the loaded shell environment when there is one, else a copy of process.env', async () => {
    vi.stubEnv('PLUGIN_TEST_MARK', 'process');
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    const env = spawnSpy.mock.lastCall?.[2]?.env;
    expect(env).not.toBe(process.env);
    expect(env).toEqual({ ...process.env, DASHBOARD_PLUGIN_SETTINGS: '{}' });

    vi.mocked(getLoadedShellEnv).mockReturnValue({ ...process.env, PLUGIN_TEST_MARK: 'shell' });
    await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(stub.calls().map((call) => call.mark)).toEqual(['process', 'shell']);
  });

  it('runs the command a folder plugin names, and returns the validated describe', async () => {
    const { folder, stub } = folderStub();
    const { runner } = runnerFor([await approved(folder, 'folder')]);
    await expect(runner.runPlugin({ pluginPath: folder, verb: 'describe' })).resolves.toEqual({ ok: true, value: DESCRIBE });
    expect(spawnSpy).toHaveBeenCalledWith(stub.file, ['describe'], expect.objectContaining({ shell: false }));
  });

  it('returns SPAWN when the command file is not executable', async () => {
    const stub = stubIn();
    chmodSync(stub.file, 0o644);
    const { runner } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({
      ok: false,
      kind: 'SPAWN',
      stderr: '',
    });
  });
});

describe('DASHBOARD_PLUGIN_SETTINGS', () => {
  const section = { kind: 'settings.section', id: 'prefs', title: 'Prefs' };
  const field = (id: string, type: string, extra: object = {}) => ({ id, label: id, type, ...extra });
  const describeWith = (fields: object[], contributions: object[] = [...DESCRIBE.contributions, section]) => ({
    ...DESCRIBE,
    contributions,
    settingsFields: fields,
  });

  /** Writes a stub that also saves the variable it sees, per verb, next to itself. */
  const settingsStub = (describe: object, file?: string): Stub => {
    const options = {
      describe,
      before: "fs.writeFileSync(__filename + '.' + args[0] + '.env', process.env.DASHBOARD_PLUGIN_SETTINGS ?? '(unset)');",
    };
    return file === undefined ? stubIn(options) : writeStub(file, options);
  };
  const seen = (stub: Stub, verb: string): unknown => JSON.parse(readFileSync(`${stub.file}.${verb}.env`, 'utf8'));

  const STORED = { mode: 'fast', limit: 3, verbose: 'yes', undeclared: 'secret-ish', dropped: 'old' };

  it('holds only stored values of fields the latest describe declares, and drops a field the describe has since dropped', async () => {
    const first = describeWith([
      field('mode', 'select', { options: ['fast', 'slow'] }),
      field('limit', 'number'),
      // A stored string no longer fits a field that is now boolean.
      field('verbose', 'boolean'),
      field('dropped', 'text'),
    ]);
    const stub = settingsStub(first);
    const { store, runner } = runnerFor([{ ...(await approved(stub.file)), settings: STORED }]);

    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    // No describe yet this session, so the describe run gets {}.
    expect(seen(stub, 'describe')).toEqual({});
    expect(seen(stub, 'status')).toEqual({ mode: 'fast', limit: 3, dropped: 'old' });
    expect(spawnSpy.mock.lastCall?.[2]?.env?.DASHBOARD_PLUGIN_SETTINGS).toBe(
      JSON.stringify({ mode: 'fast', limit: 3, dropped: 'old' }),
    );

    // The plugin drops `dropped`; the user approves the new files.
    settingsStub(describeWith([field('mode', 'select', { options: ['fast', 'slow'] }), field('limit', 'number')]), stub.file);
    store.state.plugins = [{ ...(await approved(stub.file)), settings: STORED }];
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(seen(stub, 'status')).toEqual({ mode: 'fast', limit: 3 });

    // A later describe run gets the values the latest describe declares.
    await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(seen(stub, 'describe')).toEqual({ mode: 'fast', limit: 3 });
    // The record still holds every stored key.
    expect(store.state.plugins[0]!.settings).toEqual(STORED);
  });

  it('is {} when the describe has settingsFields but no settings.section contribution', async () => {
    const stub = settingsStub(describeWith([field('mode', 'text')], DESCRIBE.contributions));
    const { runner } = runnerFor([{ ...(await approved(stub.file)), settings: { mode: 'x' } }]);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(seen(stub, 'status')).toEqual({});
  });

  it('is {} when the plugin has no stored values', async () => {
    const stub = settingsStub(describeWith([field('mode', 'text')]));
    const { runner } = runnerFor([await approved(stub.file)]);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(seen(stub, 'status')).toEqual({});
  });

  it('replaces a variable of the same name in the inherited environment', async () => {
    vi.stubEnv('DASHBOARD_PLUGIN_SETTINGS', '{"injected":true}');
    const stub = settingsStub(describeWith([field('mode', 'text')]));
    const { runner } = runnerFor([{ ...(await approved(stub.file)), settings: { mode: 'x' } }]);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(seen(stub, 'describe')).toEqual({});
    expect(seen(stub, 'status')).toEqual({ mode: 'x' });

    vi.mocked(getLoadedShellEnv).mockReturnValue({ DASHBOARD_PLUGIN_SETTINGS: '{"shell":true}', PATH: process.env.PATH ?? '' });
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(seen(stub, 'status')).toEqual({ mode: 'x' });
  });

  it('is {} for the describe run of the review screen', async () => {
    vi.stubEnv('DASHBOARD_PLUGIN_SETTINGS', '{"injected":true}');
    const stub = settingsStub(describeWith([field('mode', 'text')]));
    await describeForReview(stub.file);
    expect(seen(stub, 'describe')).toEqual({});
  });
});

describe('runPlugin STALE before any spawn', () => {
  it('returns STALE for a path that is not stored', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['enabled: false', (record: PluginRecord): PluginRecord => ({ ...record, enabled: false })],
    ['no approved hashes', (record: PluginRecord): PluginRecord => ({ ...record, enabled: false, approvedHashes: null })],
  ])('returns STALE for a record with %s', async (_case, change) => {
    const stub = stubIn();
    const { runner } = runnerFor([change(await approved(stub.file))]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns STALE for an unknown verb', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    const request = { pluginPath: stub.file, verb: 'install' } as unknown as RunPluginRequest;
    await expect(runner.runPlugin(request)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });
});

describe('runPlugin NEEDS_REVIEW', () => {
  const expectDisabled = (store: ReturnType<typeof fakeStore>, pluginPath: string): void => {
    expect(store.updatePlugin).toHaveBeenCalledWith(pluginPath, { enabled: false });
    expect(store.state.plugins.find((plugin) => plugin.path === pluginPath)?.enabled).toBe(false);
    expect(spawnSpy).not.toHaveBeenCalled();
  };

  it('stores enabled: false and spawns nothing when the executable changed after approval', async () => {
    const stub = stubIn();
    const record = await approved(stub.file);
    writeStub(stub.file, { describe: { ...DESCRIBE, name: 'Changed' } });
    const { runner, store } = runnerFor([record]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({
      ok: false,
      kind: 'NEEDS_REVIEW',
      message: 'A plugin file is missing or changed since approval, so the app disabled the plugin.',
      stderr: '',
    });
    expectDisabled(store, stub.file);
    // The next call finds the plugin disabled.
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({ kind: 'STALE' });
  });

  it('returns NEEDS_REVIEW when the executable is missing', async () => {
    const stub = stubIn();
    const record = await approved(stub.file);
    rmSync(stub.file);
    const { runner, store } = runnerFor([record]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' })).resolves.toMatchObject({
      kind: 'NEEDS_REVIEW',
    });
    expectDisabled(store, stub.file);
  });

  it('returns NEEDS_REVIEW, without hanging, when the executable is now a FIFO', { timeout: NO_HANG_MS }, async () => {
    const stub = stubIn();
    const record = await approved(stub.file);
    replaceWithFifo(stub.file);
    const { runner, store } = runnerFor([record]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({
      ok: false,
      kind: 'NEEDS_REVIEW',
    });
    expectDisabled(store, stub.file);
  });

  it.each([
    ['the manifest changed', (folder: string) => writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify({ ...DESCRIBE, command: 'bin/plugin', name: 'X' }))],
    ['the manifest is missing', (folder: string) => rmSync(path.join(folder, MANIFEST_FILE))],
    ['the command changed', (folder: string) => writeStub(path.join(folder, 'bin', 'plugin'), { describe: '{}' })],
    ['the command is missing', (folder: string) => rmSync(path.join(folder, 'bin', 'plugin'))],
  ])('returns NEEDS_REVIEW for a folder plugin when %s', async (_case, change) => {
    const { folder } = folderStub();
    const record = await approved(folder, 'folder');
    change(folder);
    const { runner, store } = runnerFor([record]);
    await expect(runner.runPlugin({ pluginPath: folder, verb: 'describe' })).resolves.toMatchObject({ kind: 'NEEDS_REVIEW' });
    expectDisabled(store, folder);
  });

  it.each([
    ['is not JSON', 'not json'],
    ['names an absolute command', JSON.stringify({ ...DESCRIBE, command: '/bin/sh' })],
    ['names a command outside the folder through a symlink', JSON.stringify({ ...DESCRIBE, command: 'bin/link' })],
  ])('returns NEEDS_REVIEW when the approved manifest %s', async (_case, manifestText) => {
    const { folder } = folderStub();
    const outside = stubIn();
    symlinkSync(outside.file, path.join(folder, 'bin', 'link'));
    writeFileSync(path.join(folder, MANIFEST_FILE), manifestText);
    const sha = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');
    const record: PluginRecord = {
      path: folder,
      kind: 'folder',
      enabled: true,
      approvedHashes: { command: sha(readFileSync(outside.file)), manifest: sha(manifestText) },
    };
    const { runner, store } = runnerFor([record]);
    await expect(runner.runPlugin({ pluginPath: folder, verb: 'describe' })).resolves.toMatchObject({ kind: 'NEEDS_REVIEW' });
    expectDisabled(store, folder);
  });

  it('still spawns nothing and says so when saving the disabled plugin fails', async () => {
    const stub = stubIn();
    const record = await approved(stub.file);
    writeStub(stub.file, { describe: '{}' });
    const { runner, store } = runnerFor([record]);
    store.updatePlugin.mockRejectedValueOnce(new Error('disk full'));
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({
      ok: false,
      kind: 'NEEDS_REVIEW',
      message: 'A plugin file is missing or changed since approval, and the app could not save the plugin as disabled.',
      stderr: '',
    });
    expect(spawnSpy).not.toHaveBeenCalled();
  });
});

describe('runPlugin status checks', () => {
  it('returns STALE without running status when the latest describe declares no such view', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    // `card` is a contribution id, not a view id.
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'card' })).resolves.toMatchObject({
      ok: false,
      kind: 'STALE',
    });
    expect(stub.calls().map((call) => call.args)).toEqual([['describe']]);
  });

  it.each([
    ['undefined', undefined],
    ['a number', 1],
    ['an object', { id: 'summary' }],
  ])('returns STALE without spawning for a viewId that is %s', async (_case, viewId) => {
    // The page declares no view, so an undefined viewId would match it if the
    // runner compared before checking the type.
    const stub = stubIn({
      describe: { ...DESCRIBE, contributions: [...DESCRIBE.contributions, { kind: 'nav.page', id: 'home', title: 'Home' }] },
    });
    const { runner } = runnerFor([await approved(stub.file)]);
    // Run describe first, so a cached describe holds the page with no view.
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({ ok: true });
    spawnSpy.mockClear();
    const request = { pluginPath: stub.file, verb: 'status', viewId } as unknown as RunPluginRequest;
    await expect(runner.runPlugin(request)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns STALE without running describe for a viewId that is not a string', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    const request = { pluginPath: stub.file, verb: 'status' } as unknown as RunPluginRequest;
    await expect(runner.runPlugin(request)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns STALE without spawning when the repo is missing from the latest scan', async () => {
    const stub = stubIn();
    const repo = tempDir();
    // The repo was in an earlier scan, but the latest finished scan no longer lists it.
    const scanned = scanOf(repo);
    scanned.observe({ type: 'scanStarted', roots: [] });
    scanned.observe({ type: 'scanFinished' });
    const { runner } = runnerFor([await approved(stub.file)], scanned);
    await expect(
      runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary', repoRealpath: repo }),
    ).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('runs describe first only when this session has no describe at the approved hashes', async () => {
    const stub = stubIn();
    const { runner, store } = runnerFor([await approved(stub.file)]);
    const status = (): Promise<unknown> => runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    await status();
    await status();
    expect(stub.calls().map((call) => call.args[0])).toEqual(['describe', 'status', 'status']);

    // A re-approval at new hashes needs a new describe.
    writeStub(stub.file, { describe: { ...DESCRIBE, name: 'New' } });
    store.state.plugins = [await approved(stub.file)];
    await status();
    expect(stub.calls().map((call) => call.args[0])).toEqual(['describe', 'status', 'status', 'describe', 'status']);
  });

  it('latestDescribe gives the describe from this session at the stored approved hashes, without spawning', async () => {
    const stub = stubIn();
    const { runner, store } = runnerFor([await approved(stub.file)]);
    expect(runner.latestDescribe(stub.file)).toBeNull();
    expect(runner.latestDescribe('/not/stored')).toBeNull();

    await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    spawnSpy.mockClear();
    expect(runner.latestDescribe(stub.file)).toEqual(DESCRIBE);

    // A re-approval at new hashes makes the cached describe out of date.
    store.state.plugins = [{ ...store.state.plugins[0]!, approvedHashes: { command: 'other' } }];
    expect(runner.latestDescribe(stub.file)).toBeNull();
    // A removed plugin has none.
    store.state.plugins = [];
    expect(runner.latestDescribe(stub.file)).toBeNull();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('nextDescribe settles with the next describe a runPlugin call runs, and never spawns by itself', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    const wait = runner.nextDescribe(stub.file);
    const other = runner.nextDescribe('/not/stored');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(spawnSpy).not.toHaveBeenCalled();

    // A status call with no cached describe runs one first.
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    await expect(wait.settled).resolves.toEqual(DESCRIBE);
    let otherSettled = false;
    void other.settled.then(() => (otherSettled = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(otherSettled).toBe(false);
    other.cancel();
  });

  it.each([
    ['its output breaks the schema', async (file: string) => (writeStub(file, { describe: '{}' }), approved(file))],
    ['its file changed after approval', async (file: string) => {
      const record = await approved(file);
      writeStub(file, { describe: { ...DESCRIBE, name: 'Changed' } });
      return record;
    }],
  ])('nextDescribe settles with null when the describe fails because %s', async (_case, prepare) => {
    const stub = stubIn();
    const { runner } = runnerFor([await prepare(stub.file)]);
    const wait = runner.nextDescribe(stub.file);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({ ok: false });
    await expect(wait.settled).resolves.toBeNull();
  });

  it('nextDescribe settles with null when the describe run throws', async () => {
    const stub = stubIn();
    const { runner, store } = runnerFor([await approved(stub.file)]);
    const wait = runner.nextDescribe(stub.file);
    vi.spyOn(store, 'get').mockImplementation(() => {
      throw new Error('settings unreadable');
    });
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).rejects.toThrow('settings unreadable');
    await expect(wait.settled).resolves.toBeNull();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  // The first describe to start fails at once. The second waits, then prints
  // `second`. The `mkdir` decides which run is first.
  it.each([
    ['a valid describe', DESCRIBE, DESCRIBE],
    ['output that breaks the schema', '{}', null],
  ])('nextDescribe waits for every running describe when the first one fails and the other prints %s', async (_case, second, expected) => {
    const stub = stubIn({ describe: second });
    const firstMark = `${stub.file}.first`;
    writeStub(stub.file, {
      describe: second,
      before: `try { fs.mkdirSync(${JSON.stringify(firstMark)}); process.stdout.write('nope'); process.exit(0); } catch { const end = Date.now() + 300; while (Date.now() < end) {} }`,
    });
    const { runner } = runnerFor([await approved(stub.file)]);
    const wait = runner.nextDescribe(stub.file);
    let settled: unknown = 'waiting';
    void wait.settled.then((value) => (settled = value));
    const runs = [
      runner.runPlugin({ pluginPath: stub.file, verb: 'describe' }),
      runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' }),
    ];
    await until(() => existsSync(firstMark) && stub.calls().length === 2);
    await Promise.race(runs);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe('waiting');
    await Promise.all(runs);
    await expect(wait.settled).resolves.toEqual(expected);
  });

  it('nextDescribe drops a cancelled waiter, and keeps the others', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    const cancelled = runner.nextDescribe(stub.file);
    const kept = runner.nextDescribe(stub.file);
    cancelled.cancel();
    let cancelledSettled = false;
    void cancelled.settled.then(() => (cancelledSettled = true));
    await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    await expect(kept.settled).resolves.toEqual(DESCRIBE);
    expect(cancelledSettled).toBe(false);
  });

  it('uses the describe that runPlugin ran directly', async () => {
    const stub = stubIn();
    const { runner } = runnerFor([await approved(stub.file)]);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(stub.calls().map((call) => call.args[0])).toEqual(['describe', 'status']);
  });

  it('returns the describe error and runs no status when the first describe fails', async () => {
    const stub = stubIn({ describe: 'nope' });
    const { runner } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' })).resolves.toMatchObject({
      kind: 'NOT_JSON',
    });
    expect(stub.calls().map((call) => call.args[0])).toEqual(['describe']);
  });

  it.each([
    ['a page no contribution declares', 'nowhere'],
    ['a repo.card id, which is not a page', 'card'],
  ])('returns SCHEMA for an action that targets %s', async (_case, page) => {
    const stub = stubIn({ status: { ...STATUS, actions: [{ label: 'Open', target: { page: 'detail' } }, { label: 'Bad', target: { page } }] } });
    const { runner } = runnerFor([await approved(stub.file)]);
    const result = await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    expect(result).toEqual({
      ok: false,
      kind: 'SCHEMA',
      message: '/actions/1/target/page names no repo.page or nav.page in the latest describe',
      stderr: '',
    });
  });

  it('returns an action that targets a declared page', async () => {
    const value = { ...STATUS, actions: [{ label: 'Open', target: { page: 'detail' } }] };
    const stub = stubIn({ status: value });
    const { runner } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'detail-view' })).resolves.toEqual({
      ok: true,
      value,
    });
  });
});

describe('runPlugin output errors', () => {
  it('returns NOT_JSON for stdout that is not JSON, with stderr', async () => {
    const stub = stubIn({ describe: '{"id":', before: "process.stderr.write('oops');" });
    const { runner } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({
      ok: false,
      kind: 'NOT_JSON',
      message: 'The plugin printed stdout that is not JSON.',
      stderr: 'oops',
    });
  });

  it.each([
    // The stub still prints a valid describe after setting the exit code.
    ['a non-zero exit', "process.stderr.write('bad'); process.exitCode = 3;", 'The plugin exited with code 3.', 'bad'],
    ['a signal', "process.kill(process.pid, 'SIGTERM');", 'The plugin was killed by SIGTERM.', ''],
  ])('returns EXIT for %s', async (_case, before, message, stderr) => {
    const stub = stubIn({ before });
    const { runner } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({
      ok: false,
      kind: 'EXIT',
      message,
      stderr,
    });
  });

  it.each([
    ['describe', { describe: { ...DESCRIBE, capabilities: undefined } }, '/capabilities is required'],
    ['describe', { describe: [] }, '(root) expected object, got array'],
    ['status', { status: { ...STATUS, primitives: [{ type: 'badge', label: 'x', tone: 'loud' }] } }, '/primitives/0 must match exactly one oneOf schema, matched 0'],
  ] as const)('returns SCHEMA with the first error path for invalid %s output, and no value', async (verb, options, message) => {
    const stub = stubIn(options);
    const { runner } = runnerFor([await approved(stub.file)]);
    const request: RunPluginRequest =
      verb === 'describe' ? { pluginPath: stub.file, verb } : { pluginPath: stub.file, verb, viewId: 'summary' };
    const result = await runner.runPlugin(request);
    expect(result).toEqual({ ok: false, kind: 'SCHEMA', message, stderr: '' });
    expect(result).not.toHaveProperty('value');
  });
});

describe('describeForReview', () => {
  it('runs describe for a plugin that is not stored, with a copy of process.env', async () => {
    vi.stubEnv('PLUGIN_TEST_MARK', 'process');
    const stub = stubIn();
    await expect(describeForReview(stub.file)).resolves.toEqual({ ok: true, value: DESCRIBE });
    expect(spawnSpy).toHaveBeenCalledWith(stub.file, ['describe'], expect.objectContaining({ shell: false }));
    expect(spawnSpy.mock.lastCall?.[2]?.env).not.toBe(process.env);
    expect(stub.calls()).toEqual([expect.objectContaining({ args: ['describe'], mark: 'process' })]);
  });

  it('uses the shell environment once it is loaded', async () => {
    vi.mocked(getLoadedShellEnv).mockReturnValue({ ...process.env, PLUGIN_TEST_MARK: 'shell' });
    const stub = stubIn();
    await describeForReview(stub.file);
    expect(stub.calls()[0]?.mark).toBe('shell');
  });

  it('validates the output like runPlugin', async () => {
    const stub = stubIn({ describe: { ...DESCRIBE, protocolVersion: 1 } });
    await expect(describeForReview(stub.file)).resolves.toEqual({
      ok: false,
      kind: 'SCHEMA',
      message: '/protocolVersion must equal 0',
      stderr: '',
    });
  });

  it('applies the output cap like runPlugin', async () => {
    const stub = stubIn({ before: `process.stdout.write('x'.repeat(${PLUGIN_OUTPUT_CAP_BYTES + 1})); ${hangForever}` });
    await expect(describeForReview(stub.file)).resolves.toMatchObject({ ok: false, kind: 'OUTPUT_CAP' });
  });

  it('applies the timeout like runPlugin', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const stub = stubIn({ before: hangForever });
    const result = describeForReview(stub.file);
    await until(() => stub.calls().length === 1);
    await vi.advanceTimersByTimeAsync(PLUGIN_TIMEOUT_MS);
    await expect(result).resolves.toMatchObject({ ok: false, kind: 'TIMEOUT' });
    await until(() => !isAlive(stub.calls()[0]!.pid));
  });

  it('refuses a relative path without spawning', async () => {
    await expect(describeForReview('plugin')).resolves.toMatchObject({ ok: false, kind: 'SPAWN' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns SPAWN when spawn throws, as it does for a path holding a NUL byte', async () => {
    await expect(describeForReview('/tmp/plug\0in')).resolves.toMatchObject({ ok: false, kind: 'SPAWN', stderr: '' });
    expect(spawnSpy).toHaveBeenCalledTimes(1);
  });
});

describe('openPage', () => {
  const PAGE_DESCRIBE = {
    ...DESCRIBE,
    contributions: [
      { kind: 'repo.card', id: 'card', title: 'Card', view: 'summary' },
      { kind: 'repo.card', id: 'slow-a', title: 'Slow A', view: 'slow-a', statusOnRefresh: false },
      { kind: 'repo.card', id: 'slow-b', title: 'Slow B', view: 'slow-b', statusOnRefresh: false },
      { kind: 'repo.card', id: 'fast', title: 'Fast', view: 'fast', statusOnRefresh: true },
      { kind: 'repo.page', id: 'detail', title: 'Detail', view: 'detail-view' },
      { kind: 'nav.page', id: 'home', title: 'Home', view: 'home-view' },
      { kind: 'nav.page', id: 'bare', title: 'Bare' },
    ],
  };

  /**
   * A stored, enabled plugin whose describe has already run, as launch runs it,
   * and a scan that found one repo. The spies start clean after that describe.
   */
  async function pageSetup(options: StubOptions = {}) {
    const stub = stubIn({ describe: PAGE_DESCRIBE, ...options });
    const repo = tempDir();
    const { runner, store } = runnerFor([await approved(stub.file)], scanOf(repo));
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({ ok: true });
    spawnSpy.mockClear();
    const runPlugin = vi.spyOn(runner, 'runPlugin');
    const deps: OpenPageDeps = { listPlugins: () => store.state.plugins, runner, scannedRepos: scanOf(repo), statusCache };
    return { stub, repo, store, runner, runPlugin, deps };
  }

  const cached = (pluginPath: string, viewId: string, repoRealpath: string) =>
    statusCache.get({ pluginPath, viewId, repoRealpath });

  beforeEach(() => {
    statusCache.clear();
  });

  afterEach(() => {
    statusCache.clear();
  });

  it.each([
    ['is no longer stored', (store: ReturnType<typeof fakeStore>) => (store.state.plugins = [])],
    [
      'is no longer enabled',
      (store: ReturnType<typeof fakeStore>) => (store.state.plugins = store.state.plugins.map((p) => ({ ...p, enabled: false }))),
    ],
  ])('returns STALE without spawning for a plugin path that %s', async (_case, change) => {
    const { stub, repo, store, runPlugin, deps } = await pageSetup();
    change(store);
    await expect(openPage(deps, stub.file, 'detail', repo)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    await expect(openPage(deps, stub.file, 'home')).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['no contribution declares', 'nowhere'],
    ['is a repo.card id, not a page', 'card'],
    ['is a page with no view', 'bare'],
  ])('returns STALE without spawning for a page id that %s', async (_case, pageId) => {
    const { stub, repo, runPlugin, deps } = await pageSetup();
    await expect(openPage(deps, stub.file, pageId, repo)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    await expect(openPage(deps, stub.file, pageId)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns STALE without spawning when this session has no describe for the plugin', async () => {
    const stub = stubIn({ describe: PAGE_DESCRIBE });
    const repo = tempDir();
    const { runner, store } = runnerFor([await approved(stub.file)], scanOf(repo));
    const runPlugin = vi.spyOn(runner, 'runPlugin');
    const deps: OpenPageDeps = { listPlugins: () => store.state.plugins, runner, scannedRepos: scanOf(repo), statusCache };
    await expect(openPage(deps, stub.file, 'detail', repo)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns STALE without spawning for a repo realpath that the latest scan does not contain', async () => {
    const { stub, repo, runPlugin, deps } = await pageSetup();
    // The repo was in an earlier scan, but the latest finished scan no longer lists it.
    const scanned = scanOf(repo);
    scanned.observe({ type: 'scanStarted', roots: [] });
    scanned.observe({ type: 'scanFinished' });
    const later: OpenPageDeps = { ...deps, scannedRepos: scanned };
    await expect(openPage(later, stub.file, 'detail', repo)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    await expect(openPage(later, stub.file, 'detail', path.join(repo, 'other'))).resolves.toMatchObject({ kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(cached(stub.file, 'slow-a', repo)).toBeUndefined();
  });

  it('returns STALE without spawning for a repo.page with no repo, or a nav.page with one', async () => {
    const { stub, repo, runPlugin, deps } = await pageSetup();
    await expect(openPage(deps, stub.file, 'detail')).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    await expect(openPage(deps, stub.file, 'home', repo)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('opening a repo.page runs its view and stores a timestamped result for each statusOnRefresh: false card view', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    const { stub, repo, deps } = await pageSetup();

    await expect(openPage(deps, stub.file, 'detail', repo)).resolves.toEqual({ ok: true, value: STATUS });

    const at = Date.parse('2026-12-05T10:00:00Z');
    expect(cached(stub.file, 'slow-a', repo)).toEqual({ result: { ok: true, value: STATUS }, at });
    expect(cached(stub.file, 'slow-b', repo)).toEqual({ result: { ok: true, value: STATUS }, at });
    expect(cached(stub.file, 'fast', repo)).toBeUndefined();
    expect(cached(stub.file, 'summary', repo)).toBeUndefined();
    // The page and the two cards ran, each with the repo; describe did not run again.
    expect(
      stub
        .calls()
        .slice(1)
        .map((call) => call.args)
        .sort(),
    ).toEqual(
      [
        ['status', '--view', 'detail-view', '--repo', repo],
        ['status', '--view', 'slow-a', '--repo', repo],
        ['status', '--view', 'slow-b', '--repo', repo],
      ].sort(),
    );
  });

  it('stores a card error and still returns the page result', async () => {
    const { stub, repo, deps } = await pageSetup({
      before: "if (args.includes('slow-a')) { process.stderr.write('boom'); process.exit(2); }",
    });
    await expect(openPage(deps, stub.file, 'detail', repo)).resolves.toEqual({ ok: true, value: STATUS });
    expect(cached(stub.file, 'slow-a', repo)?.result).toEqual({
      ok: false,
      kind: 'EXIT',
      message: 'The plugin exited with code 2.',
      stderr: 'boom',
    });
    expect(cached(stub.file, 'slow-b', repo)?.result).toEqual({ ok: true, value: STATUS });
  });

  it('returns the page error unchanged', async () => {
    const { stub, repo, deps } = await pageSetup({ before: "if (args.includes('detail-view')) process.stdout.write('{');" });
    await expect(openPage(deps, stub.file, 'detail', repo)).resolves.toEqual({
      ok: false,
      kind: 'NOT_JSON',
      message: 'The plugin printed stdout that is not JSON.',
      stderr: '',
    });
  });

  it('returns NEEDS_REVIEW from the runner when the plugin file changed after approval', async () => {
    const { stub, repo, deps } = await pageSetup();
    writeStub(stub.file, { describe: PAGE_DESCRIBE, before: '// changed' });
    await expect(openPage(deps, stub.file, 'detail', repo)).resolves.toMatchObject({ ok: false, kind: 'NEEDS_REVIEW' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('opening a nav.page passes no --repo argument and stores no card result', async () => {
    const { stub, repo, deps } = await pageSetup();
    await expect(openPage(deps, stub.file, 'home')).resolves.toEqual({ ok: true, value: STATUS });
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenLastCalledWith(stub.file, ['status', '--view', 'home-view'], expect.objectContaining({ shell: false }));
    expect(spawnSpy.mock.lastCall?.[1]).not.toContain('--repo');
    expect(cached(stub.file, 'slow-a', repo)).toBeUndefined();
  });

  it.each([
    ['repo.page', 'detail', true],
    ['nav.page', 'home', false],
  ])('turns a runner rejection into a SPAWN result for a %s', async (_case, pageId, withRepo) => {
    const { stub, repo, runPlugin, deps } = await pageSetup();
    runPlugin.mockRejectedValue(new Error('bug'));
    const failed = { ok: false, kind: 'SPAWN', message: 'The plugin call failed: bug', stderr: '' };
    await expect(openPage(deps, stub.file, pageId, withRepo ? repo : undefined)).resolves.toEqual(failed);
    if (withRepo) expect(cached(stub.file, 'slow-a', repo)?.result).toEqual(failed);
  });
});

describe('openPage with input (ADR-0066 clauses 7 and 8, ADR-0067)', () => {
  const WIDE = Array.from({ length: 9 }, (_, index) => `k${index}`);
  const INPUT_DESCRIBE = {
    ...DESCRIBE,
    protocolVersion: 1,
    contributions: [
      { kind: 'repo.card', id: 'card', title: 'Card', view: 'summary' },
      { kind: 'repo.card', id: 'slow', title: 'Slow', view: 'slow', statusOnRefresh: false },
      { kind: 'repo.page', id: 'task', title: 'Task', view: 'task-view', inputs: ['task', 'repo'] },
      { kind: 'repo.page', id: 'wide', title: 'Wide', view: 'wide-view', inputs: WIDE },
      { kind: 'repo.page', id: 'plain', title: 'Plain', view: 'plain-view' },
      { kind: 'nav.page', id: 'all-tasks', title: 'All tasks', view: 'all-view', inputs: ['task'] },
    ],
  };
  const STATUS_V1 = { ...STATUS, protocolVersion: 1 };
  const V0_DESCRIBE = {
    ...DESCRIBE,
    contributions: [...DESCRIBE.contributions, { kind: 'nav.page', id: 'home', title: 'Home', view: 'home-view' }],
  };

  /** A stored, enabled plugin at `version` whose describe has run, and a scan that found one repo. */
  async function inputSetup(version: 0 | 1 = 1) {
    const stub = stubIn(version === 1 ? { describe: INPUT_DESCRIBE, status: STATUS_V1 } : { describe: V0_DESCRIBE });
    const repo = tempDir();
    const record = await approved(stub.file);
    const { runner, store } = runnerFor([version === 1 ? { ...record, protocolVersion: 1 } : record], scanOf(repo));
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toMatchObject({ ok: true });
    spawnSpy.mockClear();
    const runPlugin = vi.spyOn(runner, 'runPlugin');
    const deps: OpenPageDeps = { listPlugins: () => store.state.plugins, runner, scannedRepos: scanOf(repo), statusCache };
    return { stub, repo, store, runner, runPlugin, deps };
  }

  const argvOf = (viewId: string): string[] | undefined =>
    spawnSpy.mock.calls.map((call) => call[1] as string[]).find((argv) => argv[2] === viewId);

  beforeEach(() => {
    statusCache.clear();
  });

  afterEach(() => {
    statusCache.clear();
  });

  it('passes accepted input to a repo.page as --input and its JSON after --repo, and none to the card views', async () => {
    const { stub, repo, runPlugin, deps } = await inputSetup();
    const input = { task: 't-1', repo: 'r' };
    await expect(openPage(deps, stub.file, 'task', repo, input)).resolves.toEqual({ ok: true, value: STATUS_V1 });
    expect(argvOf('task-view')).toEqual(['status', '--view', 'task-view', '--repo', repo, '--input', JSON.stringify(input)]);
    expect(argvOf('slow')).toEqual(['status', '--view', 'slow', '--repo', repo]);
    // The runner gets a copy that main checked, not the object the request held.
    const pageCall = runPlugin.mock.calls.find(([request]) => request.verb === 'status' && request.viewId === 'task-view');
    const sent = (pageCall?.[0] as { input?: unknown }).input;
    expect(sent).toEqual(input);
    expect(sent).not.toBe(input);
  });

  it('passes accepted input to a nav.page with no --repo pair', async () => {
    const { stub, deps } = await inputSetup();
    await expect(openPage(deps, stub.file, 'all-tasks', undefined, { task: 't-1' })).resolves.toEqual({ ok: true, value: STATUS_V1 });
    expect(spawnSpy.mock.calls.map((call) => call[1])).toEqual([['status', '--view', 'all-view', '--input', '{"task":"t-1"}']]);
  });

  it('accepts an input object with a null prototype', async () => {
    const { stub, repo, deps } = await inputSetup();
    const input = Object.assign(Object.create(null) as Record<string, string>, { task: 't-1' });
    await expect(openPage(deps, stub.file, 'task', repo, input)).resolves.toMatchObject({ ok: true });
    expect(argvOf('task-view')).toEqual(['status', '--view', 'task-view', '--repo', repo, '--input', '{"task":"t-1"}']);
  });

  it.each([
    ['no input', undefined],
    ['an empty input object', {}],
  ])('passes no --input element for %s', async (_case, input) => {
    const { stub, repo, runPlugin, deps } = await inputSetup();
    await expect(openPage(deps, stub.file, 'task', repo, input)).resolves.toEqual({ ok: true, value: STATUS_V1 });
    await expect(openPage(deps, stub.file, 'all-tasks', undefined, input)).resolves.toEqual({ ok: true, value: STATUS_V1 });
    expect(argvOf('task-view')).toEqual(['status', '--view', 'task-view', '--repo', repo]);
    expect(argvOf('all-view')).toEqual(['status', '--view', 'all-view']);
    expect(runPlugin.mock.calls.every(([request]) => !('input' in request))).toBe(true);
  });

  it('opens a page with only some of its declared keys, and returns the plugin output with nothing added', async () => {
    const { stub, repo, deps } = await inputSetup();
    await expect(openPage(deps, stub.file, 'task', repo, { task: 't-1' })).resolves.toEqual({ ok: true, value: STATUS_V1 });
    expect(argvOf('task-view')).toEqual(['status', '--view', 'task-view', '--repo', repo, '--input', '{"task":"t-1"}']);
  });

  class Boxed {
    task = 't-1';
  }

  it.each([
    ['a string', 'task', 'task=t-1'],
    ['null', 'task', null],
    ['a number', 'task', 5],
    ['an array', 'task', ['t-1']],
    ['an object with a class prototype', 'task', new Boxed()],
    ['a non-string value', 'task', { task: 1 }],
    ['an undeclared key', 'task', { task: 't-1', env: 'prod' }],
    ['a key outside the id pattern', 'task', { 'Bad key': 't-1' }],
    ['a key on a page that declares no inputs', 'plain', { task: 't-1' }],
    ['a 201-character value', 'task', { task: 'x'.repeat(201) }],
    ['9 declared keys', 'wide', Object.fromEntries(WIDE.map((key) => [key, 'v']))],
  ])('returns STALE and spawns nothing for input that is %s', async (_case, pageId, input) => {
    const { stub, repo, runPlugin, deps } = await inputSetup();
    await expect(openPage(deps, stub.file, pageId, repo, input)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(statusCache.get({ pluginPath: stub.file, viewId: 'slow', repoRealpath: repo })).toBeUndefined();
  });

  it.each([
    ['a string', 1, 'all-tasks', 'task=t-1'],
    ['null', 1, 'all-tasks', null],
    ['an array', 1, 'all-tasks', ['t-1']],
    ['a non-string value', 1, 'all-tasks', { task: 1 }],
    ['an undeclared key', 1, 'all-tasks', { task: 't-1', env: 'prod' }],
    ['a 201-character value', 1, 'all-tasks', { task: 'x'.repeat(201) }],
    ['non-empty input to a version 0 plugin', 0, 'home', { task: 't-1' }],
  ] as const)('returns STALE and spawns nothing for nav.page input that is %s', async (_case, version, pageId, input) => {
    const { stub, runPlugin, deps } = await inputSetup(version);
    await expect(openPage(deps, stub.file, pageId, undefined, input)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a declared key on a version 1 plugin', 1, 'all-tasks', { task: 't-1' }, ['status', '--view', 'all-view', '--input', '{"task":"t-1"}']],
    ['a 200-character value', 1, 'all-tasks', { task: 'x'.repeat(200) }, ['status', '--view', 'all-view', '--input', JSON.stringify({ task: 'x'.repeat(200) })]],
    ['an empty input to a version 0 plugin', 0, 'home', {}, ['status', '--view', 'home-view']],
  ] as const)('still opens a nav.page with %s', async (_case, version, pageId, input, argv) => {
    const { stub, deps } = await inputSetup(version);
    await expect(openPage(deps, stub.file, pageId, undefined, input)).resolves.toMatchObject({ ok: true });
    expect(spawnSpy.mock.calls.map((call) => call[1])).toEqual([argv]);
  });

  it('accepts a 200-character value and 8 declared keys, the most the schema allows', async () => {
    const { stub, repo, deps } = await inputSetup();
    await expect(openPage(deps, stub.file, 'task', repo, { task: 'x'.repeat(200) })).resolves.toMatchObject({ ok: true });
    const eight = Object.fromEntries(WIDE.slice(0, 8).map((key) => [key, 'v']));
    await expect(openPage(deps, stub.file, 'wide', repo, eight)).resolves.toMatchObject({ ok: true });
    expect(argvOf('wide-view')).toEqual(['status', '--view', 'wide-view', '--repo', repo, '--input', JSON.stringify(eight)]);
  });

  it('returns STALE and spawns nothing when the plugin, page or repo no longer matches', async () => {
    const { stub, repo, store, runner, runPlugin, deps } = await inputSetup();
    const input = { task: 't-1' };
    // The page id is no longer declared.
    await expect(openPage(deps, stub.file, 'gone', repo, input)).resolves.toMatchObject({ kind: 'STALE' });
    // The repo left the latest scan.
    const later = scanOf();
    await expect(openPage({ ...deps, scannedRepos: later }, stub.file, 'task', repo, input)).resolves.toMatchObject({ kind: 'STALE' });
    // A newer describe no longer declares the key.
    const newer = {
      ...INPUT_DESCRIBE,
      contributions: INPUT_DESCRIBE.contributions.map((c) => (c.id === 'task' ? { ...c, inputs: ['repo'] } : c)),
    };
    const newerRunner: OpenPageDeps['runner'] = { runPlugin: (request) => runner.runPlugin(request), latestDescribe: () => newer };
    await expect(openPage({ ...deps, runner: newerRunner }, stub.file, 'task', repo, input)).resolves.toMatchObject({ kind: 'STALE' });
    // The plugin is no longer stored.
    store.state.plugins = [];
    await expect(openPage(deps, stub.file, 'task', repo, input)).resolves.toMatchObject({ kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns STALE for any non-empty input to a version 0 plugin, and still opens its page with none', async () => {
    const { stub, repo, runPlugin, deps } = await inputSetup(0);
    await expect(openPage(deps, stub.file, 'detail', repo, { task: 't-1' })).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runPlugin).not.toHaveBeenCalled();
    await expect(openPage(deps, stub.file, 'detail', repo, {})).resolves.toEqual({ ok: true, value: STATUS });
    expect(argvOf('detail-view')).toEqual(['status', '--view', 'detail-view', '--repo', repo]);
  });

  it('never passes --input to a version 0 plugin, even when a status call names input', async () => {
    const { stub, repo, runner } = await inputSetup(0);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'detail-view', repoRealpath: repo, input: { task: 't-1' } });
    expect(spawnSpy.mock.calls.map((call) => call[1])).toEqual([['status', '--view', 'detail-view', '--repo', repo]]);
  });

  it('passes no --input to a version 1 plugin for a status call with an empty input', async () => {
    const { stub, repo, runner } = await inputSetup();
    await runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'task-view', repoRealpath: repo, input: {} });
    expect(spawnSpy.mock.calls.map((call) => call[1])).toEqual([['status', '--view', 'task-view', '--repo', repo]]);
  });

  it('passes a value with shell metacharacters unchanged inside the one JSON element, with no shell and no input variable', async () => {
    const { stub, repo, deps } = await inputSetup();
    const hostile = '; rm -rf ~ $(x)';
    await expect(openPage(deps, stub.file, 'task', repo, { task: hostile })).resolves.toMatchObject({ ok: true });
    const argv = argvOf('task-view');
    expect(argv).toEqual(['status', '--view', 'task-view', '--repo', repo, '--input', JSON.stringify({ task: hostile })]);
    // The plugin got the same argv, so no shell split or expanded the value.
    const received = stub.calls().find((call) => call.args[2] === 'task-view')?.args;
    expect(received).toEqual(argv);
    expect(JSON.parse(received![6]!)).toEqual({ task: hostile });
    const options = spawnSpy.mock.calls.find((call) => (call[1] as string[])[2] === 'task-view')?.[2];
    expect(options).toMatchObject({ shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    expect(options?.env).toEqual({ ...process.env, DASHBOARD_PLUGIN_SETTINGS: '{}' });
    expect(Object.values(options?.env ?? {}).some((value) => value?.includes(hostile))).toBe(false);
  });

  it('passes no input from the card view calls that launch, Refresh, approval and job ends make', async () => {
    const { stub, repo, runner, runPlugin } = await inputSetup();
    const send = vi.fn();
    await runCardViewsForPlugin(stub.file, INPUT_DESCRIBE, [{ realpath: repo, topLevelNames: [] }], createPool(1), 1, {
      runner,
      protocolVersion: 1,
      send,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(spawnSpy.mock.calls.map((call) => call[1])).toEqual([['status', '--view', 'summary', '--repo', repo]]);
    expect(runPlugin.mock.calls.every(([request]) => !('input' in request))).toBe(true);
  });
});

describe('protocol versions (ADR-0055 clauses 6 and 11)', () => {
  const DESCRIBE_V1 = { ...DESCRIBE, protocolVersion: 1, actions: [{ id: 'build', label: 'Build', scope: 'repo' }] };
  const STATUS_V1 = { ...STATUS, protocolVersion: 1 };

  beforeEach(() => {
    validateCalls.length = 0;
  });

  it.each([
    ['0, stored as no field', {}, { describe: DESCRIBE, status: STATUS }, 0],
    ['1', { protocolVersion: 1 as const }, { describe: DESCRIBE_V1, status: STATUS_V1 }, 1],
  ])("validates every output against the stored record's version %s", async (_case, stored, outputs, version) => {
    const stub = stubIn(outputs);
    const { runner } = runnerFor([{ ...(await approved(stub.file)), ...stored }]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' })).resolves.toEqual({
      ok: true,
      value: outputs.status,
    });
    expect(validateCalls).toEqual([
      ['describe.schema.json', outputs.describe, version],
      ['status.schema.json', outputs.status, version],
    ]);
  });

  it("checks status against the record's version, not the one status declares", async () => {
    const stub = stubIn({ status: STATUS_V1 });
    const { runner } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' })).resolves.toEqual({
      ok: false,
      kind: 'SCHEMA',
      message: '/protocolVersion must equal 0',
      stderr: '',
    });
    expect(validateCalls.map((call) => call[2])).toEqual([0, 0]);
  });

  it('stores enabled: false, returns NEEDS_REVIEW and spawns nothing more when a version 0 plugin now declares 1', async () => {
    const stub = stubIn({ describe: DESCRIBE_V1, status: STATUS_V1 });
    const { runner, store } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' })).resolves.toEqual({
      ok: false,
      kind: 'NEEDS_REVIEW',
      message: 'The plugin now declares protocol version 1, but you approved it as version 0, so the app disabled the plugin.',
      stderr: '',
    });
    expect(store.updatePlugin).toHaveBeenCalledWith(stub.file, { enabled: false });
    expect(store.state.plugins[0]?.enabled).toBe(false);
    expect(validateCalls).toEqual([]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' })).resolves.toMatchObject({
      kind: 'STALE',
    });
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(stub.calls().map((call) => call.args)).toEqual([['describe']]);
    expect(runner.latestDescribe(stub.file)).toBeNull();
  });

  it.each([
    ['declares 0 for a record approved as 1', DESCRIBE, 'declares protocol version 0, but you approved it as version 1', 1 as const],
    ['declares 2', { ...DESCRIBE, protocolVersion: 2 }, 'declares protocol version 2, but this app supports only versions 0 and 1', undefined],
    ['declares a string', { ...DESCRIBE, protocolVersion: '0' }, 'declares protocol version of type string, but this app supports only versions 0 and 1', undefined],
  ])('returns NEEDS_REVIEW when describe %s', async (_case, describeOut, why, protocolVersion) => {
    const stub = stubIn({ describe: describeOut });
    const record = await approved(stub.file);
    const { runner, store } = runnerFor([protocolVersion === undefined ? record : { ...record, protocolVersion }]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({
      ok: false,
      kind: 'NEEDS_REVIEW',
      message: `The plugin now ${why}, so the app disabled the plugin.`,
      stderr: '',
    });
    expect(store.state.plugins[0]?.enabled).toBe(false);
  });

  it('returns SCHEMA, and keeps the plugin enabled, for a describe that declares no version', async () => {
    const stub = stubIn({ describe: { ...DESCRIBE, protocolVersion: undefined } });
    const { runner, store } = runnerFor([await approved(stub.file)]);
    await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({
      ok: false,
      kind: 'SCHEMA',
      message: '/protocolVersion is required',
      stderr: '',
    });
    expect(store.state.plugins[0]?.enabled).toBe(true);
    expect(validateCalls.map((call) => call[2])).toEqual([0]);
  });

  it('keeps no cached describe once the record is approved at another version with the same hashes', async () => {
    const stub = stubIn();
    const { runner, store } = runnerFor([await approved(stub.file)]);
    await runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(runner.latestDescribe(stub.file)).toEqual(DESCRIBE);
    store.state.plugins = [{ ...store.state.plugins[0]!, protocolVersion: 1 }];
    expect(runner.latestDescribe(stub.file)).toBeNull();
  });

  // ADR-0058 clause 3.
  describe('status run targets', () => {
    const runStatus = (version: number) => ({
      protocolVersion: version,
      primitives: [],
      actions: [{ label: 'Build', target: { run: 'a' } }],
    });
    const statusOf = async (describeOut: unknown, statusOut: unknown, protocolVersion: 0 | 1) => {
      const stub = stubIn({ describe: describeOut, status: statusOut });
      const { runner } = runnerFor([{ ...(await approved(stub.file)), protocolVersion }]);
      return runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' });
    };

    it('returns a version 1 status whose run target names a declared action with repo scope', async () => {
      const describeOut = { ...DESCRIBE_V1, actions: [{ id: 'a', label: 'A', scope: 'repo' }] };
      await expect(statusOf(describeOut, runStatus(1), 1)).resolves.toEqual({ ok: true, value: runStatus(1) });
    });

    it.each([
      ['is undeclared', [{ id: 'b', label: 'B', scope: 'repo' }]],
      ['has scope none', [{ id: 'a', label: 'A', scope: 'none' }]],
    ])('returns SCHEMA for a version 1 run target whose action %s in the latest describe', async (_case, actions) => {
      await expect(statusOf({ ...DESCRIBE_V1, actions }, runStatus(1), 1)).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: '/actions/0/target/run names no action with repo scope in the latest describe',
        stderr: '',
      });
    });

    it('returns SCHEMA from the version 0 schemas for a version 0 status with a run target', async () => {
      await expect(statusOf(DESCRIBE, runStatus(0), 0)).resolves.toMatchObject({ ok: false, kind: 'SCHEMA', message: expect.stringMatching(/^\/actions\/0\/target/) });
      expect(validateCalls.map((call) => call[2])).toEqual([0, 0]);
    });
  });

  // ADR-0061 clauses 2, 4 and 5.
  describe('status schema and target place by contribution kind', () => {
    const PAGES_DESCRIBE = {
      ...DESCRIBE_V1,
      contributions: [
        ...DESCRIBE.contributions,
        { kind: 'nav.page', id: 'overview', title: 'Overview', view: 'overview-view' },
        { kind: 'nav.page', id: 'shared-nav', title: 'Shared', view: 'summary' },
        { kind: 'settings.section', id: 'prefs', title: 'Prefs', view: 'prefs-view' },
      ],
      actions: [
        {
          id: 'build',
          label: 'Build',
          scope: 'repo',
          inputs: [{ id: 'target', label: 'Target', type: 'select', options: ['debug', 'release'] }],
        },
        { id: 'sync-all', label: 'Sync all', scope: 'none' },
      ],
    };
    const openDetail = { label: 'Open', target: { page: 'detail' } };
    const actionsOf = (count: number) => Array.from({ length: count }, () => openDetail);
    const statusWith = (actions: unknown[]) => ({ ...STATUS_V1, actions });
    const statusOf = async (viewId: string, statusOut: unknown, describeOut: unknown = PAGES_DESCRIBE) => {
      const stub = stubIn({ describe: describeOut, status: statusOut });
      const { runner } = runnerFor([{ ...(await approved(stub.file)), protocolVersion: 1 }]);
      return runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId });
    };

    it.each([
      ['repo.page', 'detail-view'],
      ['nav.page', 'overview-view'],
    ])('validates a %s view against page-status.schema.json and returns 8 actions', async (_kind, viewId) => {
      const out = statusWith(actionsOf(8));
      await expect(statusOf(viewId, out)).resolves.toEqual({ ok: true, value: out });
      expect(validateCalls.at(-1)).toEqual(['page-status.schema.json', out, 1]);
    });

    it('returns SCHEMA for 9 actions on a page view', async () => {
      await expect(statusOf('detail-view', statusWith(actionsOf(9)))).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: '/actions must have at most 8 items',
        stderr: '',
      });
    });

    it('validates a repo.card view against status.schema.json and returns SCHEMA for 3 actions', async () => {
      const out = statusWith(actionsOf(3));
      await expect(statusOf('card-only', out, { ...PAGES_DESCRIBE, contributions: [...PAGES_DESCRIBE.contributions, { kind: 'repo.card', id: 'card-2', title: 'C', view: 'card-only' }] })).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: '/actions must have at most 2 items',
        stderr: '',
      });
      expect(validateCalls.at(-1)).toEqual(['status.schema.json', out, 1]);
    });

    it('takes the card schema for a view that backs both a repo.card and a nav.page', async () => {
      await expect(statusOf('summary', statusWith(actionsOf(3)))).resolves.toMatchObject({ ok: false, kind: 'SCHEMA', message: '/actions must have at most 2 items' });
      expect(validateCalls.at(-1)?.[0]).toBe('status.schema.json');
    });

    it('checks the targets of a view that backs both places against each place', async () => {
      // `build` fits the repo.card, but the nav.page needs a no-repo action.
      const out = statusWith([{ label: 'Build', target: { run: 'build' } }]);
      await expect(statusOf('summary', out)).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: '/actions/0/target/run names no action with no-repo scope in the latest describe',
        stderr: '',
      });
    });

    it.each([
      ['repo.page', 'detail-view', 'build', 'sync-all', 'repo'],
      ['nav.page', 'overview-view', 'sync-all', 'build', 'no-repo'],
    ])('checks a %s run target at its place', async (_kind, viewId, fits, misfits, scope) => {
      const good = statusWith([{ label: 'Go', target: { run: fits } }]);
      await expect(statusOf(viewId, good)).resolves.toEqual({ ok: true, value: good });
      await expect(statusOf(viewId, statusWith([{ label: 'Go', target: { run: misfits } }]))).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: `/actions/0/target/run names no action with ${scope} scope in the latest describe`,
        stderr: '',
      });
    });

    it.each([
      ['a misfit run target', 'detail-view', [{ label: 'Go', target: { run: 'sync-all' } }]],
      ['actions on a view that backs no card or page', 'prefs-view', [openDetail]],
    ])('keeps the plugin stderr on the SCHEMA failure for %s', async (_case, viewId, actions) => {
      const stub = stubIn({ describe: PAGES_DESCRIBE, status: statusWith(actions), before: "process.stderr.write('why');" });
      const { runner } = runnerFor([{ ...(await approved(stub.file)), protocolVersion: 1 }]);
      await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId })).resolves.toMatchObject({
        ok: false,
        kind: 'SCHEMA',
        stderr: 'why',
      });
    });

    it('returns a preset input that fits its fields', async () => {
      const out = statusWith([{ label: 'Release', target: { run: 'build', input: { target: 'release' } } }]);
      await expect(statusOf('detail-view', out)).resolves.toEqual({ ok: true, value: out });
    });

    it('returns SCHEMA and no value for a preset input that holds an undeclared field', async () => {
      const out = statusWith([openDetail, { label: 'Release', target: { run: 'build', input: { target: 'release', env: 'prod' } } }]);
      const result = await statusOf('detail-view', out);
      expect(result).toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: '/actions/1/target: input "env" is not a field of action "build"',
        stderr: '',
      });
      expect(result).not.toHaveProperty('value');
    });

    it('returns SCHEMA for actions on a view that backs no card or page, and passes one with none', async () => {
      await expect(statusOf('prefs-view', statusWith([openDetail]))).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: '/actions: the view backs no repo.card, repo.page or nav.page, so it can have no actions',
        stderr: '',
      });
      expect(validateCalls.at(-1)?.[0]).toBe('status.schema.json');
      await expect(statusOf('prefs-view', STATUS_V1)).resolves.toEqual({ ok: true, value: STATUS_V1 });
    });

    it('validates a version 0 page view against the version 0 status schema', async () => {
      const stub = stubIn({ status: { ...STATUS, actions: actionsOf(3) } });
      const { runner } = runnerFor([await approved(stub.file)]);
      await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'detail-view' })).resolves.toMatchObject({
        ok: false,
        kind: 'SCHEMA',
        message: '/actions must have at most 2 items',
      });
      expect(validateCalls.at(-1)?.[0]).toBe('status.schema.json');
      expect(validateCalls.at(-1)?.[2]).toBe(0);
    });

    it.each([
      ['returns a declared page action', 'detail', true],
      ['returns SCHEMA for an undeclared page action', 'nowhere', false],
    ])('%s on a version 0 view that backs no card or page', async (_case, page, ok) => {
      const describe = { ...DESCRIBE, contributions: [...DESCRIBE.contributions, { kind: 'settings.section', id: 'prefs', title: 'Prefs', view: 'prefs-view' }] };
      const out = { ...STATUS, actions: [{ label: 'Open', target: { page } }] };
      const stub = stubIn({ describe, status: out });
      const { runner } = runnerFor([await approved(stub.file)]);
      await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'prefs-view' })).resolves.toEqual(
        ok
          ? { ok: true, value: out }
          : { ok: false, kind: 'SCHEMA', message: '/actions/0/target/page names no repo.page or nav.page in the latest describe', stderr: '' },
      );
    });

    // ADR-0068 clauses 1 and 2.
    describe('list item targets', () => {
      const listOf = (...items: unknown[]) => ({ type: 'list', groups: [{ items }] });
      const withRows = (...items: unknown[]) => ({ ...STATUS_V1, primitives: [...STATUS_V1.primitives, listOf(...items)] });
      const rowsAt = (index: number) => `/primitives/${STATUS_V1.primitives.length}/groups/0/items/${index}/target`;

      it.each([
        ['repo.page', 'detail-view', [{ page: 'detail' }, { run: 'build' }, { run: 'build', input: { target: 'release' } }]],
        ['nav.page', 'overview-view', [{ page: 'detail' }, { run: 'sync-all' }]],
      ])('returns a %s status whose list rows hold backed targets', async (_kind, viewId, targets) => {
        const out = withRows({ title: 'Plain' }, ...targets.map((target) => ({ title: 'Row', target })));
        await expect(statusOf(viewId, out)).resolves.toEqual({ ok: true, value: out });
      });

      it.each([
        ['an undeclared action', 'detail-view', { run: 'deploy' }, 'run "deploy" names no declared action'],
        ['an action of the other scope', 'detail-view', { run: 'sync-all' }, 'run "sync-all" has scope "none", but this place needs "repo"'],
        ['a repo action on a nav.page', 'overview-view', { run: 'build' }, 'run "build" has scope "repo", but this place needs "none"'],
        ['a preset input outside the options', 'detail-view', { run: 'build', input: { target: 'fast' } }, 'input "target" must be one of ["debug","release"]'],
        ['page input the page does not declare', 'detail-view', { page: 'detail', input: { task: 't-1' } }, 'input "task" is not an input of page "detail"'],
        ['an undeclared page', 'detail-view', { page: 'nowhere' }, 'page "nowhere" names no repo.page or nav.page contribution'],
      ])('returns SCHEMA and no value for a list row with %s', async (_case, viewId, target, problem) => {
        const out = withRows({ title: 'Fine', target: { page: 'detail' } }, { title: 'Row', target });
        const result = await statusOf(viewId, out);
        expect(result).toEqual({ ok: false, kind: 'SCHEMA', message: `${rowsAt(1)}: ${problem}`, stderr: '' });
        expect(result).not.toHaveProperty('value');
      });

      it('refuses a list row target on a view that backs a repo.card, from the card schema', async () => {
        const out = withRows({ title: 'Row', target: { page: 'detail' } });
        await expect(statusOf('summary', out)).resolves.toEqual({
          ok: false,
          kind: 'SCHEMA',
          message: `/primitives/${STATUS_V1.primitives.length} must match exactly one oneOf schema, matched 0`,
          stderr: '',
        });
        expect(validateCalls.at(-1)?.[0]).toBe('status.schema.json');
      });
    });
  });

  // ADR-0061 clause 6.
  describe('describe checks beyond the schema', () => {
    const BAD_DEFAULT = {
      ...DESCRIBE_V1,
      actions: [
        {
          id: 'build',
          label: 'Build',
          scope: 'repo',
          inputs: [{ id: 'target', label: 'Target', type: 'select', options: ['debug', 'release'], default: 'fast' }],
        },
      ],
    };
    const message = '/actions/0/inputs/0/default: "fast" is not one of ["debug","release"]';

    it('returns SCHEMA for a describe whose select default is not one of its options, and keeps no describe', async () => {
      const stub = stubIn({ describe: BAD_DEFAULT });
      const { runner } = runnerFor([{ ...(await approved(stub.file)), protocolVersion: 1 }]);
      await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({ ok: false, kind: 'SCHEMA', message, stderr: '' });
      expect(runner.latestDescribe(stub.file)).toBeNull();
      // A status call runs describe first, gets the same failure and runs no status.
      await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'status', viewId: 'summary' })).resolves.toMatchObject({ kind: 'SCHEMA', message });
      expect(stub.calls().map((call) => call.args)).toEqual([['describe'], ['describe']]);
    });

    it('returns SCHEMA from describeForReview for the same describe', async () => {
      const stub = stubIn({ describe: BAD_DEFAULT });
      await expect(describeForReview(stub.file, 'declared')).resolves.toEqual({ ok: false, kind: 'SCHEMA', message, stderr: '' });
    });

    it('returns a describe whose select default is one of its options', async () => {
      const good = { ...BAD_DEFAULT, actions: [{ ...BAD_DEFAULT.actions[0]!, inputs: [{ ...BAD_DEFAULT.actions[0]!.inputs[0]!, default: 'release' }] }] };
      const stub = stubIn({ describe: good });
      const { runner } = runnerFor([{ ...(await approved(stub.file)), protocolVersion: 1 }]);
      await expect(runner.runPlugin({ pluginPath: stub.file, verb: 'describe' })).resolves.toEqual({ ok: true, value: good });
    });
  });

  describe('describeForReview', () => {
    it.each([
      ['0', DESCRIBE, 0],
      ['1', DESCRIBE_V1, 1],
    ])("with 'declared', validates a describe that declares %s against that version", async (_case, describeOut, version) => {
      const stub = stubIn({ describe: describeOut });
      await expect(describeForReview(stub.file, 'declared')).resolves.toEqual({ ok: true, value: describeOut });
      expect(validateCalls).toEqual([['describe.schema.json', describeOut, version]]);
    });

    it("with 'declared', returns REFUSED for a version that version.json doesn't list, without validating", async () => {
      const stub = stubIn({ describe: { ...DESCRIBE, protocolVersion: 2 }, before: "process.stderr.write('v2');" });
      await expect(describeForReview(stub.file, 'declared')).resolves.toEqual({
        ok: false,
        kind: 'REFUSED',
        message: 'The plugin declares protocol version 2, but this app supports only versions 0 and 1.',
        stderr: 'v2',
      });
      expect(validateCalls).toEqual([]);
    });

    it("with 'declared', returns SCHEMA for a describe that declares no version", async () => {
      const stub = stubIn({ describe: [] });
      await expect(describeForReview(stub.file, 'declared')).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: '/protocolVersion must be one of [0,1]',
        stderr: '',
      });
    });

    it("with 'declared', returns a failed run unchanged", async () => {
      const stub = stubIn({ describe: 'nope' });
      await expect(describeForReview(stub.file, 'declared')).resolves.toMatchObject({ ok: false, kind: 'NOT_JSON' });
    });

    it('with a version, validates against that version only', async () => {
      const stub = stubIn({ describe: DESCRIBE_V1 });
      await expect(describeForReview(stub.file, 1)).resolves.toEqual({ ok: true, value: DESCRIBE_V1 });
      await expect(describeForReview(stub.file, 0)).resolves.toMatchObject({ ok: false, kind: 'SCHEMA' });
      expect(validateCalls.map((call) => call[2])).toEqual([1, 0]);
    });

    it('returns SCHEMA, not a value, for a version the validator has no schemas for', async () => {
      const stub = stubIn();
      await expect(describeForReview(stub.file, 2 as never)).resolves.toEqual({
        ok: false,
        kind: 'SCHEMA',
        message: 'unsupported protocol version',
        stderr: '',
      });
    });
  });
});

describe('runJobCall (ADR-0057 clauses 1 and 17)', () => {
  const JOB = 'job-1';
  const EVENT = { seq: 1, time: '2026-12-06T10:00:00Z', jobId: JOB, kind: 'log', line: 'hello' };
  const DONE = { seq: 2, time: '2026-12-06T10:00:01Z', jobId: JOB, kind: 'done', outcome: 'done', summary: 'ok' };
  const HOSTILE = 'a b; rm -rf ~ "--repo" \n x';

  /** The output each job verb prints when the test doesn't say. */
  const OUTPUTS: Record<JobCall['verb'], string> = {
    run: JSON.stringify({ protocolVersion: 1, jobId: JOB }),
    events: `${JSON.stringify(EVENT)}\n`,
    cancel: JSON.stringify({ protocolVersion: 1, state: 'cancelling' }),
    answer: JSON.stringify({ protocolVersion: 1 }),
    message: JSON.stringify({ protocolVersion: 1 }),
  };

  // The stub prints `status` for any verb but `describe`, so `status` holds the job output.
  const jobStub = (output: string | null = null, before = ''): Stub => stubIn({ before, status: output ?? '' });

  /** A stub that prints, for each verb, the matching entry of OUTPUTS. */
  const verbStub = (): Stub =>
    stubIn({
      before: `const outputs = ${JSON.stringify(OUTPUTS)}; process.stdout.write(outputs[args[0]] ?? ''); process.exit(0);`,
    });

  const v1 = async (file: string): Promise<PluginRecord> => ({ ...(await approved(file)), protocolVersion: 1 });

  const contextFor = (store = fakeStore([]), describe: JobCallContext['describe'] = null): JobCallContext => ({ store, describe });

  const CALLS: [string, JobCall, string[]][] = [
    ['run with no repo or input', { verb: 'run', actionId: 'build' }, ['run', 'build']],
    [
      'run with a repo and input',
      { verb: 'run', actionId: 'build', repoRealpath: '/repos/my repo', input: { branch: 'main', force: true } },
      ['run', 'build', '--repo', '/repos/my repo', '--input', '{"branch":"main","force":true}'],
    ],
    ['events', { verb: 'events', jobId: JOB, after: 0 }, ['events', '--job', JOB, '--after', '0']],
    ['cancel', { verb: 'cancel', jobId: JOB }, ['cancel', '--job', JOB]],
    [
      'answer with notes',
      { verb: 'answer', jobId: JOB, decisionId: 'd1', choice: 'yes', notes: 'looks fine' },
      ['answer', '--job', JOB, '--decision', 'd1', '--choice', 'yes', '--notes', 'looks fine'],
    ],
    [
      'answer with empty notes',
      { verb: 'answer', jobId: JOB, decisionId: 'd1', choice: 'yes', notes: '' },
      ['answer', '--job', JOB, '--decision', 'd1', '--choice', 'yes'],
    ],
    ['message', { verb: 'message', jobId: JOB, text: 'thanks' }, ['message', '--thread', JOB, '--text', 'thanks']],
  ];

  beforeEach(() => {
    validateCalls.length = 0;
  });

  it.each(CALLS)('spawns %s with the SPEC argv and shell: false', async (_case, call, argv) => {
    const stub = verbStub();
    const result = await runJobCall(await v1(stub.file), call, contextFor());
    expect(result.ok).toBe(true);
    expect(spawnSpy).toHaveBeenCalledExactlyOnceWith(stub.file, argv, expect.objectContaining({ shell: false }));
    expect(stub.calls().map((entry) => entry.args)).toEqual([argv]);
  });

  it.each([
    [
      'run action id and repo path',
      { verb: 'run', actionId: HOSTILE, repoRealpath: `/${HOSTILE}` },
      ['run', HOSTILE, '--repo', `/${HOSTILE}`],
    ],
    [
      'answer decision, choice and notes',
      { verb: 'answer', jobId: JOB, decisionId: HOSTILE, choice: HOSTILE, notes: HOSTILE },
      ['answer', '--job', JOB, '--decision', HOSTILE, '--choice', HOSTILE, '--notes', HOSTILE],
    ],
    ['message text', { verb: 'message', jobId: JOB, text: HOSTILE }, ['message', '--thread', JOB, '--text', HOSTILE]],
  ] satisfies [string, JobCall, string[]][])('passes hostile %s each as one argv element', async (_case, call, argv) => {
    const stub = verbStub();
    await expect(runJobCall(await v1(stub.file), call, contextFor())).resolves.toMatchObject({ ok: true });
    expect(spawnSpy).toHaveBeenCalledExactlyOnceWith(stub.file, argv, expect.objectContaining({ shell: false }));
    expect(stub.calls().map((entry) => entry.args)).toEqual([argv]);
  });

  // Ids that start with a dash could read as options to the plugin's parser.
  // Free text may start with one, and ordinary ids still pass.
  it.each([
    ['a run action id of --repo', { verb: 'run', actionId: '--repo' }, null],
    ['a run action id of -x', { verb: 'run', actionId: '-x' }, null],
    ['an answer decision id of --choice', { verb: 'answer', jobId: JOB, decisionId: '--choice', choice: 'yes' }, null],
    ['an empty answer decision id', { verb: 'answer', jobId: JOB, decisionId: '', choice: 'yes' }, null],
    ['an answer choice of -n', { verb: 'answer', jobId: JOB, decisionId: 'd1', choice: '-n' }, null],
    ['an empty answer choice', { verb: 'answer', jobId: JOB, decisionId: 'd1', choice: '' }, null],
    ['a run action id with an inner dash', { verb: 'run', actionId: 'build-all' }, ['run', 'build-all']],
    [
      'answer ids with inner dashes',
      { verb: 'answer', jobId: JOB, decisionId: 'pick-one', choice: 'keep-both' },
      ['answer', '--job', JOB, '--decision', 'pick-one', '--choice', 'keep-both'],
    ],
    [
      'notes that start with a dash',
      { verb: 'answer', jobId: JOB, decisionId: 'd1', choice: 'yes', notes: '- see log' },
      ['answer', '--job', JOB, '--decision', 'd1', '--choice', 'yes', '--notes', '- see log'],
    ],
    [
      'a reply that starts with a dash',
      { verb: 'message', jobId: JOB, text: '--force please' },
      ['message', '--thread', JOB, '--text', '--force please'],
    ],
  ] satisfies [string, JobCall, string[] | null][])('checks %s for a leading dash', async (_case, call, argv) => {
    const stub = verbStub();
    const result = await runJobCall(await v1(stub.file), call, contextFor());
    if (argv === null) {
      expect(result).toMatchObject({ ok: false, kind: 'STALE', stderr: '' });
      expect(spawnSpy).not.toHaveBeenCalled();
    } else {
      expect(result.ok).toBe(true);
      expect(stub.calls().map((entry) => entry.args)).toEqual([argv]);
    }
  });

  it('passes hostile input values inside the one --input element', async () => {
    const stub = verbStub();
    const input = { note: HOSTILE, other: '--repo' };
    await runJobCall(await v1(stub.file), { verb: 'run', actionId: 'build', input }, contextFor());
    expect(stub.calls()[0]?.args).toEqual(['run', 'build', '--input', JSON.stringify(input)]);
  });

  it.each([
    ['run', { verb: 'run', actionId: 'build' }],
    ['events', { verb: 'events', jobId: JOB, after: 0 }],
    ['cancel', { verb: 'cancel', jobId: JOB }],
    ['answer', { verb: 'answer', jobId: JOB, decisionId: 'd1', choice: 'yes' }],
    ['message', { verb: 'message', jobId: JOB, text: 'thanks' }],
  ] satisfies [string, JobCall][])(
    'returns an error and spawns nothing for %s to a version 0 plugin (ADR-0055 clause 7)',
    async (_case, call) => {
      const stub = verbStub();
      // A version 0 record is stored with no protocolVersion field.
      const result = await runJobCall(await approved(stub.file), call, contextFor());
      expect(result).toEqual({
        ok: false,
        kind: 'STALE',
        message: 'The plugin was approved for protocol version 0, which has no job verbs.',
        stderr: '',
      });
      expect(spawnSpy).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['is disabled', { enabled: false }],
    ['has no approved hashes', { approvedHashes: null }],
  ])('returns STALE and spawns nothing for a plugin that %s', async (_case, patch) => {
    const stub = verbStub();
    const record = { ...(await v1(stub.file)), ...patch };
    await expect(runJobCall(record, { verb: 'cancel', jobId: JOB }, contextFor())).resolves.toEqual({
      ok: false,
      kind: 'STALE',
      message: 'The plugin is not enabled.',
      stderr: '',
    });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['an events job id outside the run pattern', { verb: 'events', jobId: '../x', after: 0 }],
    ['a cancel job id that starts with a dash', { verb: 'cancel', jobId: '--repo' }],
    ['an answer job id that is not a string', { verb: 'answer', jobId: 7, decisionId: 'd', choice: 'c' }],
    ['a message job id of 65 characters', { verb: 'message', jobId: 'a'.repeat(65), text: 'hi' }],
    ['a negative after', { verb: 'events', jobId: JOB, after: -1 }],
    ['a fractional after', { verb: 'events', jobId: JOB, after: 1.5 }],
    ['an empty action id', { verb: 'run', actionId: '' }],
    ['a relative repo path', { verb: 'run', actionId: 'build', repoRealpath: 'repos/a' }],
    ['an array input', { verb: 'run', actionId: 'build', input: [] }],
    ['a null input', { verb: 'run', actionId: 'build', input: null }],
    ['an answer with no choice', { verb: 'answer', jobId: JOB, decisionId: 'd' }],
    ['an answer with no decision', { verb: 'answer', jobId: JOB, choice: 'c' }],
    ['notes that are not text', { verb: 'answer', jobId: JOB, decisionId: 'd', choice: 'c', notes: 1 }],
    ['a reply that is not text', { verb: 'message', jobId: JOB }],
    ['an unknown verb', { verb: 'status', jobId: JOB }],
  ])('returns STALE and spawns nothing for %s', async (_case, call) => {
    const stub = verbStub();
    const result = await runJobCall(await v1(stub.file), call as unknown as JobCall, contextFor());
    expect(result).toMatchObject({ ok: false, kind: 'STALE', stderr: '' });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('accepts a job id of 64 characters, the longest the pattern allows', async () => {
    const stub = verbStub();
    await runJobCall(await v1(stub.file), { verb: 'cancel', jobId: 'a'.repeat(64) }, contextFor());
    expect(stub.calls()[0]?.args).toEqual(['cancel', '--job', 'a'.repeat(64)]);
  });

  it('stores enabled: false, returns NEEDS_REVIEW and spawns nothing when the command changed after approval', async () => {
    const stub = verbStub();
    const record = await v1(stub.file);
    writeStub(stub.file, { status: 'changed' });
    const store = fakeStore([record]);
    await expect(runJobCall(record, { verb: 'events', jobId: JOB, after: 0 }, contextFor(store))).resolves.toEqual({
      ok: false,
      kind: 'NEEDS_REVIEW',
      message: 'A plugin file is missing or changed since approval, so the app disabled the plugin.',
      stderr: '',
    });
    expect(store.updatePlugin).toHaveBeenCalledExactlyOnceWith(stub.file, { enabled: false });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('returns NEEDS_REVIEW and spawns nothing when the command file is missing', async () => {
    const stub = verbStub();
    const record = await v1(stub.file);
    rmSync(stub.file);
    const store = fakeStore([record]);
    await expect(runJobCall(record, { verb: 'cancel', jobId: JOB }, contextFor(store))).resolves.toMatchObject({
      kind: 'NEEDS_REVIEW',
    });
    expect(store.updatePlugin).toHaveBeenCalledExactlyOnceWith(stub.file, { enabled: false });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('kills only its own child with SIGKILL at PLUGIN_TIMEOUT_MS and returns TIMEOUT', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const kill = vi.spyOn(process, 'kill');
    const stub = jobStub(null, `${holdPipes} ${hangForever}`);
    const record = await v1(stub.file);
    const childKills = await spyOnNextChildKill();
    let done = false;
    const result = runJobCall(record, { verb: 'run', actionId: 'build' }, contextFor()).finally(() => {
      done = true;
    });
    await until(() => stub.calls().length === 1);
    const { pid } = stub.calls()[0]!;
    await vi.advanceTimersByTimeAsync(PLUGIN_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ ok: false, kind: 'TIMEOUT' });
    expect(childKills).toHaveLength(1);
    expect(childKills[0]).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    expectPipesDestroyed(childKills[0]!);
    // Read before `isAlive`, which probes the pid with process.kill itself.
    expect(kill).not.toHaveBeenCalled();
    await until(() => !isAlive(pid));
  });

  it('kills its own child and returns OUTPUT_CAP when the output passes PLUGIN_OUTPUT_CAP_BYTES', async () => {
    const stub = jobStub(null, `process.stdout.write('x'.repeat(${PLUGIN_OUTPUT_CAP_BYTES + 1})); ${hangForever}`);
    const childKills = await spyOnNextChildKill();
    const result = await runJobCall(await v1(stub.file), { verb: 'events', jobId: JOB, after: 0 }, contextFor());
    expect(result).toMatchObject({ ok: false, kind: 'OUTPUT_CAP' });
    expect(childKills[0]).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  });

  it('returns the run output, checked against the version 1 run schema only', async () => {
    const stub = verbStub();
    await expect(runJobCall(await v1(stub.file), { verb: 'run', actionId: 'build' }, contextFor())).resolves.toEqual({
      ok: true,
      value: { protocolVersion: 1, jobId: JOB },
    });
    expect(validateCalls).toEqual([['run.schema.json', { protocolVersion: 1, jobId: JOB }, 1]]);
  });

  it.each([
    ['a path', '../etc'],
    ['a leading dash', '-x'],
    ['a space', 'job 1'],
  ])('returns SCHEMA, with no job id, for a run output whose jobId holds %s', async (_case, jobId) => {
    const stub = jobStub(JSON.stringify({ protocolVersion: 1, jobId }));
    const result = await runJobCall(await v1(stub.file), { verb: 'run', actionId: 'build' }, contextFor());
    expect(result).toEqual({ ok: false, kind: 'SCHEMA', message: expect.stringMatching(/^\/jobId /), stderr: '' });
  });

  it('returns NOT_JSON for a run output that is not JSON', async () => {
    const stub = jobStub('job-1');
    const result = await runJobCall(await v1(stub.file), { verb: 'run', actionId: 'build' }, contextFor());
    expect(result).toMatchObject({ ok: false, kind: 'NOT_JSON' });
  });

  it('returns EXIT with stderr for a job call that exits non-zero', async () => {
    const stub = jobStub(null, "process.stderr.write('nope'); process.exit(3);");
    const result = await runJobCall(await v1(stub.file), { verb: 'cancel', jobId: JOB }, contextFor());
    expect(result).toEqual({ ok: false, kind: 'EXIT', message: 'The plugin exited with code 3.', stderr: 'nope' });
  });

  it.each([
    ['cancel', { verb: 'cancel', jobId: JOB } as const, { protocolVersion: 1, state: 'running' }],
    ['answer', { verb: 'answer', jobId: JOB, decisionId: 'd', choice: 'c' } as const, { protocolVersion: 1, extra: true }],
    ['message', { verb: 'message', jobId: JOB, text: 'hi' } as const, { protocolVersion: 0 }],
  ])('returns SCHEMA for a %s output that breaks its version 1 schema', async (verb, call, output) => {
    const stub = jobStub(JSON.stringify(output));
    const result = await runJobCall(await v1(stub.file), call, contextFor());
    expect(result).toMatchObject({ ok: false, kind: 'SCHEMA' });
    expect(validateCalls.at(-1)).toEqual([`${verb}.schema.json`, output, 1]);
  });

  it('returns every events line in order, skipping blank lines', async () => {
    const stub = jobStub(`\n${JSON.stringify(EVENT)}\n  \n${JSON.stringify(DONE)}\n`);
    await expect(runJobCall(await v1(stub.file), { verb: 'events', jobId: JOB, after: 0 }, contextFor())).resolves.toEqual({
      ok: true,
      value: [EVENT, DONE],
    });
    expect(validateCalls.filter((call) => call[0] === 'events.schema.json')).toEqual([
      ['events.schema.json', EVENT, 1],
      ['events.schema.json', DONE, 1],
    ]);
  });

  it('returns no events, and no error, for empty events output', async () => {
    const stub = jobStub('');
    await expect(runJobCall(await v1(stub.file), { verb: 'events', jobId: JOB, after: 3 }, contextFor())).resolves.toEqual({
      ok: true,
      value: [],
    });
  });

  it('returns SCHEMA and no events when one events line among valid ones breaks the schema', async () => {
    const bad = { ...EVENT, seq: 2, kind: 'log', line: 'two\nlines' };
    const stub = jobStub([EVENT, bad, DONE].map((event) => JSON.stringify(event)).join('\n'));
    const result = await runJobCall(await v1(stub.file), { verb: 'events', jobId: JOB, after: 0 }, contextFor());
    expect(result).toEqual({ ok: false, kind: 'SCHEMA', message: expect.stringMatching(/^Line 2: \/line /), stderr: '' });
    expect(result).not.toHaveProperty('value');
  });

  it('returns NOT_JSON and no events when one events line is not JSON', async () => {
    const stub = jobStub(`${JSON.stringify(EVENT)}\nnot json\n`);
    const result = await runJobCall(await v1(stub.file), { verb: 'events', jobId: JOB, after: 0 }, contextFor());
    expect(result).toEqual({
      ok: false,
      kind: 'NOT_JSON',
      message: "Line 2 of the plugin's events output is not JSON.",
      stderr: '',
    });
  });

  it('sends the settings values that the given describe declares', async () => {
    const stub = verbStub();
    const record = { ...(await v1(stub.file)), settings: { token: 'x', dropped: 'y' } };
    const describe = {
      ...DESCRIBE,
      contributions: [{ kind: 'settings.section', id: 'prefs', title: 'Prefs' }],
      settingsFields: [{ id: 'token', label: 'Token', type: 'text' as const }],
    };
    await runJobCall(record, { verb: 'cancel', jobId: JOB }, contextFor(fakeStore([]), describe));
    expect(spawnSpy.mock.lastCall?.[2]?.env).toMatchObject({ DASHBOARD_PLUGIN_SETTINGS: '{"token":"x"}' });
  });
});
