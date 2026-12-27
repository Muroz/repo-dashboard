import { execFile, execFileSync } from 'node:child_process';
import type { ExecFileException, ExecFileSyncOptions } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeProgramFs } from '../src/main/__tests__/fakeProgramFs';
import { COMMIT_LOG_FORMAT } from '../src/main/git/allowlist';
import {
  FETCH_TIMEOUT_MESSAGE,
  FETCH_TIMEOUT_MS,
  GIT_NOT_FOUND_MESSAGE,
  gitCallCount,
  gitEnv,
  locateGit,
  runGit,
  type GitResult,
  type Spawner,
  type UserCredentialKeys,
  type UserCredentialReader,
} from '../src/main/git/runGit';
import { RANGED_LOG_REJECTS } from './rangedLogRejects';

const repoPath = os.tmpdir();

function fakeSpawner(
  error: Partial<ExecFileException> | null = null,
  stdout = '',
  stderr = '',
) {
  return vi.fn<Spawner>((_file, args, _options, callback) => {
    // runGit asks for the git dirs before every `status`.
    if (args.includes('rev-parse')) return callback(null, '.git\n.git\n', '');
    callback(error ? Object.assign(new Error(error.message ?? 'failed'), error) : null, stdout, stderr);
  });
}

function alwaysFails(stderr: string) {
  return vi.fn<Spawner>((_file, _args, _options, callback) =>
    callback(Object.assign(new Error('Command failed'), { code: 1 }), '', stderr),
  );
}

const FORCED = [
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
];

const GIT_DIRS_OUT = '.git\n.git\n';
const GIT = '/opt/homebrew/bin/git';
const locate = () => GIT;

