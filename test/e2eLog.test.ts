import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { E2E_GIT_LOG, E2E_SPAWN_LOG, e2eLogger, isPackagedElectron, recordSpawn } from '../src/main/e2eLog';
import { runGit, type Spawner } from '../src/main/git/runGit';
import { hashPluginFiles } from '../src/main/plugins/pluginHash';
import { createScanPlugins } from '../src/main/plugins/pluginIpc';
import { __resetShellEnvForTests } from '../src/main/plugins/shellEnv';
import { createScannedRepos } from '../src/main/scannedRepos';
import type { PluginRecord, PluginResult, Settings } from '../src/shared/types';

// `pluginIpc.ts` imports `openPluginLink.ts`, which imports Electron.
vi.mock('electron', () => ({}));

let dir = '';

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-e2elog-')));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const readLines = (file: string): unknown[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);

describe('e2eLogger', () => {
  it.each([undefined, ''])('is off when the file is %j', (file) => {
    expect(e2eLogger(file)).toBeUndefined();
  });

  it('is off in a packaged app even when the file is set', () => {
    expect(e2eLogger(path.join(dir, 'log.jsonl'), true)).toBeUndefined();
  });

  it('defaults to on outside a packaged app', () => {
    expect(isPackagedElectron()).toBe(false);
    expect(e2eLogger(path.join(dir, 'log.jsonl'))).toBeTypeOf('function');
  });

  it.each([
    { runtime: { versions: { electron: '45.2.3' } }, packaged: true },
    { runtime: { versions: { electron: '45.2.3' }, defaultApp: false }, packaged: true },
    { runtime: { versions: { electron: '45.2.3' }, defaultApp: true }, packaged: false },
    { runtime: { versions: {} }, packaged: false },
    { runtime: { versions: {}, defaultApp: true }, packaged: false },
  ])('isPackagedElectron($runtime) is $packaged', ({ runtime, packaged }) => {
    expect(isPackagedElectron(runtime)).toBe(packaged);
  });

  it('appends one JSON line per record', () => {
    const file = path.join(dir, 'log.jsonl');
    const log = e2eLogger(file)!;
    log({ a: 1 });
    log({ b: 'two' });
    expect(readLines(file)).toEqual([{ a: 1 }, { b: 'two' }]);
  });

  it('reports a write failure instead of throwing', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const log = e2eLogger(path.join(dir, 'missing-dir', 'log.jsonl'))!;
      expect(() => log({ a: 1 })).not.toThrow();
      expect(error).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });
});

