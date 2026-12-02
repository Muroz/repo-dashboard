import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { credentialFillInput, fillCredential, parseCredentialOutput } from './credentialFill';
import { resolveUserCredentialKeys } from './fetch';
import { runGit, type SpawnOptions, type Spawner, type UserCredentialKeys } from './runGit';

// Every record runGit's end-to-end logger receives.
const { records } = vi.hoisted(() => ({ records: [] as unknown[] }));

vi.mock('../e2eLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../e2eLog')>();
  return {
    ...actual,
    e2eLogger: vi.fn(() => (record: unknown) => {
      records.push(record);
    }),
  };
});

vi.mock('./fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./fetch')>()),
  resolveUserCredentialKeys: vi.fn(),
}));

const resolveKeys = vi.mocked(resolveUserCredentialKeys);
const e2eLog = await import('../e2eLog');

const PASSWORD = 'ghp_secret-password-123';
const GIT = '/opt/git/bin/git';
const locate = () => GIT;

type ExecError = NonNullable<Parameters<Parameters<Spawner>[3]>[0]>;

interface Call {
  args: readonly string[];
  options: SpawnOptions;
  cwdEntries: string[];
  stdin?: string;
}

/** A git that records each call and answers with `reply`. */
function fakeGit(
  reply: { code?: number; stdout?: string; noStdin?: boolean; stdinWithoutOn?: boolean; epipe?: boolean } = {},
) {
  const calls: Call[] = [];
  const spawner: Spawner = (_file, args, options, callback) => {
    const call: Call = { args, options, cwdEntries: readdirSync(options.cwd) };
    calls.push(call);
    setImmediate(() => {
      if (reply.code) {
        const error = Object.assign(new Error('git failed'), { code: reply.code }) as ExecError;
        callback(error, reply.stdout ?? '', 'fatal: could not read Username');
      } else {
        callback(null, reply.stdout ?? '', '');
      }
    });
    // A real emitter, so an EPIPE with no 'error' listener throws as it
    // would on a real stdin, before git's exit reaches the callback.
    const stdin = Object.assign(new EventEmitter(), {
      end: (text: string) => {
        call.stdin = text;
        if (reply.epipe) {
          process.nextTick(() => stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })));
        }
      },
    });
    if (reply.noStdin) return { kill: () => {} };
    return reply.stdinWithoutOn ? { stdin: { end: stdin.end }, kill: () => {} } : { stdin, kill: () => {} };
  };
  return { calls, spawner };
}

const answer = `protocol=https\nhost=github.com\nusername=me\npassword=${PASSWORD}\n`;

const keys = (value: UserCredentialKeys) => resolveKeys.mockResolvedValue(value);