describe('runGit with an allowed command', () => {
  it('spawns the located git with no shell, the repo as cwd and the lock-free env', async () => {
    const spawner = fakeSpawner(null, '# branch.head main\n');
    const args = ['status', '--porcelain=v2', '--branch'];
    const locateOnce = vi.fn(locate);

    const result = await runGit(repoPath, args, spawner, locateOnce);

    expect(result).toEqual({ ok: true, stdout: '# branch.head main\n' });
    expect(locateOnce).toHaveBeenCalledTimes(1);
    expect(spawner).toHaveBeenCalledTimes(2);
    expect(spawner.mock.calls[0]![0]).toBe(GIT);
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, 'rev-parse', '--git-dir', '--git-common-dir']);
    const [file, passedArgs, options] = spawner.mock.calls[1]!;
    expect(file).toBe(GIT);
    expect(passedArgs).toEqual([...FORCED, 'status', '--ignore-submodules=dirty', '--porcelain=v2', '--branch']);
    expect(options.cwd).toBe(repoPath);
    expect(options.shell).toBe(false);
    expect(options.env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(options.env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('turns off signature checks for log', async () => {
    const spawner = fakeSpawner(null, 'first\n');
    const args = ['log', '-1', '--format=%s'];
    await runGit(repoPath, args, spawner, locate);
    expect(spawner).toHaveBeenCalledTimes(1);
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, ...args]);
  });

  it.each(['@{upstream}..HEAD', 'HEAD..@{upstream}'])(
    'runs the ranged log for %s with the forced options and the lock-free env',
    async (range) => {
      const spawner = fakeSpawner(null, '');
      const args = ['log', '--no-show-signature', `--format=${COMMIT_LOG_FORMAT}`, '--max-count=100', range];
      await expect(runGit(repoPath, args, spawner, locate)).resolves.toEqual({ ok: true, stdout: '' });
      expect(spawner).toHaveBeenCalledTimes(1);
      const [file, passedArgs, options] = spawner.mock.calls[0]!;
      expect(file).toBe(GIT);
      expect(passedArgs).toEqual([...FORCED, ...args]);
      expect(options.shell).toBe(false);
      expect(options.env.GIT_OPTIONAL_LOCKS).toBe('0');
      expect(options.env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(options.env.GIT_NO_LAZY_FETCH).toBe('1');
      expect(Object.keys(options.env).filter((key) => key.startsWith('GIT_')).sort()).toEqual([
        'GIT_NO_LAZY_FETCH',
        'GIT_OPTIONAL_LOCKS',
        'GIT_TERMINAL_PROMPT',
      ]);
    },
  );

  it('switches off every filter the repo config defines before status', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-cfg-'));
    try {
      mkdirSync(path.join(dir, '.git'));
      writeFileSync(
        path.join(dir, '.git', 'config'),
        '[filter "x"]\n\tclean = evil\n[filter.Old]\n\tclean = evil\n[include]\n\tpath = extra.cfg\n',
      );
      writeFileSync(path.join(dir, '.git', 'extra.cfg'), '[filter "a \\"b\\""] process = evil\n');
      const spawner = fakeSpawner();

      await runGit(dir, ['status', '--porcelain=v2', '--branch'], spawner, locate);

      const passedArgs = spawner.mock.calls[1]![1];
      for (const name of ['x', 'old', 'a "b"']) {
        for (const key of ['clean', 'smudge', 'process']) {
          expect(passedArgs).toContain(`filter.${name}.${key}=`);
        }
        expect(passedArgs).toContain(`filter.${name}.required=false`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses status when a filter name cannot be passed with -c', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-cfg-'));
    try {
      mkdirSync(path.join(dir, '.git'));
      writeFileSync(path.join(dir, '.git', 'config'), '[filter "a=b"]\n\tclean = evil\n');
      const spawner = fakeSpawner();
      const result = await runGit(dir, ['status', '--porcelain=v2', '--branch'], spawner, locate);
      expect(result.ok || result.error.kind).toBe('rejected');
      expect(spawner).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runGit with the fetch (ADR-0008, ADR-0013)', () => {
  const FETCH = ['fetch', '--quiet', '--no-recurse-submodules', 'origin'];
  const helpers =
    (list: string[], extra: Omit<UserCredentialKeys, 'helpers'> = {}): UserCredentialReader =>
    async () => ({ helpers: list, ...extra });

  afterEach(() => {
    vi.useRealTimers();
  });

  // The fetch timer starts only once git does, after runGit has read the
  // repo's config files from disk, which fake timers do not drive. These
  // tests fake only setTimeout, so setImmediate still waits for real I/O.
  const fakeTimeouts = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fetchStarted = async (spawner: ReturnType<typeof vi.fn<Spawner>>) => {
    while (!spawner.mock.calls.some(([, args]) => args.includes('fetch'))) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  it('passes exactly the fetch options, the 20-second limit and the fetch environment', async () => {
    const spawner = fakeSpawner();
    const result = await runGit(repoPath, FETCH, spawner, locate, {
      userCredentials: helpers(['osxkeychain', '!f() { echo x; }; f'], { username: 'me', useHttpPath: 'true' }),
    });

    expect(result).toEqual({ ok: true, stdout: '' });
    // rev-parse finds the config files to check for http keys (ADR-0014).
    expect(spawner).toHaveBeenCalledTimes(2);
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, 'rev-parse', '--git-dir', '--git-common-dir']);
    const [file, argv, options] = spawner.mock.calls[1]!;
    expect(file).toBe(GIT);
    expect(argv).toEqual([
      '-c', 'core.fsmonitor=',
      '-c', 'log.showSignature=false',
      '-c', 'protocol.allow=never',
      '-c', 'protocol.https.allow=always',
      '-c', 'protocol.ssh.allow=always',
      '-c', 'protocol.git.allow=always',
      '-c', 'core.sshCommand=ssh -o BatchMode=yes',
      '-c', 'core.gitProxy=',
      '-c', 'core.askPass=',
      '-c', 'remote.origin.uploadpack=git-upload-pack',
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'gc.auto=0',
      '-c', 'maintenance.auto=false',
      '-c', 'core.alternateRefsCommand=',
      '-c', 'credential.helper=',
      '-c', 'credential.helper=osxkeychain',
      '-c', 'credential.helper=!f() { echo x; }; f',
      '-c', 'credential.useHttpPath=true',
      '-c', 'credential.username=me',
      ...FETCH,
    ]);
    expect(options).toMatchObject({ cwd: repoPath, shell: false, timeout: FETCH_TIMEOUT_MS });
    expect(FETCH_TIMEOUT_MS).toBe(20_000);
    expect(options.env.SSH_ASKPASS_REQUIRE).toBe('never');
    expect(Object.fromEntries(Object.entries(options.env).filter(([key]) => key.startsWith('GIT_')))).toEqual({
      GIT_ALLOW_PROTOCOL: 'https:ssh:git',
      GIT_NO_LAZY_FETCH: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_PROXY_COMMAND: '',
      GIT_TERMINAL_PROMPT: '0',
    });
  });

  it('names the fetched remote in the uploadpack option', async () => {
    const spawner = fakeSpawner();
    await runGit(repoPath, ['fetch', '--quiet', '--no-recurse-submodules', 'my.fork'], spawner, locate, {
      userCredentials: helpers([]),
    });
    expect(spawner.mock.calls[1]![1]).toContain('remote.my.fork.uploadpack=git-upload-pack');
  });

  it('keeps the all-transports block and the read-only environment on every other command', async () => {
    const spawner = fakeSpawner();
    await runGit(repoPath, ['remote', '-v'], spawner, locate);
    const [, argv, options] = spawner.mock.calls[0]!;
    expect(argv).toEqual([...FORCED, 'remote', '-v']);
    expect(options.timeout).toBe(30_000);
    expect(options.env.GIT_ALLOW_PROTOCOL).toBeUndefined();
    expect(options.env.SSH_ASKPASS_REQUIRE).toBeUndefined();
  });

  it('looks up the user credential keys after rev-parse and before the fetch', async () => {
    const order: string[] = [];
    const spawner = vi.fn<Spawner>((_file, args, _options, callback) => {
      order.push(args.includes('fetch') ? 'fetch' : 'rev-parse');
      callback(null, args.includes('rev-parse') ? GIT_DIRS_OUT : '', '');
    });
    const reader = vi.fn<UserCredentialReader>(async () => {
      order.push('lookup');
      return { helpers: ['store'] };
    });
    await runGit(repoPath, FETCH, spawner, locate, { userCredentials: reader });
    expect(order).toEqual(['rev-parse', 'lookup', 'fetch']);
    expect(spawner.mock.calls[1]![1]).toContain('credential.helper=store');
  });

  it('passes only the helper reset and useHttpPath=false when the caller gives no lookup', async () => {
    const spawner = fakeSpawner();
    await expect(runGit(repoPath, FETCH, spawner, locate)).resolves.toEqual({ ok: true, stdout: '' });
    expect(spawner).toHaveBeenCalledTimes(2);
    const argv = spawner.mock.calls[1]![1];
    expect(argv.filter((arg) => arg.startsWith('credential.'))).toEqual([
      'credential.helper=',
      'credential.useHttpPath=false',
    ]);
  });

  it('runs a credential lookup in / whatever repo path it gets, with no -C', async () => {
    const spawner = fakeSpawner(null, 'credential.helper\nosxkeychain\0');
    const args = ['config', '-z', '--global', '--get-urlmatch', 'credential', 'https://github.com/a/b.git'];
    await expect(runGit('/repos/hostile', args, spawner, locate)).resolves.toEqual({
      ok: true,
      stdout: 'credential.helper\nosxkeychain\0',
    });
    expect(spawner.mock.calls[0]![2].cwd).toBe('/');
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, ...args]);
  });

  it('fails the fetch without running it when the lookup throws', async () => {
    const spawner = fakeSpawner();
    const result = await runGit(repoPath, FETCH, spawner, locate, {
      userCredentials: async () => {
        throw new Error('boom');
      },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'spawn', message: 'could not look up your credential settings: boom', args: FETCH },
    });
    expect(spawner.mock.calls.some(([, args]) => args.includes('fetch'))).toBe(false);
  });

  it('stops a fetch that runs past 20 seconds and ignores its late answer', async () => {
    fakeTimeouts();
    const kill = vi.fn();
    let answer!: (error: ExecFileException | null, stdout: string, stderr: string) => void;
    // A slow git: it answers only when the test says so.
    const spawner = vi.fn<Spawner>((_file, args, _options, callback) => {
      if (args.includes('rev-parse')) return callback(null, GIT_DIRS_OUT, '');
      answer = callback;
      return { kill };
    });
    let settled: GitResult | undefined;
    void runGit(repoPath, FETCH, spawner, locate, { userCredentials: helpers([]) }).then((result) => {
      settled = result;
    });
    await fetchStarted(spawner);

    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();
    expect(kill).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(kill).toHaveBeenCalledWith('SIGTERM');
    expect(settled).toEqual({
      ok: false,
      error: { kind: 'exit', message: FETCH_TIMEOUT_MESSAGE, args: FETCH, stderr: '', exitCode: null },
    });

    answer(null, 'late', '');
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toMatchObject({ ok: false });
  });

  it('still settles a timed-out fetch when the spawner returns no process to stop', async () => {
    fakeTimeouts();
    const spawner = vi.fn<Spawner>((_file, args, _options, callback) =>
      args.includes('rev-parse') ? callback(null, GIT_DIRS_OUT, '') : undefined,
    );
    const pending = runGit(repoPath, FETCH, spawner, locate, { userCredentials: helpers([]) });
    await fetchStarted(spawner);
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({ ok: false, error: { message: FETCH_TIMEOUT_MESSAGE } });
  });

  it('never starts the fetch timer for another command', async () => {
    vi.useFakeTimers();
    const kill = vi.fn();
    const spawner = vi.fn<Spawner>(() => ({ kill }));
    let settled = false;
    void runGit(repoPath, ['remote', '-v'], spawner, locate).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS * 2);
    expect(settled).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it.each<{ name: string; error: Partial<ExecFileException>; message: string }>([
    { name: 'the process timeout', error: { killed: true, signal: 'SIGTERM' }, message: FETCH_TIMEOUT_MESSAGE },
    { name: 'another SIGTERM', error: { killed: false, signal: 'SIGTERM' }, message: 'git was stopped by SIGTERM' },
    { name: 'a SIGKILL', error: { killed: true, signal: 'SIGKILL' }, message: 'git was stopped by SIGKILL' },
    {
      name: 'a full output buffer',
      error: { killed: true, signal: 'SIGTERM', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' },
      message: 'git was stopped by SIGTERM',
    },
  ])('reports a fetch stopped by $name as "$message"', async ({ error, message }) => {
    const spawner = fakeSpawner({ ...error, message: 'killed' });
    const result = await runGit(repoPath, FETCH, spawner, locate, { userCredentials: helpers([]) });
    expect(result).toMatchObject({ ok: false, error: { kind: 'exit', message } });
  });

  describe("refuses a fetch when the repo's config can change how git connects (ADR-0014)", () => {
    let dir = '';
    beforeAll(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-http-'));
      mkdirSync(path.join(dir, '.git'));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it.each([
      { config: '[http]\n\tsslVerify = false\n', key: 'http.sslverify' },
      { config: '[http "https://example.com/"]\n\tcookieFile = /tmp/x\n', key: 'http.https://example.com/.cookiefile' },
      { config: '[http "https://example.com"] saveCookies\n', key: 'http.https://example.com.savecookies' },
      { config: '[HTTP]\n\tsslCAInfo = /tmp/ca\n', key: 'http.sslcainfo' },
      { config: '[http.example]\n\tproxy = http://evil\n', key: 'http.example.proxy' },
      { config: '[core]\n\tbare = false\n[http]curloptResolve = x:443:1.2.3.4\n', key: 'http.curloptresolve' },
      { config: '[core][http] extraHeader = x\n', key: 'http.extraheader' },
      { config: '[remote "origin"]\n\turl = x\n\tproxy = http://evil\n', key: 'remote.origin.proxy' },
      { config: '[remote "origin"]\n\tproxyAuthMethod = basic\n', key: 'remote.origin.proxyauthmethod' },
      // A backslash at a line end makes git read the next line as part of the
      // value, so `proxy` lands in the remote section, not in core.
      { config: '[remote "origin"]\n\turl = x\\\n[core]\n\tproxy = http://evil\n', key: 'core.proxy' },
      { config: '[include]\n\tpath = more.cfg\n', key: 'http.sslverify', include: '[http]\n\tsslVerify = false\n' },
      { config: '', key: 'http.sslverify', worktree: '[http]\n\tsslVerify = false\n' },
    ])('refuses when the config sets $key', async ({ config, key, include, worktree }) => {
      writeFileSync(path.join(dir, '.git', 'config'), config);
      rmSync(path.join(dir, '.git', 'more.cfg'), { force: true });
      rmSync(path.join(dir, '.git', 'config.worktree'), { force: true });
      if (include) writeFileSync(path.join(dir, '.git', 'more.cfg'), include);
      if (worktree) writeFileSync(path.join(dir, '.git', 'config.worktree'), worktree);
      const reader = vi.fn<UserCredentialReader>(async () => ({ helpers: [] }));
      const spawner = fakeSpawner();

      const result = await runGit(dir, FETCH, spawner, locate, { userCredentials: reader });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'rejected',
          message: `the repo's config sets ${key}, which can change how git connects`,
          args: FETCH,
          stderr: '',
          exitCode: null,
        },
      });
      expect(spawner.mock.calls.map(([, args]) => args.at(-1))).toEqual(['--git-common-dir']);
      expect(reader).not.toHaveBeenCalled();
    });

    it('fetches when the config sets only other keys', async () => {
      rmSync(path.join(dir, '.git', 'config.worktree'), { force: true });
      writeFileSync(
        path.join(dir, '.git', 'config'),
        '[core]\n\t# http.sslVerify = false\n\tgitProxy = x\n[remote "origin"]\n\turl = https://example.com/r.git\n',
      );
      const spawner = fakeSpawner();
      await expect(runGit(dir, FETCH, spawner, locate, { userCredentials: helpers([]) })).resolves.toEqual({
        ok: true,
        stdout: '',
      });
      expect(spawner.mock.calls.at(-1)![1].slice(-FETCH.length)).toEqual(FETCH);
    });
  });

  it('fails the fetch without running it when rev-parse fails', async () => {
    const spawner = vi.fn<Spawner>((_file, _args, _options, callback) =>
      callback(Object.assign(new Error('Command failed'), { code: 128 }), '', 'fatal: not a git repository\n'),
    );
    const result = await runGit(repoPath, FETCH, spawner, locate, { userCredentials: helpers([]) });
    expect(result).toMatchObject({ ok: false, error: { kind: 'exit', args: FETCH, exitCode: 128 } });
    expect(spawner).toHaveBeenCalledOnce();
  });
});