describe('runGit with E2E_GIT_LOG set', () => {
  const locate = () => '/usr/bin/git';
  const okSpawner = () =>
    vi.fn<Spawner>((_file, args, _options, callback) =>
      callback(null, args.includes('rev-parse') ? '.git\n.git\n' : '', ''),
    );

  let original: string | undefined;
  beforeEach(() => {
    original = process.env[E2E_GIT_LOG];
  });
  afterEach(() => {
    if (original === undefined) delete process.env[E2E_GIT_LOG];
    else process.env[E2E_GIT_LOG] = original;
  });

  it('logs the argv passed to git and the effective GIT_OPTIONAL_LOCKS', async () => {
    const file = path.join(dir, 'git.jsonl');
    process.env[E2E_GIT_LOG] = file;
    const spawner = okSpawner();

    await runGit(dir, ['status', '--porcelain=v2', '--branch'], spawner, locate);

    const lines = readLines(file);
    expect(lines).toEqual(spawner.mock.calls.map(([, argv, options]) => ({
      argv,
      GIT_OPTIONAL_LOCKS: options.env.GIT_OPTIONAL_LOCKS,
    })));
    expect(lines).toEqual([
      expect.objectContaining({ argv: expect.arrayContaining(['rev-parse']), GIT_OPTIONAL_LOCKS: '0' }),
      expect.objectContaining({
        argv: [
          '-c',
          'core.fsmonitor=',
          '-c',
          'log.showSignature=false',
          '-c',
          'protocol.allow=never',
          ...['ext', 'file', 'ssh', 'git', 'http', 'https', 'ftp', 'ftps'].flatMap((name) => [
            '-c',
            `protocol.${name}.allow=never`,
          ]),
          'status',
          '--ignore-submodules=dirty',
          '--porcelain=v2',
          '--branch',
        ],
        GIT_OPTIONAL_LOCKS: '0',
      }),
    ]);
  });

  it("keeps the user's credential helper strings and username out of the fetch argv it logs", async () => {
    const file = path.join(dir, 'git.jsonl');
    process.env[E2E_GIT_LOG] = file;
    const spawner = okSpawner();

    await runGit(dir, ['fetch', '--quiet', '--no-recurse-submodules', 'origin'], spawner, locate, {
      userCredentials: async () => ({ helpers: ['store --file=/secret/token'], username: 'secret-user' }),
    });

    const fetchArgv = spawner.mock.calls.find(([, argv]) => argv.includes('fetch'))![1];
    expect(fetchArgv).toContain('credential.helper=store --file=/secret/token');
    expect(fetchArgv).toContain('credential.username=secret-user');
    const logged = (readLines(file) as { argv: string[] }[]).find((line) => line.argv.includes('fetch'))!.argv;
    expect(logged.filter((arg) => arg.startsWith('credential.'))).toEqual([
      'credential.helper=',
      'credential.helper=<redacted>',
      'credential.useHttpPath=false',
      'credential.username=<redacted>',
    ]);
    expect(JSON.stringify(logged)).not.toContain('secret');
  });

  it('logs nothing for a call the allowlist rejects', async () => {
    const file = path.join(dir, 'git.jsonl');
    process.env[E2E_GIT_LOG] = file;
    const spawner = okSpawner();
    await runGit(dir, ['fetch'], spawner, locate);
    expect(spawner).not.toHaveBeenCalled();
    expect(() => readFileSync(file)).toThrow();
  });

  it('writes no log when the variable is unset', async () => {
    delete process.env[E2E_GIT_LOG];
    const spawner = okSpawner();
    await runGit(dir, ['remote', '-v'], spawner, locate);
    expect(spawner).toHaveBeenCalledOnce();
    expect(() => readFileSync(path.join(dir, 'git.jsonl'))).toThrow();
  });
});