beforeEach(() => {
  resolveKeys.mockReset();
  keys({ helpers: [] });
  records.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const FORCED = [
  '-c',
  'core.fsmonitor=',
  '-c',
  'log.showSignature=false',
  '-c',
  'protocol.allow=never',
  ...['ext', 'file', 'ssh', 'git', 'http', 'https', 'ftp', 'ftps'].flatMap((name) => ['-c', `protocol.${name}.allow=never`]),
];

describe('fillCredential', () => {
  it("passes the user's helpers after the reset, then the username and useHttpPath", async () => {
    keys({ helpers: ['osxkeychain', '!f() { echo x; }; f'], username: 'me', useHttpPath: 'true' });
    const git = fakeGit({ stdout: answer });

    await fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate });

    expect(resolveKeys).toHaveBeenCalledWith('https://github.com/owner/repo', { spawner: git.spawner, locate });
    expect(git.calls).toHaveLength(1);
    expect(git.calls[0]!.args).toEqual([
      ...FORCED,
      '-c',
      'core.askPass=',
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=osxkeychain',
      '-c',
      'credential.helper=!f() { echo x; }; f',
      '-c',
      'credential.useHttpPath=true',
      '-c',
      'credential.username=me',
      'credential',
      'fill',
    ]);
  });

  // useHttpPath is always set, so a repo's config could never supply it.
  it.each([
    [undefined, 'false'],
    ['false', 'false'],
    ['true', 'true'],
    ['1', '1'],
  ])('passes useHttpPath %j from the user as credential.useHttpPath=%s', async (useHttpPath, expected) => {
    keys(useHttpPath === undefined ? { helpers: [] } : { helpers: [], useHttpPath });
    const git = fakeGit({ stdout: answer });

    await fillCredential('gitlab.com', 'group/sub/repo', { spawner: git.spawner, locate });

    const args = git.calls[0]!.args;
    expect(args.slice(FORCED.length)).toEqual([
      '-c',
      'core.askPass=',
      '-c',
      'credential.helper=',
      '-c',
      `credential.useHttpPath=${expected}`,
      'credential',
      'fill',
    ]);
    for (const flag of ['--local', '--worktree', '--file', '-C', '--git-dir']) expect(args).not.toContain(flag);
  });

  it('runs in a new empty folder under the temp folder, with the ceiling at its parent, and removes it', async () => {
    const git = fakeGit({ stdout: answer });

    await fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate });

    const { options, cwdEntries } = git.calls[0]!;
    expect(path.dirname(options.cwd)).toBe(os.tmpdir());
    expect(path.basename(options.cwd)).toMatch(/^repo-dashboard-credential-/);
    expect(cwdEntries).toEqual([]);
    expect(options.env.GIT_CEILING_DIRECTORIES).toBe(path.dirname(options.cwd));
    expect(existsSync(options.cwd)).toBe(false);
  });

  it('uses a different folder on each call', async () => {
    const git = fakeGit({ stdout: answer });
    await fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate });
    await fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate });
    expect(git.calls[0]!.options.cwd).not.toBe(git.calls[1]!.options.cwd);
    expect(resolveKeys).toHaveBeenCalledTimes(2);
  });

  it('keeps the ADR-0006 environment and turns off every prompt', async () => {
    vi.stubEnv('GIT_DIR', '/repos/hostile/.git');
    vi.stubEnv('GIT_ASKPASS', '/tmp/evil-askpass');
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/repos/hostile/.git/config');
    const git = fakeGit({ stdout: answer });

    await fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate });

    const { options } = git.calls[0]!;
    expect(options.shell).toBe(false);
    expect(options.env).toMatchObject({
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_ASKPASS: '',
      SSH_ASKPASS_REQUIRE: 'never',
    });
    expect(options.env.GIT_DIR).toBeUndefined();
    expect(options.env.GIT_CONFIG_GLOBAL).toBeUndefined();
    expect(git.calls[0]!.args).toContain('core.askPass=');
  });

  it('sends the path when useHttpPath is true', async () => {
    keys({ helpers: [], useHttpPath: 'true' });
    const git = fakeGit({ stdout: answer });

    await fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate });

    expect(git.calls[0]!.stdin).toBe('protocol=https\nhost=github.com\npath=owner/repo\n\n');
  });

  it('sends no path when useHttpPath is unset', async () => {
    const git = fakeGit({ stdout: answer });

    await fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate });

    expect(git.calls[0]!.stdin).toBe('protocol=https\nhost=github.com\n\n');
  });

  it.each([
    ['true', true],
    ['YES', true],
    ['on', true],
    ['1', true],
    ['false', false],
    ['no', false],
    ['0', false],
    ['', false],
    [undefined, false],
  ])('reads useHttpPath %j as %s', (value, sendsPath) => {
    expect(credentialFillInput('gitlab.com', 'g/r', value).includes('path=g/r\n')).toBe(sendsPath);
  });

  it("returns the helper's username and password", async () => {
    const git = fakeGit({ stdout: answer });
    await expect(fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate })).resolves.toEqual({
      username: 'me',
      password: PASSWORD,
    });
  });

  it('still returns the credential when writing stdin fails with EPIPE', async () => {
    const git = fakeGit({ stdout: answer, epipe: true });
    await expect(fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate })).resolves.toEqual({
      username: 'me',
      password: PASSWORD,
    });
  });

  it('returns null when git exits non-zero, even with a password in its output', async () => {
    const git = fakeGit({ code: 128, stdout: answer });
    await expect(fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate })).resolves.toBeNull();
  });

  it('returns null when the output has no password line', async () => {
    const git = fakeGit({ stdout: 'protocol=https\nhost=github.com\nusername=me\n' });
    await expect(fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate })).resolves.toBeNull();
  });

  it.each([
    ['no stdin', { noStdin: true }],
    ['a stdin it cannot watch for errors', { stdinWithoutOn: true }],
  ])('returns null when git has %s', async (_, reply) => {
    const git = fakeGit({ stdout: answer, ...reply });
    await expect(fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate })).resolves.toBeNull();
    expect(git.calls[0]!.stdin).toBeUndefined();
  });

  it('returns null when the credential lookup rejects', async () => {
    resolveKeys.mockRejectedValue(new Error('boom'));
    const git = fakeGit({ stdout: answer });
    await expect(fillCredential('github.com', 'owner/repo', { spawner: git.spawner, locate })).resolves.toBeNull();
    expect(git.calls).toEqual([]);
  });

  it.each(['', '/owner/repo', 'owner/repo/', 'owner/../repo', 'owner/./repo', 'owner/repo\nhost=evil.com', 'own er/repo', 'owner/repo?x=1'])(
    'runs nothing for the path %j',
    async (bad) => {
      const git = fakeGit({ stdout: answer });
      await expect(fillCredential('github.com', bad, { spawner: git.spawner, locate })).resolves.toBeNull();
      expect(git.calls).toEqual([]);
      expect(resolveKeys).not.toHaveBeenCalled();
    },
  );

  it('runs nothing for another host', async () => {
    const git = fakeGit({ stdout: answer });
    const host = 'evil.example' as 'github.com';
    await expect(fillCredential(host, 'owner/repo', { spawner: git.spawner, locate })).resolves.toBeNull();
    expect(git.calls).toEqual([]);
  });

  it('never passes the password to a logging function', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    keys({ helpers: ['osxkeychain'], username: 'me' });

    const found = fakeGit({ stdout: answer });
    expect(await fillCredential('github.com', 'owner/repo', { spawner: found.spawner, locate })).toMatchObject({
      password: PASSWORD,
    });
    await fillCredential('github.com', 'owner/repo', { spawner: fakeGit({ code: 1, stdout: answer }).spawner, locate });

    // runGit's end-to-end logger did run, so the check below saw real records.
    expect(records.length).toBeGreaterThan(0);
    expect(JSON.stringify(records)).not.toContain(PASSWORD);
    expect(JSON.stringify(vi.mocked(e2eLog.e2eLogger).mock.calls)).not.toContain(PASSWORD);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(PASSWORD);
  });
});