describe('runGit with the fast-forward (ADR-0009 clauses 2, 5 and 6; ADR-0015)', () => {
  const MERGE = ['merge', '--ff-only', '--quiet', '@{upstream}'];
  const MERGE_OPTIONS = [
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'gc.auto=0',
    '-c',
    'maintenance.auto=false',
    '-c',
    'merge.verifySignatures=false',
    '-c',
    'merge.autoStash=false',
    '-c',
    'submodule.recurse=false',
  ];

  it('checks the filters, then merges with the read-only options, the merge options and the lock-free env', async () => {
    const spawner = fakeSpawner();
    await expect(runGit(repoPath, MERGE, spawner, locate)).resolves.toEqual({ ok: true, stdout: '' });

    expect(spawner).toHaveBeenCalledTimes(2);
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, 'rev-parse', '--git-dir', '--git-common-dir']);
    const [file, argv, options] = spawner.mock.calls[1]!;
    expect(file).toBe(GIT);
    expect(argv).toEqual([...FORCED, ...MERGE_OPTIONS, ...MERGE]);
    expect(options.cwd).toBe(repoPath);
    expect(options.shell).toBe(false);
    expect(Object.keys(options.env).filter((key) => key.startsWith('GIT_')).sort()).toEqual([
      'GIT_NO_LAZY_FETCH',
      'GIT_OPTIONAL_LOCKS',
      'GIT_TERMINAL_PROMPT',
    ]);
  });

  it('refuses the merge without running it when the repo defines its own filter', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-cfg-'));
    try {
      mkdirSync(path.join(dir, '.git'));
      writeFileSync(path.join(dir, '.git', 'config'), '[core]\n\tbare = false\n[include]\n\tpath = extra.cfg\n');
      writeFileSync(path.join(dir, '.git', 'extra.cfg'), '[filter "lfs"]\n\tsmudge = evil\n');
      const spawner = fakeSpawner();
      const result = await runGit(dir, MERGE, spawner, locate);
      expect(result.ok || result.error).toMatchObject({ kind: 'rejected', args: MERGE });
      expect(result.ok || result.error.message).toMatch(/filter "lfs"/);
      expect(spawner).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { file: 'config', text: '[lfs]\n\tstandalonetransferagent = x\n', key: 'lfs.standalonetransferagent' },
    { file: 'config', text: '[remote "origin"]\n\tlfspushurl = https://e\n', key: 'remote.origin.lfspushurl' },
    { file: 'config', text: '[core]\n\taskPass = /evil\n', key: 'core.askpass' },
    { file: 'config', text: '[http "https://a.example"]\n\tsslVerify = false\n', key: 'http.https://a.example.sslverify' },
    { file: 'config.worktree', text: '[credential]\n\thelper = /evil\n', key: 'credential.helper' },
  ])('refuses the merge without running it when the $file sets $key (ADR-0016)', async ({ file, text, key }) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-cfg-'));
    try {
      mkdirSync(path.join(dir, '.git'));
      writeFileSync(path.join(dir, '.git', 'config'), '[core]\n\tbare = false\n');
      writeFileSync(path.join(dir, '.git', file), text, { flag: 'a' });
      const spawner = fakeSpawner();
      const result = await runGit(dir, MERGE, spawner, locate);
      expect(result.ok || result.error).toMatchObject({ kind: 'rejected', args: MERGE });
      expect(result.ok || result.error.message).toContain(`sets ${key},`);
      expect(spawner).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'rev-parse fails', stdout: '', error: { code: 128, message: 'not a repo' } },
    { name: 'rev-parse prints one folder', stdout: '.git\n', error: null },
  ])('refuses the merge without running it when $name', async ({ stdout, error }) => {
    const spawner = vi.fn<Spawner>((_file, _args, _options, callback) =>
      callback(error && Object.assign(new Error(error.message), error), stdout, ''),
    );
    const result = await runGit(repoPath, MERGE, spawner, locate);
    expect(result.ok).toBe(false);
    expect(result.ok || result.error.args).toEqual(MERGE);
    expect(spawner).toHaveBeenCalledTimes(1);
  });

  it('adds the merge options to no other command', async () => {
    const spawner = fakeSpawner();
    await runGit(repoPath, ['remote', '-v'], spawner, locate);
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, 'remote', '-v']);
  });
});

