import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { E2E_GIT_LOG, e2eLogger, isPackagedElectron } from '../src/main/e2eLog';
import { runGit, type Spawner } from '../src/main/git/runGit';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-e2elog-'));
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