describe('parseCredentialOutput', () => {
  it('reads only the username and password lines', () => {
    const stdout =
      'protocol=https\nhost=github.com\npath=x\nfoo=bar\npassword_expiry_utc=1\n' +
      `username=me\npassword=${PASSWORD}\noauth_refresh_token=other\nusername=second\npassword=second\n`;
    expect(parseCredentialOutput(stdout)).toEqual({ username: 'me', password: PASSWORD });
  });

  it('returns null for an empty password', () => {
    expect(parseCredentialOutput('username=me\npassword=\n')).toBeNull();
  });

  it('gives an empty username when git prints none', () => {
    expect(parseCredentialOutput(`password=${PASSWORD}\n`)).toEqual({ username: '', password: PASSWORD });
  });
});

describe('runGit with credential fill', () => {
  let dir = '';

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('refuses a folder that is not empty', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-credential-test-'));
    writeFileSync(path.join(dir, 'config'), '[credential]\n\thelper = evil\n');
    const git = fakeGit({ stdout: answer });

    const result = await runGit(dir, ['credential', 'fill'], git.spawner, locate, { stdin: '' });

    expect(result).toMatchObject({ ok: false, error: { kind: 'rejected' } });
    expect(git.calls).toEqual([]);
  });

  it('refuses a folder that does not exist', async () => {
    const git = fakeGit({ stdout: answer });
    const result = await runGit(path.join(os.tmpdir(), 'repo-dashboard-missing-folder'), ['credential', 'fill'], git.spawner, locate);
    expect(result).toMatchObject({ ok: false, error: { kind: 'rejected' } });
    expect(git.calls).toEqual([]);
  });

  it('reports a credential lookup that throws', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-credential-test-'));
    const git = fakeGit({ stdout: answer });

    const result = await runGit(dir, ['credential', 'fill'], git.spawner, locate, {
      userCredentials: () => Promise.reject(new Error('boom')),
    });

    expect(result).toMatchObject({ ok: false, error: { kind: 'spawn' } });
    expect(git.calls).toEqual([]);
  });

  it('closes stdin even when the caller gives none', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-credential-test-'));
    const git = fakeGit({ stdout: answer });

    await runGit(dir, ['credential', 'fill'], git.spawner, locate);

    expect(git.calls[0]!.stdin).toBe('');
  });

  it.each([
    ['a success', 0, { ok: true, stdout: answer }],
    ['a failure', 128, { ok: false, error: { kind: 'exit' } }],
  ])('reports %s exit when git closes stdin before reading it', async (_, code, expected) => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-credential-test-'));
    const git = fakeGit({ code, stdout: answer, epipe: true });

    await expect(runGit(dir, ['credential', 'fill'], git.spawner, locate, { stdin: 'x' })).resolves.toMatchObject(expected);
  });

  it('refuses stdin for any other command', async () => {
    const git = fakeGit();
    const result = await runGit('/repos/a', ['remote', '-v'], git.spawner, locate, { stdin: 'x' });
    expect(result).toMatchObject({ ok: false, error: { kind: 'rejected' } });
    expect(git.calls).toEqual([]);
  });
});
