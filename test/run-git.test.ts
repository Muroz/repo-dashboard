import { execFileSync } from 'node:child_process';
import type { ExecFileException } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { gitEnv, runGit, type Spawner } from '../src/main/git/runGit';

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

const FORCED = ['-c', 'core.fsmonitor=', '-c', 'log.showSignature=false'];

describe('runGit with an allowed command', () => {
  it('spawns git with no shell, the repo as cwd and the lock-free env', async () => {
    const spawner = fakeSpawner(null, '# branch.head main\n');
    const args = ['status', '--porcelain=v2', '--branch'];

    const result = await runGit(repoPath, args, spawner);

    expect(result).toEqual({ ok: true, stdout: '# branch.head main\n' });
    expect(spawner).toHaveBeenCalledTimes(2);
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, 'rev-parse', '--git-dir', '--git-common-dir']);
    const [file, passedArgs, options] = spawner.mock.calls[1]!;
    expect(file).toBe('git');
    expect(passedArgs).toEqual([...FORCED, 'status', '--ignore-submodules=dirty', '--porcelain=v2', '--branch']);
    expect(options.cwd).toBe(repoPath);
    expect(options.shell).toBe(false);
    expect(options.env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(options.env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('turns off signature checks for log', async () => {
    const spawner = fakeSpawner(null, 'first\n');
    const args = ['log', '-1', '--format=%s'];
    await runGit(repoPath, args, spawner);
    expect(spawner).toHaveBeenCalledTimes(1);
    expect(spawner.mock.calls[0]![1]).toEqual([...FORCED, ...args]);
  });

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

      await runGit(dir, ['status', '--porcelain=v2', '--branch'], spawner);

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
      const result = await runGit(dir, ['status', '--porcelain=v2', '--branch'], spawner);
      expect(result.ok || result.error.kind).toBe('rejected');
      expect(spawner).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('gitEnv', () => {
  it('drops inherited GIT_* variables and keeps the rest', () => {
    const env = gitEnv({
      PATH: '/usr/bin',
      GIT_DIR: '/elsewhere/.git',
      GIT_CONFIG_COUNT: '1',
      GIT_OPTIONAL_LOCKS: '1',
    });
    expect(env).toEqual({ PATH: '/usr/bin', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' });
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
  ])('rejects %j without spawning', async (args) => {
    const spawner = fakeSpawner();
    const result = await runGit(repoPath, args, spawner);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe('rejected');
    expect(spawner).not.toHaveBeenCalled();
  });

  it('rejects a relative repo path without spawning', async () => {
    const spawner = fakeSpawner();
    const result = await runGit('some/repo', ['remote', '-v'], spawner);
    expect(result.ok || result.error.kind).toBe('rejected');
    expect(spawner).not.toHaveBeenCalled();
  });
});

describe('runGit errors', () => {
  it('returns not_found when git is missing', async () => {
    const spawner = fakeSpawner({ code: 'ENOENT', message: 'spawn git ENOENT' });
    const result = await runGit(repoPath, ['remote', '-v'], spawner);
    expect(result.ok || result.error.kind).toBe('not_found');
  });

  it('returns spawn, not not_found, when the repo path is missing', async () => {
    const spawner = fakeSpawner({ code: 'ENOENT', message: 'spawn git ENOENT' });
    const missing = path.join(repoPath, 'repo-dashboard-no-such-dir');
    const result = await runGit(missing, ['remote', '-v'], spawner);
    expect(result.ok || result.error.kind).toBe('spawn');
  });

  it('returns exit with stderr and code on a non-zero exit', async () => {
    const stderr = 'fatal: not a git repository\n';
    const spawner = fakeSpawner({ code: 128, message: 'Command failed' }, '', stderr);
    const result = await runGit(repoPath, ['remote', '-v'], spawner);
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
    const result = await runGit(repoPath, args, spawner);
    expect(result).toMatchObject({ ok: false, error: { kind: 'exit', stderr, args } });
    expect(spawner).toHaveBeenCalledTimes(1);
  });

  it('returns exit when the timeout kills git', async () => {
    const spawner = fakeSpawner({ killed: true, signal: 'SIGTERM', message: 'killed' });
    const result = await runGit(repoPath, ['remote', '-v'], spawner);
    expect(result).toMatchObject({ ok: false, error: { kind: 'exit', exitCode: null } });
  });

  it('resolves with spawn when the spawner throws', async () => {
    const spawner = vi.fn<Spawner>(() => {
      throw new Error('boom');
    });
    const result = await runGit(repoPath, ['remote', '-v'], spawner);
    expect(result).toMatchObject({ ok: false, error: { kind: 'spawn', message: 'boom' } });
  });

  it('resolves rather than rejects when the real git binary is missing', async () => {
    const original = process.env.PATH;
    process.env.PATH = path.join(repoPath, 'repo-dashboard-empty-path');
    try {
      const result = await runGit(repoPath, ['remote', '-v']);
      expect(result.ok || result.error.kind).toBe('not_found');
    } finally {
      process.env.PATH = original;
    }
  });
});

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasGit())('runGit against a real repo', () => {
  let dir = '';

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, stdio: 'ignore', env: gitEnv() });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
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
      execFileSync('git', ['config', 'core.fsmonitor', hook], { cwd: dir, env: gitEnv() });
      try {
        const status = await runGit(dir, ['status', '--porcelain=v2', '--branch']);
        expect(status.ok).toBe(true);
        expect(existsSync(marker)).toBe(false);
      } finally {
        execFileSync('git', ['config', '--unset', 'core.fsmonitor'], { cwd: dir, env: gitEnv() });
        rmSync(hook, { force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not run gpg.program from the repo config when log.showSignature is on',
    async () => {
      const repo = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-sig-'));
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env: gitEnv(), encoding: 'utf8' });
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
        const commit = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
          cwd: repo,
          env: gitEnv(),
          input: body,
          encoding: 'utf8',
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
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, env: gitEnv(), stdio: 'ignore' });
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
    'does not run a filter defined in a submodule config',
    async () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-sub-'));
      const upstream = path.join(root, 'upstream');
      const repo = path.join(root, 'super');
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd, env: gitEnv(), stdio: 'ignore' });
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