describe('the spawn log', () => {
  const DESCRIBE = {
    id: 'stub',
    name: 'Stub',
    version: '1.0.0',
    protocolVersion: 0,
    contributions: [{ kind: 'repo.card', id: 'card', title: 'Card', view: 'summary' }],
    settingsFields: [],
    capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: false },
  };

  let file = '';
  const spawnLog = (): unknown[] => (existsSync(file) ? readLines(file) : []);

  /**
   * Writes an executable shell script that adds a line to `<scriptPath>.ran`
   * each time it runs, then runs `body`.
   */
  function writeScript(scriptPath: string, body: string): { file: string; runs(): number } {
    const ran = `${scriptPath}.ran`;
    writeFileSync(scriptPath, `#!/bin/sh\necho x >> '${ran}'\n${body}\n`);
    chmodSync(scriptPath, 0o755);
    return { file: scriptPath, runs: () => (existsSync(ran) ? readFileSync(ran, 'utf8').split('\n').length - 1 : 0) };
  }

  /**
   * The scan wiring's plugins around one stored plugin, a script that prints
   * `DESCRIBE`, approved at its current hash.
   */
  async function scanPluginsWithStub(enabled = true) {
    const stub = writeScript(path.join(dir, 'plugin'), `cat <<'JSON'\n${JSON.stringify(DESCRIBE)}\nJSON`);
    const hashes = await hashPluginFiles({ path: stub.file, kind: 'executable' });
    if (hashes.command === null) throw new Error('could not hash the stub');
    let plugins: PluginRecord[] = [{ path: stub.file, kind: 'executable', enabled, approvedHashes: { command: hashes.command } }];
    const store = {
      get: () => ({ plugins }) as unknown as Settings,
      updatePlugin: async (pluginPath: string, patch: Partial<PluginRecord>): Promise<PluginResult> => {
        plugins = plugins.map((plugin) => (plugin.path === pluginPath ? { ...plugin, ...patch } : plugin));
        return { ok: true };
      },
    };
    return { stub, scanPlugins: createScanPlugins({ getStore: () => store, scannedRepos: createScannedRepos() }) };
  }

  beforeEach(() => {
    file = path.join(dir, 'spawn.jsonl');
    vi.stubEnv(E2E_SPAWN_LOG, file);
    __resetShellEnvForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('appends one line per entry while E2E_SPAWN_LOG names a file', () => {
    recordSpawn({ kind: 'plugin', path: '/a' });
    recordSpawn({ kind: 'shellEnv', path: '/bin/zsh' });
    expect(spawnLog()).toEqual([
      { kind: 'plugin', path: '/a' },
      { kind: 'shellEnv', path: '/bin/zsh' },
    ]);
  });

  it.each([undefined, ''])('records nothing when E2E_SPAWN_LOG is %j', (value) => {
    if (value === undefined) delete process.env[E2E_SPAWN_LOG];
    else vi.stubEnv(E2E_SPAWN_LOG, value);
    recordSpawn({ kind: 'plugin', path: '/a' });
    expect(spawnLog()).toEqual([]);
  });

  it('records nothing in a packaged app even when E2E_SPAWN_LOG is set', () => {
    recordSpawn({ kind: 'plugin', path: '/a' }, true);
    expect(spawnLog()).toEqual([]);
  });

  it('gets one plugin line, naming the command, for one runner spawn', async () => {
    const { stub, scanPlugins } = await scanPluginsWithStub();
    const result = await scanPlugins.runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(result.ok).toBe(true);
    expect(stub.runs()).toBe(1);
    expect(spawnLog()).toEqual([{ kind: 'plugin', path: stub.file }]);
  });

  it('gets no line when the runner refuses a plugin whose file changed since approval', async () => {
    const { stub, scanPlugins } = await scanPluginsWithStub();
    writeFileSync(stub.file, `${readFileSync(stub.file, 'utf8')}# changed\n`);
    const result = await scanPlugins.runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(result).toMatchObject({ ok: false, kind: 'NEEDS_REVIEW' });
    expect(stub.runs()).toBe(0);
    expect(spawnLog()).toEqual([]);
  });

  it('gets no line when the runner refuses a plugin that is not enabled', async () => {
    const { stub, scanPlugins } = await scanPluginsWithStub(false);
    const result = await scanPlugins.runner.runPlugin({ pluginPath: stub.file, verb: 'describe' });
    expect(result).toMatchObject({ ok: false, kind: 'STALE' });
    expect(stub.runs()).toBe(0);
    expect(spawnLog()).toEqual([]);
  });

  it('gets one shellEnv line, naming the login shell, for the first read and none for a second', async () => {
    // A stand-in login shell that prints no environment, so the read falls back to process.env.
    const shell = writeScript(path.join(dir, 'shell'), 'exit 1');
    vi.spyOn(os, 'userInfo').mockReturnValue({ shell: shell.file } as ReturnType<typeof os.userInfo>);
    const { scanPlugins } = await scanPluginsWithStub();

    await scanPlugins.ensureShellEnv();
    expect(shell.runs()).toBe(1);
    expect(spawnLog()).toEqual([{ kind: 'shellEnv', path: shell.file }]);

    await scanPlugins.ensureShellEnv();
    expect(shell.runs()).toBe(1);
    expect(spawnLog()).toEqual([{ kind: 'shellEnv', path: shell.file }]);
  });
});
