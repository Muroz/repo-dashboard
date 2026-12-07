import { EventEmitter } from 'node:events';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import type { PluginRecord } from '../../src/shared/types';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

import {
  __resetShellEnvForTests,
  ensureShellEnv,
  getLoadedShellEnv,
  parseBetweenMarkers,
  SHELL_ENV_OUTPUT_CAP_BYTES,
  SHELL_ENV_TIMEOUT_MS,
} from '../../src/main/plugins/shellEnv';
import { openWhenStoresLoad, type StartupDeps } from '../../src/main/startup';

const HOME = '/Users/someone';

const PID = 4242;

type FakeStream = EventEmitter & { destroy: ReturnType<typeof vi.fn> };

interface FakeChild extends EventEmitter {
  stdout: FakeStream;
  stderr: FakeStream;
  pid: number | undefined;
  kill: ReturnType<typeof vi.fn>;
}

const fakeStream = (): FakeStream => Object.assign(new EventEmitter(), { destroy: vi.fn() });

function fakeChild(): FakeChild {
  return Object.assign(new EventEmitter(), {
    stdout: fakeStream(),
    stderr: fakeStream(),
    pid: PID as number | undefined,
    kill: vi.fn(() => true),
  });
}

let child: FakeChild;
let processKill: MockInstance<typeof process.kill>;

function userInfo(shell: string | null): void {
  vi.spyOn(os, 'userInfo').mockReturnValue({ shell } as ReturnType<typeof os.userInfo>);
}

/** The marker inside the command passed to the shell. */
function marker(): string {
  const command = spawn.mock.calls[0]![1][1] as string;
  return /printf '%s' ([0-9a-f]{32});/.exec(command)![1]!;
}

/** The abort signal passed to the shell's spawn. */
function spawnSignal(): AbortSignal {
  return (spawn.mock.calls[0]![2] as { signal: AbortSignal }).signal;
}

function envOutput(entries: string[]): string {
  return entries.map((entry) => `${entry}\0`).join('');
}