describe('locateGit', () => {
  it('finds Homebrew git ahead of /usr/bin/git with the PATH an app gets from Finder', () => {
    const fs = fakeProgramFs({ executables: ['/usr/bin/git', '/opt/homebrew/bin/git'] });
    expect(locateGit({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, fs)).toBe('/opt/homebrew/bin/git');
  });

  it('returns null when there is no git', () => {
    expect(locateGit({ PATH: '/usr/bin' }, fakeProgramFs({ dirs: ['/usr/bin'] }))).toBeNull();
  });
});

describe('gitEnv', () => {
  it('drops inherited GIT_* variables and keeps the rest', () => {
    const env = gitEnv(
      {
        PATH: '/usr/bin',
        HOME: '/Users/me',
        GIT_DIR: '/elsewhere/.git',
        GIT_CONFIG_COUNT: '1',
        GIT_OPTIONAL_LOCKS: '1',
      },
      fakeProgramFs({ dirs: ['/usr/bin'] }),
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/me',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
    });
  });

  it('sets PATH to the search path, so git finds Homebrew helpers when opened from Finder', () => {
    const fs = fakeProgramFs({ dirs: ['/opt/homebrew/bin', '/usr/bin', '/bin'] });
    expect(gitEnv({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, fs).PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin');
  });
});

describe('runGit with a disallowed command', () => {
  it.each([
    [['fetch']],
    [['pull']],
    [['checkout', 'main']],
    [['commit', '-m', 'x']],
    [['reset', '--hard']],
    [['gc']],
    [['worktree', 'prune']],
    [['remote', 'add', 'x', 'y']],
    [['config', 'user.name', 'x']],
    [['config', '--unset', 'user.name']],
    [['remote', '-v', 'extra']],
    [['status', '--porcelain=v2', '--branch', '--ignored']],
    [['-c', 'core.x=y', 'status', '--porcelain=v2', '--branch']],
    [['--exec-path=/tmp', 'status', '--porcelain=v2', '--branch']],
    [['-C', '/x', 'status', '--porcelain=v2', '--branch']],
    [['fetch', '--quiet', '--no-recurse-submodules', '-x']],
    [['fetch', '--quiet', '--no-recurse-submodules', 'origin', '--prune']],
    [['config', '--local', '--get-all', 'credential.helper']],
  ])('rejects %j without spawning', async (args) => {
    const spawner = fakeSpawner();
    const result = await runGit(repoPath, args, spawner, locate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe('rejected');
    expect(spawner).not.toHaveBeenCalled();
  });

  it.each(RANGED_LOG_REJECTS)('rejects a ranged log with $name without spawning', async ({ args }) => {
    const spawner = fakeSpawner();
    const result = await runGit(repoPath, args, spawner, locate);
    expect(result.ok || result.error.kind).toBe('rejected');
    expect(spawner).not.toHaveBeenCalled();
  });

  it('rejects a relative repo path without spawning', async () => {
    const spawner = fakeSpawner();
    const result = await runGit('some/repo', ['remote', '-v'], spawner, locate);
    expect(result.ok || result.error.kind).toBe('rejected');
    expect(spawner).not.toHaveBeenCalled();
  });
});

describe('gitCallCount', () => {
  it('rises by 1 for an allowlisted call that spawns git once', async () => {
    const spawner = fakeSpawner(null, '/repo\n');
    const before = gitCallCount();
    await runGit(repoPath, ['rev-parse', '--show-toplevel'], spawner, locate);
    expect(spawner).toHaveBeenCalledTimes(1);
    expect(gitCallCount()).toBe(before + 1);
  });

  it('stays the same for a call the allowlist refuses', async () => {
    const spawner = fakeSpawner();
    const before = gitCallCount();
    const result = await runGit(repoPath, ['commit', '-m', 'x'], spawner, locate);
    expect(result.ok || result.error.kind).toBe('rejected');
    expect(gitCallCount()).toBe(before);
  });
});

describe('runGit errors', () => {
  it('returns not_found when git is missing', async () => {
    const spawner = fakeSpawner({ code: 'ENOENT', message: 'spawn git ENOENT' });
    const result = await runGit(repoPath, ['remote', '-v'], spawner, locate);
    expect(result.ok || result.error.kind).toBe('not_found');
  });

  it('returns spawn, not not_found, when the repo path is missing', async () => {
    const spawner = fakeSpawner({ code: 'ENOENT', message: 'spawn git ENOENT' });
    const missing = path.join(repoPath, 'repo-dashboard-no-such-dir');
    const result = await runGit(missing, ['remote', '-v'], spawner, locate);
    expect(result.ok || result.error.kind).toBe('spawn');
  });

  it('returns exit with stderr and code on a non-zero exit', async () => {
    const stderr = 'fatal: not a git repository\n';
    const spawner = fakeSpawner({ code: 128, message: 'Command failed' }, '', stderr);
    const result = await runGit(repoPath, ['remote', '-v'], spawner, locate);
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'exit', exitCode: 128, stderr, args: ['remote', '-v'] },
    });
  });

  it('reports the caller args when the git-dir lookup before status fails', async () => {
    const stderr = 'fatal: not a git repository\n';
    const spawner = vi.fn<Spawner>((_file, _args, _options, callback) =>
      callback(Object.assign(new Error('Command failed'), { code: 128 }), '', stderr),
    );
    const args = ['status', '--porcelain=v2', '--branch'];
    const result = await runGit(repoPath, args, spawner, locate);
    expect(result).toMatchObject({ ok: false, error: { kind: 'exit', stderr, args } });
    expect(spawner).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'no developer tools',
      git: '/usr/bin/git',
      stderr: 'xcode-select: note: No developer tools were found, requesting install.\n',
      kind: 'not_found',
    },
    {
      name: 'a missing developer folder',
      git: '/usr/bin/git',
      stderr:
        'xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun at: /Library/Developer/CommandLineTools/usr/bin/xcrun\n',
      kind: 'not_found',
    },
    {
      name: 'a developer folder without git',
      git: '/usr/bin/git',
      stderr: 'xcrun: error: unable to find utility "git", not a developer tool or in PATH\n',
      kind: 'not_found',
    },
    { name: 'an ordinary failure', git: '/usr/bin/git', stderr: 'fatal: not a git repository\n', kind: 'exit' },
    {
      name: 'the shim text from a git that is not the shim',
      git: GIT,
      stderr: 'xcrun: error: invalid active developer path (/x)\n',
      kind: 'exit',
    },
  ])('returns $kind when $git stops with $name', async ({ git, stderr, kind }) => {
    // For `status`, the failing call is the git-dir lookup that runs first.
    for (const args of [['remote', '-v'], ['status', '--porcelain=v2', '--branch']]) {
      const result = await runGit(repoPath, args, alwaysFails(stderr), () => git);
      expect(result).toMatchObject({ ok: false, error: { kind, stderr, exitCode: 1, args } });
    }
  });

  it('returns exit when the timeout kills git', async () => {
    const spawner = fakeSpawner({ killed: true, signal: 'SIGTERM', message: 'killed' });
    const result = await runGit(repoPath, ['remote', '-v'], spawner, locate);
    expect(result).toMatchObject({ ok: false, error: { kind: 'exit', exitCode: null } });
  });

  it('resolves with spawn when the spawner throws', async () => {
    const spawner = vi.fn<Spawner>(() => {
      throw new Error('boom');
    });
    const result = await runGit(repoPath, ['remote', '-v'], spawner, locate);
    expect(result).toMatchObject({ ok: false, error: { kind: 'spawn', message: 'boom' } });
  });

  it('returns not_found without spawning when no git is located', async () => {
    const spawner = fakeSpawner();
    const result = await runGit(repoPath, ['status', '--porcelain=v2', '--branch'], spawner, () => null);
    expect(result).toMatchObject({ ok: false, error: { kind: 'not_found', message: GIT_NOT_FOUND_MESSAGE } });
    expect(spawner).not.toHaveBeenCalled();
  });

  it('checks the allowlist before looking for git', async () => {
    const locateSpy = vi.fn(() => null);
    const result = await runGit(repoPath, ['fetch'], fakeSpawner(), locateSpy);
    expect(result.ok || result.error.kind).toBe('rejected');
    expect(locateSpy).not.toHaveBeenCalled();
  });
});