beforeEach(() => {
  __resetShellEnvForTests();
  spawn.mockReset();
  child = fakeChild();
  spawn.mockImplementation(() => child);
  userInfo('/bin/bash');
  vi.spyOn(os, 'homedir').mockReturnValue(HOME);
  processKill = vi.spyOn(process, 'kill').mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ensureShellEnv', () => {
  it('starts the login shell as an interactive login shell with markers around env -0', () => {
    void ensureShellEnv();

    expect(spawn).toHaveBeenCalledOnce();
    const [file, args, options] = spawn.mock.calls[0]!;
    expect(file).toBe('/bin/bash');
    const m = marker();
    expect(args).toEqual(['-ilc', `printf '%s' ${m}; /usr/bin/env -0; printf '%s' ${m}`]);
    expect(options).toEqual({
      shell: false,
      cwd: HOME,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      signal: expect.any(AbortSignal),
      killSignal: 'SIGKILL',
    });
    expect(spawnSignal().aborted).toBe(false);
  });

  it('exports a 5 second timeout and a 1 MiB output cap', () => {
    expect(SHELL_ENV_TIMEOUT_MS).toBe(5000);
    expect(SHELL_ENV_OUTPUT_CAP_BYTES).toBe(1048576);
  });

  it('uses a new random marker each session', () => {
    void ensureShellEnv();
    const first = marker();
    __resetShellEnvForTests();
    spawn.mockClear();
    void ensureShellEnv();
    expect(marker()).not.toBe(first);
  });

  it.each([['zsh'], ['bin/zsh'], [''], [null]])('falls back to /bin/zsh when the shell is %j', (shell) => {
    userInfo(shell);
    void ensureShellEnv();
    expect(spawn.mock.calls[0]![0]).toBe('/bin/zsh');
  });

  it('starts the shell once across three calls, before and after it settles', async () => {
    const first = ensureShellEnv();
    const second = ensureShellEnv();
    const m = marker();
    child.stdout.emit('data', Buffer.from(`${m}${envOutput(['PATH=/opt/bin'])}${m}`));
    child.emit('close', 0, null);
    const third = ensureShellEnv();

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(await third).toEqual({ PATH: '/opt/bin' });
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('keeps banner text before and after the markers out of the environment', async () => {
    const result = ensureShellEnv();
    const m = marker();
    child.stdout.emit('data', Buffer.from(`Welcome\nFOO=banner\0${m}`));
    child.stdout.emit('data', Buffer.from(envOutput(['PATH=/opt/bin:/usr/bin', 'EQ=a=b', 'MULTI=one\ntwo'])));
    child.stdout.emit('data', Buffer.from(`${m}BAR=after\0bye\n`));
    child.emit('close', 0, null);

    expect(await result).toEqual({ PATH: '/opt/bin:/usr/bin', EQ: 'a=b', MULTI: 'one\ntwo' });
  });

  it('records the result for getLoadedShellEnv, which returns null before and never starts the shell', async () => {
    expect(getLoadedShellEnv()).toBeNull();
    expect(spawn).not.toHaveBeenCalled();

    const result = ensureShellEnv();
    expect(getLoadedShellEnv()).toBeNull();
    const m = marker();
    child.stdout.emit('data', Buffer.from(`${m}${envOutput(['HOME=/h'])}${m}`));
    child.emit('close', 0, null);
    await result;

    expect(getLoadedShellEnv()).toEqual({ HOME: '/h' });
    expect(spawn).toHaveBeenCalledOnce();
  });

  describe('falls back to a copy of process.env', () => {
    it('on a timeout, and aborts the spawn signal without process.kill', async () => {
      vi.useFakeTimers();
      const result = ensureShellEnv();

      vi.advanceTimersByTime(SHELL_ENV_TIMEOUT_MS - 1);
      expect(spawnSignal().aborted).toBe(false);
      expect(child.stdout.destroy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(spawnSignal().aborted).toBe(true);
      expect(child.stdout.destroy).toHaveBeenCalledOnce();
      expect(child.stderr.destroy).toHaveBeenCalledOnce();
      expect(processKill).not.toHaveBeenCalled();
      expect(child.kill).not.toHaveBeenCalled();
      const env = await result;
      expect(env).toEqual({ ...process.env });
      expect(env).not.toBe(process.env);
      expect(getLoadedShellEnv()).toEqual({ ...process.env });
    });

    it('on a timeout, ignoring output that arrives after it', async () => {
      vi.useFakeTimers();
      const result = ensureShellEnv();
      const m = marker();
      vi.advanceTimersByTime(SHELL_ENV_TIMEOUT_MS);
      expect(spawnSignal().aborted).toBe(true);
      expect(processKill).not.toHaveBeenCalled();
      child.stdout.emit('data', Buffer.from(`${m}${envOutput(['LATE=1'])}${m}`));
      child.emit('close', 0, null);

      expect(await result).toEqual({ ...process.env });
    });

    it('on a timeout whose abort makes the shell emit an AbortError before output arrives', async () => {
      vi.useFakeTimers();
      const result = ensureShellEnv();
      const m = marker();
      // Node emits the AbortError as soon as the signal aborts.
      spawnSignal().addEventListener('abort', () => child.emit('error', Object.assign(new Error('aborted'), { name: 'AbortError' })));

      vi.advanceTimersByTime(SHELL_ENV_TIMEOUT_MS);
      child.stdout.emit('data', Buffer.from(`${m}${envOutput(['LATE=1'])}${m}`));
      child.emit('close', null, 'SIGKILL');

      expect(spawnSignal().aborted).toBe(true);
      expect(processKill).not.toHaveBeenCalled();
      expect(await result).toEqual({ ...process.env });
    });

    it.each(['stdout', 'stderr'] as const)(
      'on output past the cap on %s, and aborts the spawn signal without process.kill',
      async (stream) => {
        const result = ensureShellEnv();
        const m = marker();
        child.stdout.emit('data', Buffer.from(m));
        child[stream].emit('data', Buffer.alloc(SHELL_ENV_OUTPUT_CAP_BYTES - m.length));
        expect(spawnSignal().aborted).toBe(false);
        expect(child.stdout.destroy).not.toHaveBeenCalled();
        child[stream].emit('data', Buffer.from('x'));
        expect(spawnSignal().aborted).toBe(true);
        expect(child.stdout.destroy).toHaveBeenCalledOnce();
        expect(child.stderr.destroy).toHaveBeenCalledOnce();
        expect(processKill).not.toHaveBeenCalled();
        expect(child.kill).not.toHaveBeenCalled();
        child.emit('close', null, 'SIGKILL');

        expect(await result).toEqual({ ...process.env });
      },
    );

    it('on a non-zero exit, even with full output', async () => {
      const result = ensureShellEnv();
      const m = marker();
      child.stdout.emit('data', Buffer.from(`${m}${envOutput(['PATH=/opt/bin'])}${m}`));
      child.emit('close', 1, null);

      expect(await result).toEqual({ ...process.env });
    });

    it('on an exit by signal', async () => {
      const result = ensureShellEnv();
      child.emit('close', null, 'SIGTERM');
      expect(await result).toEqual({ ...process.env });
    });

    it.each([
      ['no marker', () => envOutput(['PATH=/opt/bin'])],
      ['only the first marker', (m: string) => `${m}${envOutput(['PATH=/opt/bin'])}`],
      ['a different marker', () => `${'0'.repeat(32)}${envOutput(['PATH=/opt/bin'])}${'0'.repeat(32)}`],
    ])('on %s', async (_, output) => {
      const result = ensureShellEnv();
      child.stdout.emit('data', Buffer.from(output(marker())));
      child.emit('close', 0, null);

      expect(await result).toEqual({ ...process.env });
    });

    it('on a spawn error event', async () => {
      const result = ensureShellEnv();
      child.emit('error', new Error('spawn ENOENT'));
      child.emit('close', -2, null);

      expect(await result).toEqual({ ...process.env });
    });

    it('when spawn throws', async () => {
      spawn.mockImplementation(() => {
        throw new Error('EINVAL');
      });
      expect(await ensureShellEnv()).toEqual({ ...process.env });
    });
  });
});

describe('parseBetweenMarkers', () => {
  const m = 'm'.repeat(32);

  it('skips empty entries, entries with no = and entries with an empty key', () => {
    expect(parseBetweenMarkers(`${m}\0A=1\0\0junk\0=x\0B=\0${m}`, m)).toEqual({ A: '1', B: '' });
  });

  it('reads up to the last marker, so a marker inside a value stays in the value', () => {
    expect(parseBetweenMarkers(`${m}A=${m}\0${m}`, m)).toEqual({ A: m });
  });

  it('returns an empty environment when the markers are adjacent', () => {
    expect(parseBetweenMarkers(`${m}${m}`, m)).toEqual({});
  });

  it('returns null when the one marker found is the only one', () => {
    expect(parseBetweenMarkers(`x${m}A=1\0`, m)).toBeNull();
  });
});

describe('openWhenStoresLoad and the shell environment (ADR-0047 clauses 12 and 16)', () => {
  const plugin = (path: string, enabled: boolean): PluginRecord => ({
    path,
    kind: 'executable',
    enabled,
    approvedHashes: enabled ? { command: 'c' } : null,
  });

  function deps(plugins: PluginRecord[], initStores: StartupDeps['initStores'] = async () => undefined): StartupDeps {
    return {
      dirs: { userDataDir: '/u', homeDir: HOME },
      initStores,
      getTheme: () => 'system',
      getPlugins: () => plugins,
      applyTheme: vi.fn(),
      startJobPoller: vi.fn(async () => undefined),
      createWindow: vi.fn(),
      showErrorBox: vi.fn(),
      quit: vi.fn(),
    };
  }

  it.each([
    ['no plugins', []],
    ['only disabled plugins', [plugin('/p/a', false), plugin('/p/b', false)]],
  ])('starts no shell at launch with %s', async (_, plugins) => {
    expect(await openWhenStoresLoad(deps(plugins))).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
    expect(getLoadedShellEnv()).toBeNull();
  });

  it('starts the shell once at launch when one plugin is enabled, without waiting for it', async () => {
    const d = deps([plugin('/p/a', false), plugin('/p/b', true)]);

    expect(await openWhenStoresLoad(d)).toBe(true);
    expect(spawn).toHaveBeenCalledOnce();
    expect(d.createWindow).toHaveBeenCalledOnce();
    expect(getLoadedShellEnv()).toBeNull();
  });

  it('starts no shell when the stores fail to load, even with an enabled plugin', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deps([plugin('/p/b', true)], async () => {
      throw new Error('EISDIR');
    });

    expect(await openWhenStoresLoad(d)).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });
});