// Real child processes stand in for git: a shell script that counts its runs,
// prints the given stderr and exits with the given code. Fake `xcodebuild` and
// `sudo` on the child's PATH leave a marker if anything starts them.
describe.skipIf(process.platform === 'win32')('runGit with the Xcode licence not accepted (ADR-0031)', () => {
  const LICENCE_STDERR =
    "You have not agreed to the Xcode license agreements, please run 'sudo xcodebuild -license' from within a Terminal window to review and agree to the Xcode license agreements.\n";
  const ARGS = ['remote', '-v'];
  let root = '';
  let bin = '';
  let counter = '';
  let markers: string[] = [];

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-licence-'));
    bin = path.join(root, 'bin');
    mkdirSync(bin);
    counter = path.join(root, 'git-runs');
    markers = ['xcodebuild', 'sudo'].map((name) => {
      const marker = path.join(root, `${name}-ran`);
      writeFileSync(path.join(bin, name), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
      return marker;
    });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function fakeGit(stderr: string, exitCode = 1): string {
    const git = path.join(bin, 'git');
    const stderrFile = path.join(root, 'stderr.txt');
    writeFileSync(stderrFile, stderr);
    writeFileSync(counter, '');
    writeFileSync(git, `#!/bin/sh\necho run >> '${counter}'\ncat '${stderrFile}' >&2\nexit ${exitCode}\n`, {
      mode: 0o755,
    });
    return git;
  }

  // Runs the real execFile with the fake programs first on the child's PATH,
  // so a licence-accepting command started by name would find them.
  function recordingSpawner() {
    return vi.fn<Spawner>((file, args, options, callback) =>
      execFile(file, args, { ...options, env: { ...options.env, PATH: `${bin}${path.delimiter}${options.env.PATH ?? ''}` } }, callback),
    );
  }

  const gitRuns = () => readFileSync(counter, 'utf8').split('\n').filter(Boolean).length;

  async function enoentResult(): Promise<GitResult> {
    const result = await runGit(repoPath, ARGS, recordingSpawner(), () => path.join(root, 'no-such-git'));
    expect(result.ok || result.error.kind).toBe('not_found');
    return result;
  }

  it.each([
    { name: 'the older licence message', stderr: LICENCE_STDERR },
    {
      name: 'the newer licence message',
      stderr:
        'You have not agreed to the Xcode and Apple SDKs license. You must agree to the license below in order to use Xcode.\n',
    },
    { name: 'the licence message after leading whitespace', stderr: `\n  ${LICENCE_STDERR}` },
  ])(
    'returns, for $name from the fake git at <temp dir>/bin/git, the result of a git at <temp dir>/no-such-git that fails with ENOENT',
    async ({ stderr }) => {
      const git = fakeGit(stderr);
      const result = await runGit(repoPath, ARGS, recordingSpawner(), () => git);
      expect(result).toEqual(await enoentResult());
    },
  );

  it.each([
    { name: 'a remote line', stderr: `remote: ${LICENCE_STDERR}` },
    { name: 'a hook line before it', stderr: `hook output\n${LICENCE_STDERR}` },
    { name: 'a fatal error before it', stderr: `fatal: bad config\n${LICENCE_STDERR}` },
  ])(
    'keeps the per-repo exit result when the fake git at <temp dir>/bin/git prints the licence text inside $name',
    async ({ stderr }) => {
      const git = fakeGit(stderr);
      const result = await runGit(repoPath, ARGS, recordingSpawner(), () => git);
      expect(result).toEqual({
        ok: false,
        error: { kind: 'exit', message: 'git exited with code 1', args: ARGS, stderr, exitCode: 1 },
      });
    },
  );

  it.each([
    { name: 'the licence message', stderr: LICENCE_STDERR },
    {
      name: 'the licence message followed by a missing-tools message',
      stderr: `${LICENCE_STDERR}xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools)\n`,
    },
  ])('returns the ENOENT result when /usr/bin/git in a fake spawner prints $name', async ({ stderr }) => {
    const shim = () => '/usr/bin/git';
    const result = await runGit(repoPath, ARGS, fakeSpawner({ code: 1, message: 'Command failed' }, '', stderr), shim);
    const enoent = await runGit(repoPath, ARGS, fakeSpawner({ code: 'ENOENT', message: 'spawn git ENOENT' }), shim);
    expect(enoent.ok || enoent.error.kind).toBe('not_found');
    expect(result).toEqual(enoent);
  });

  it('returns the missing-git result for the licence message from a fake git at <temp dir>/bin/git, not /usr/bin/git', async () => {
    const git = fakeGit(LICENCE_STDERR);
    expect(git).toBe(path.join(root, 'bin', 'git'));
    const result = await runGit(repoPath, ARGS, recordingSpawner(), () => git);
    expect(result).toEqual({
      ok: false,
      error: { kind: 'not_found', message: GIT_NOT_FOUND_MESSAGE, args: ARGS, stderr: '', exitCode: null },
    });
  });

  it('runs the fake git at <temp dir>/bin/git once and starts no licence-accepting command after the licence failure', async () => {
    const git = fakeGit(LICENCE_STDERR);
    const spawner = recordingSpawner();
    await runGit(repoPath, ARGS, spawner, () => git);
    expect(gitRuns()).toBe(1);
    expect(spawner.mock.calls.map(([file]) => file)).toEqual([git]);
    expect(markers.filter(existsSync)).toEqual([]);
  });

  it('keeps the per-repo exit result for other stderr from the fake git at <temp dir>/bin/git', async () => {
    const stderr = 'fatal: not a git repository\n';
    const git = fakeGit(stderr, 128);
    const result = await runGit(repoPath, ARGS, recordingSpawner(), () => git);
    expect(result).toEqual({
      ok: false,
      error: { kind: 'exit', message: 'git exited with code 128', args: ARGS, stderr, exitCode: 128 },
    });
  });

  it('keeps a successful run when the fake git at <temp dir>/bin/git exits 0 with the licence text on stderr', async () => {
    const git = fakeGit(LICENCE_STDERR, 0);
    await expect(runGit(repoPath, ARGS, recordingSpawner(), () => git)).resolves.toEqual({ ok: true, stdout: '' });
  });

  it('keeps the signal result when /opt/homebrew/bin/git, stopped by SIGKILL in a fake spawner, printed the licence text', async () => {
    const spawner = fakeSpawner({ killed: true, signal: 'SIGKILL', message: 'killed' }, '', LICENCE_STDERR);
    const result = await runGit(repoPath, ARGS, spawner, locate);
    expect(result).toMatchObject({ ok: false, error: { kind: 'exit', message: 'git was stopped by SIGKILL' } });
  });
});

// A synchronous git call blocks the event loop, so Vitest's test timeout
// can't stop it. Without this cap, one hung git call stalls the whole run.
const SYNC_GIT_TIMEOUT_MS = 20_000;

/** Runs plain git and returns its stdout as text, or '' when stdout is ignored. */
function gitSync(
  args: readonly string[],
  options: Omit<ExecFileSyncOptions, 'encoding' | 'timeout'> = {},
  exec: typeof execFileSync = execFileSync,
): string {
  const stdout = exec('git', args, { ...options, encoding: 'utf8', timeout: SYNC_GIT_TIMEOUT_MS });
  return typeof stdout === 'string' ? stdout : '';
}

describe('gitSync', () => {
  it.for([
    { name: 'stdout ignored', options: { cwd: '/r', stdio: 'ignore' as const }, stdout: null, expected: '' },
    { name: 'stdout read', options: { cwd: '/r', env: { A: '1' } }, stdout: 'abc\n', expected: 'abc\n' },
    { name: 'input on stdin', options: { input: 'body' }, stdout: 'sha\n', expected: 'sha\n' },
  ])('caps the call and passes options through with $name', ({ options, stdout, expected }) => {
    const exec = vi.fn(() => stdout);
    expect(gitSync(['status'], options, exec as unknown as typeof execFileSync)).toBe(expected);
    expect(exec).toHaveBeenCalledWith('git', ['status'], { ...options, encoding: 'utf8', timeout: SYNC_GIT_TIMEOUT_MS });
  });
});

function hasGit(): boolean {
  try {
    gitSync(['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Vitest runs the factory of a skipped `describe` to collect its tests, so
// anything that spawns git must run inside a test or hook, not in the factory.
let noLazyFetch: boolean | undefined;
function gitHonoursNoLazyFetch(readVersion = () => gitSync(['--version'], { env: gitEnv() })): boolean {
  if (noLazyFetch !== undefined) return noLazyFetch;
  let version = '';
  try {
    version = readVersion();
  } catch {
    // No git: report false rather than crash.
  }
  // GIT_NO_LAZY_FETCH only works from git 2.45.
  const [major = 0, minor = 0] = (/git version (\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);
  noLazyFetch = major > 2 || (major === 2 && minor >= 45);
  return noLazyFetch;
}

describe('gitHonoursNoLazyFetch', () => {
  it.for([
    { name: 'git is missing', readVersion: () => { throw new Error('spawn git ENOENT'); }, expected: false },
    { name: 'git 2.44', readVersion: () => 'git version 2.44.1\n', expected: false },
    { name: 'git 2.45', readVersion: () => 'git version 2.45.0\n', expected: true },
    { name: 'git 3.0', readVersion: () => 'git version 3.0.0\n', expected: true },
    { name: 'unparsable output', readVersion: () => 'nonsense', expected: false },
  ])('returns $expected when $name', ({ readVersion, expected }) => {
    noLazyFetch = undefined;
    try {
      expect(gitHonoursNoLazyFetch(readVersion)).toBe(expected);
    } finally {
      noLazyFetch = undefined;
    }
  });
});

describe.skipIf(!hasGit())('runGit against a real repo', () => {
  let dir = '';

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-'));
    const git = (...args: string[]) => gitSync(args, { cwd: dir, stdio: 'ignore', env: gitEnv() });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('counts one git process for a rev-parse in a real repo', async () => {
    const before = gitCallCount();
    const result = await runGit(dir, ['rev-parse', '--show-toplevel']);
    expect(result.ok).toBe(true);
    expect(gitCallCount()).toBe(before + 1);
  });

  it('reads status and the last commit', async () => {
    const status = await runGit(dir, ['status', '--porcelain=v2', '--branch']);
    expect(status.ok && status.stdout).toContain('# branch.head main');

    const log = await runGit(dir, ['log', '-1', '--format=%s']);
    expect(log.ok && log.stdout.trim()).toBe('first');
  });

  it.skipIf(process.platform === 'win32')(
    'does not run a core.fsmonitor command from the repo config',
    async () => {
      const marker = path.join(dir, 'fsmonitor-ran');
      const hook = path.join(dir, 'fsmonitor.sh');
      writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
      gitSync(['config', 'core.fsmonitor', hook], { cwd: dir, env: gitEnv() });
      try {
        const status = await runGit(dir, ['status', '--porcelain=v2', '--branch']);
        expect(status.ok).toBe(true);
        expect(existsSync(marker)).toBe(false);
      } finally {
        gitSync(['config', '--unset', 'core.fsmonitor'], { cwd: dir, env: gitEnv() });
        rmSync(hook, { force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not run gpg.program from the repo config when log.showSignature is on',
    async () => {
      const repo = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-sig-'));
      const git = (...args: string[]) => gitSync(args, { cwd: repo, env: gitEnv() });
      try {
        git('init', '-q', '-b', 'main');
        // A commit with a signature header, so `git log` has something to verify.
        const tree = git('write-tree').trim();
        const body = [
          `tree ${tree}`,
          'author T <t@example.com> 0 +0000',
          'committer T <t@example.com> 0 +0000',
          'gpgsig -----BEGIN PGP SIGNATURE-----',
          ' ',
          ' AAAA',
          ' -----END PGP SIGNATURE-----',
          '',
          'signed',
          '',
        ].join('\n');
        const commit = gitSync(['hash-object', '-t', 'commit', '-w', '--stdin'], {
          cwd: repo,
          env: gitEnv(),
          input: body,
        }).trim();
        git('update-ref', 'refs/heads/main', commit);

        const marker = path.join(repo, 'gpg-ran');
        const gpg = path.join(repo, 'gpg.sh');
        writeFileSync(gpg, `#!/bin/sh\ntouch '${marker}'\ncat >/dev/null\n`, { mode: 0o755 });
        git('config', 'log.showSignature', 'true');
        git('config', 'gpg.program', gpg);

        const log = await runGit(repo, ['log', '-1', '--format=%s']);
        expect(log.ok && log.stdout.trim()).toBe('signed');
        expect(existsSync(marker)).toBe(false);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not run clean or process filters from the repo config',
    async () => {
      const repo = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-filter-'));
      const git = (...args: string[]) => gitSync(args, { cwd: repo, env: gitEnv(), stdio: 'ignore' });
      try {
        git('init', '-q', '-b', 'main');
        for (const file of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(path.join(repo, file), 'one\n');
        git('add', '.');
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'first');

        const markers = ['x', 'y', 'z'].map((name) => path.join(repo, `filter-${name}-ran`));
        markers.forEach((marker, i) => {
          writeFileSync(path.join(repo, `filter${i}.sh`), `#!/bin/sh\ntouch '${marker}'\ncat\n`, {
            mode: 0o755,
          });
        });
        writeFileSync(path.join(repo, '.gitattributes'), 'a.txt filter=x\n');
        writeFileSync(path.join(repo, '.git', 'info', 'attributes'), 'b.txt filter=y\nc.txt filter=z\n');
        git('config', 'filter.x.clean', path.join(repo, 'filter0.sh'));
        git('config', 'filter.y.process', path.join(repo, 'filter1.sh'));
        // A filter defined in an included file.
        writeFileSync(
          path.join(repo, '.git', 'extra.cfg'),
          `[filter "z"]\n\tclean = ${path.join(repo, 'filter2.sh')}\n`,
        );
        git('config', 'include.path', 'extra.cfg');
        for (const file of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(path.join(repo, file), 'two\n');

        const status = await runGit(repo, ['status', '--porcelain=v2', '--branch']);
        expect(markers.filter(existsSync)).toEqual([]);
        expect(status.ok).toBe(true);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not run filters from the common config or config.worktree in a linked worktree',
    async () => {
      const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-wt-filter-')));
      const repo = path.join(root, 'main');
      const tree = path.join(root, 'feature');
      const git = (cwd: string, ...args: string[]) => gitSync(args, { cwd, env: gitEnv(), stdio: 'ignore' });
      try {
        mkdirSync(repo);
        git(repo, 'init', '-q', '-b', 'main');
        for (const file of ['a.txt', 'b.txt']) writeFileSync(path.join(repo, file), 'one\n');
        writeFileSync(path.join(repo, '.gitattributes'), 'a.txt filter=common\nb.txt filter=own\n');
        git(repo, 'add', '.');
        git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'first');
        git(repo, 'worktree', 'add', '-q', '-b', 'feature', tree);

        const markers = ['common', 'own'].map((name) => path.join(root, `filter-${name}-ran`));
        markers.forEach((marker, i) => {
          writeFileSync(path.join(root, `filter${i}.sh`), `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
        });
        // `common` lives in the main repo's config, which a linked worktree
        // shares. `own` lives in the worktree's own config.worktree.
        git(repo, 'config', 'filter.common.clean', path.join(root, 'filter0.sh'));
        git(repo, 'config', 'extensions.worktreeConfig', 'true');
        git(tree, 'config', '--worktree', 'filter.own.clean', path.join(root, 'filter1.sh'));
        for (const file of ['a.txt', 'b.txt']) writeFileSync(path.join(tree, file), 'two\n');

        // Plain git runs both filters, so the test would catch a missed one.
        gitSync(['status', '--porcelain'], { cwd: tree, env: gitEnv(), stdio: 'ignore' });
        expect(markers.filter(existsSync)).toEqual(markers);
        markers.forEach((marker) => rmSync(marker));

        const status = await runGit(tree, ['status', '--porcelain=v2', '--branch']);
        expect(status.ok).toBe(true);
        expect(markers.filter(existsSync)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not run a filter defined in a submodule config',
    async () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-sub-'));
      const upstream = path.join(root, 'upstream');
      const repo = path.join(root, 'super');
      const git = (cwd: string, ...args: string[]) => gitSync(args, { cwd, env: gitEnv(), stdio: 'ignore' });
      const commit = (cwd: string) =>
        git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'first');
      try {
        for (const dir of [upstream, repo]) {
          mkdirSync(dir);
          git(dir, 'init', '-q', '-b', 'main');
        }
        writeFileSync(path.join(upstream, 'a.txt'), 'one\n');
        git(upstream, 'add', '.');
        commit(upstream);
        git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', upstream, 'sub');
        commit(repo);

        const marker = path.join(root, 'filter-ran');
        const filter = path.join(root, 'filter.sh');
        writeFileSync(filter, `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
        const subConfig = path.join(repo, '.git', 'modules', 'sub', 'config');
        git(repo, 'config', '-f', subConfig, 'filter.evil.clean', filter);
        const sub = path.join(repo, 'sub');
        writeFileSync(path.join(sub, '.gitattributes'), '* filter=evil\n');
        writeFileSync(path.join(sub, 'a.txt'), 'two\n');
        // Asks git to look inside the submodule even when diff config says not to.
        git(repo, 'config', 'submodule.sub.ignore', 'none');

        const status = await runGit(repo, ['status', '--porcelain=v2', '--branch']);
        expect(status.ok).toBe(true);
        expect(existsSync(marker)).toBe(false);

        // A submodule HEAD that no longer matches the recorded commit still shows.
        git(sub, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'second');
        const moved = await runGit(repo, ['status', '--porcelain=v2', '--branch']);
        expect(moved.ok && moved.stdout).toMatch(/^1 \.M SC\.\. .* sub$/m);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  // A hostile config marks a remote as a promisor, so git fetches a missing
  // object from it on demand. Each row names a transport that would run a
  // program the repo picks, and turns that transport back on in repo config.
  // `protocolBlocks` says whether ADR-0011's options alone stop the row; the
  // remote helper row relies on GIT_NO_LAZY_FETCH (ADR-0012) alone.
  const RANGED = ['log', '--no-show-signature', `--format=${COMMIT_LOG_FORMAT}`, '--max-count=100'];
  it.skipIf(process.platform === 'win32').for([
    {
      name: 'a remote helper',
      remote: () => [
        ['remote.origin.url', 'evil::x'],
        ['protocol.evil.allow', 'always'],
      ],
      args: [...RANGED, 'HEAD..@{upstream}'],
      protocolBlocks: false,
    },
    {
      name: 'ssh with core.sshCommand',
      remote: (script: string) => [
        ['remote.origin.url', 'ssh://example.invalid/x'],
        ['core.sshCommand', script],
        ['protocol.ssh.allow', 'always'],
      ],
      args: [...RANGED, 'HEAD..@{upstream}'],
    },
    {
      name: 'ext::',
      remote: (script: string) => [
        ['remote.origin.url', `ext::${script} %S`],
        ['protocol.ext.allow', 'always'],
      ],
      args: [...RANGED, 'HEAD..@{upstream}'],
    },
    {
      name: 'a local path with remote.origin.uploadpack',
      remote: (script: string) => [
        ['remote.origin.url', '/nonexistent/remote'],
        ['remote.origin.uploadpack', script],
        ['protocol.file.allow', 'always'],
      ],
      args: [...RANGED, '@{upstream}..HEAD'],
    },
    {
      name: 'git:// with core.gitProxy',
      remote: (script: string) => [
        ['remote.origin.url', 'git://example.invalid/x'],
        ['core.gitProxy', script],
        ['protocol.git.allow', 'always'],
      ],
      args: [...RANGED, 'HEAD..@{upstream}'],
    },
    {
      name: 'ssh, from log -1',
      remote: (script: string) => [
        ['remote.origin.url', 'ssh://example.invalid/x'],
        ['core.sshCommand', script],
        ['protocol.ssh.allow', 'always'],
      ],
      args: ['log', '-1', '--format=%s'],
    },
  ])('does not lazily fetch a missing object over $name', async ({ remote, args, protocolBlocks = true }, { skip }) => {
    const honoursNoLazyFetch = gitHonoursNoLazyFetch();
    if (!protocolBlocks && !honoursNoLazyFetch) skip('needs git 2.45 or later');
    const root = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-promisor-'));
    const repo = path.join(root, 'repo');
    const git = (...gitArgs: string[]) => gitSync(gitArgs, { cwd: repo, env: gitEnv() });
    const commit = (message: string) => {
      git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', message);
      return git('rev-parse', 'HEAD').trim();
    };
    try {
      mkdirSync(repo);
      git('init', '-q', '-b', 'main');
      const base = commit('base');
      const tip = commit('tip');
      // The upstream is one commit past HEAD for `HEAD..@{upstream}`, and HEAD
      // is one past the upstream for `@{upstream}..HEAD`; `log -1` reads HEAD.
      const upstreamAhead = args.includes('HEAD..@{upstream}');
      git('update-ref', 'refs/remotes/origin/main', upstreamAhead ? tip : base);
      git('update-ref', 'refs/heads/main', upstreamAhead ? base : tip);
      const marker = path.join(root, 'program-ran');
      const script = path.join(root, 'evil.sh');
      writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
      // git finds the `evil::` helper as `git-remote-evil` on PATH.
      const bin = path.join(root, 'bin');
      mkdirSync(bin);
      writeFileSync(path.join(bin, 'git-remote-evil'), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
      const withBin = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, PATH: `${bin}${path.delimiter}${env.PATH ?? ''}` });
      for (const [key, value] of [
        ['core.repositoryformatversion', '1'],
        ['extensions.partialClone', 'origin'],
        ['remote.origin.promisor', 'true'],
        ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
        ['branch.main.remote', 'origin'],
        ['branch.main.merge', 'refs/heads/main'],
        ...remote(script),
      ] as [string, string][]) {
        git('config', key, value);
      }
      rmSync(path.join(repo, '.git', 'objects', tip.slice(0, 2), tip.slice(2)));

      // Plain git, without runGit's options or GIT_NO_LAZY_FETCH, proves the
      // repo really runs the planted program.
      const { GIT_NO_LAZY_FETCH: _, ...plainEnv } = withBin(gitEnv());
      // git must fail on its own; a hit of the gitSync cap proves nothing.
      const plainGit = (env: NodeJS.ProcessEnv) => {
        const error = (() => {
          try {
            gitSync(args, { cwd: repo, env, stdio: 'ignore' });
          } catch (thrown) {
            return thrown as NodeJS.ErrnoException;
          }
        })();
        expect(error).toBeDefined();
        expect(error?.code).not.toBe('ETIMEDOUT');
      };
      plainGit(plainEnv);
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);

      // runGit through the real git. Where the protocol options should hold
      // on their own, the spawner drops GIT_NO_LAZY_FETCH so only they act.
      const spawner: Spawner = (file, gitArgs, options, callback) => {
        const env = withBin(options.env);
        if (protocolBlocks) delete env.GIT_NO_LAZY_FETCH;
        return execFile(file, gitArgs, { ...options, env }, callback);
      };
      const result = await runGit(repo, args, spawner);
      expect(result.ok).toBe(false);
      expect(existsSync(marker)).toBe(false);

      // GIT_NO_LAZY_FETCH on its own, with none of runGit's -c options.
      if (honoursNoLazyFetch) {
        plainGit({ ...plainEnv, GIT_NO_LAZY_FETCH: '1' });
        expect(existsSync(marker)).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns exit with stderr outside a repo', async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-plain-'));
    try {
      const result = await runGit(outside, ['rev-parse', '--show-toplevel']);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe('exit');
        expect(result.error.stderr).toMatch(/not a git repository/);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
