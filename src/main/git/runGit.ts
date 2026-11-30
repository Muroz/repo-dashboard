// The app's only way to run git (ADR-0001). It spawns the system `git` binary
// with no shell, and only for the read-only argument lists in `allowlist.ts`.
// `scripts/check-git-boundaries.mts` fails the build if any other module in
// the repo, outside a short list of tests, imports `child_process`.

import { execFile, type ExecFileException } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { E2E_GIT_LOG, e2eLogger } from '../e2eLog';
import { buildSearchPath, realFs, resolveProgram, type ProgramFs } from '../programPath';
import { validateGitArgs } from './allowlist';
import { collectFilterNames } from './repoFilters';

export const GIT_NOT_FOUND_MESSAGE =
  'git was not found. Install it with `xcode-select --install` or `brew install git`, then refresh.';

/**
 * Thrown by callers that turn a `not_found` result into an exception, so a
 * scan can tell a missing git apart from one repo's failure.
 */
export class GitNotFoundError extends Error {
  constructor() {
    super(GIT_NOT_FOUND_MESSAGE);
    this.name = 'GitNotFoundError';
  }
}

/** Returns the absolute path of the git that `runGit` would run, or `null`. */
export function locateGit(env: NodeJS.ProcessEnv = process.env, fs: ProgramFs = realFs): string | null {
  return resolveProgram('git', env, fs);
}

export type GitErrorKind =
  /** The allowlist refused the arguments, or the repo path is not absolute. Nothing ran. */
  | 'rejected'
  /** No `git` binary on the search path from `programPath.ts`. */
  | 'not_found'
  /** git ran and exited non-zero, or was killed by the timeout. */
  | 'exit'
  /** The process could not start or its output overflowed the buffer. */
  | 'spawn';

export interface GitError {
  kind: GitErrorKind;
  message: string;
  args: readonly string[];
  stderr: string;
  /** `null` when git never ran or a signal ended it. */
  exitCode: number | null;
}

export type GitResult = { ok: true; stdout: string } | { ok: false; error: GitError };

export interface SpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  shell: false;
  encoding: 'utf8';
  maxBuffer: number;
  timeout: number;
  windowsHide: true;
}

/** Same calling shape as `execFile`, so tests can pass a fake. */
export type Spawner = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
) => unknown;

const defaultSpawner: Spawner = (file, args, options, callback) =>
  execFile(file, args, options, callback);

// `git status` in a large repo can print several MB.
const MAX_BUFFER = 32 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/**
 * Builds the child environment. It drops every inherited `GIT_*` variable:
 * `GIT_DIR`, `GIT_WORK_TREE` and `GIT_CONFIG_*` would point git at another
 * repo or inject config, just as the `-c` and `--git-dir` options the
 * allowlist rejects would.
 */
export function gitEnv(base: NodeJS.ProcessEnv = process.env, fs: ProgramFs = realFs): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (!key.toUpperCase().startsWith('GIT_')) env[key] = value;
  }
  // git starts helpers such as `ssh` and `git-*` commands by name, so give it
  // the same folders `locateGit` searched.
  env.PATH = buildSearchPath(base, fs).join(path.delimiter);
  // Stops `git status` from taking index.lock to refresh the index, so a
  // scan never writes to .git or races the user's own git commands.
  env.GIT_OPTIONAL_LOCKS = '0';
  // Makes git fail instead of waiting for a username or password that the
  // app has no terminal to supply.
  env.GIT_TERMINAL_PROMPT = '0';
  // Turns off promisor lazy fetch from git 2.45, including through a remote
  // helper that the protocol blocks below do not name (ADR-0012).
  env.GIT_NO_LAZY_FETCH = '1';
  return env;
}

// A scanned repo's own .git/config can name commands that read-only git
// commands then run. A `-c` option beats repo config. The allowlist still
// refuses `-c` from callers; only runGit adds these.
// - core.fsmonitor: `git status` runs it. The empty value turns fsmonitor off
//   in every git version: older ones read it as "no hook", 2.36 and later read
//   it as false.
// - log.showSignature: makes `git log` run gpg.program on signed commits.
// - protocol.*: a repo that names a promisor remote makes any command that
//   reads a missing object fetch it, through a transport that can run a
//   program the repo names, such as core.sshCommand for ssh, core.gitProxy
//   for git://, the `ext::` command, remote.<name>.uploadpack for a local
//   path or credential.helper for http(s). These options make git refuse to
//   connect, in every git version the app supports; `GIT_NO_LAZY_FETCH` only
//   works from git 2.45. A repo's `protocol.<name>.allow` beats
//   `protocol.allow`, so each built-in transport is named too (ADR-0011).
const BLOCKED_PROTOCOLS = ['ext', 'file', 'ssh', 'git', 'http', 'https', 'ftp', 'ftps'] as const;
const FORCED_CONFIG = [
  '-c',
  'core.fsmonitor=',
  '-c',
  'log.showSignature=false',
  '-c',
  'protocol.allow=never',
  ...BLOCKED_PROTOCOLS.flatMap((name) => ['-c', `protocol.${name}.allow=never`]),
] as const;

const GIT_DIRS = ['rev-parse', '--git-dir', '--git-common-dir'] as const;

// Apple's /usr/bin/git is a shim that runs the git inside the Command Line
// Tools or Xcode. With neither installed, or with the active developer folder
// gone, the shim exits non-zero with one of these messages instead of running
// git, so the scan treats it as a missing git.
const SHIM_GIT = '/usr/bin/git';
const SHIM_MISSING_TOOLS = [
  'xcode-select: note: No developer tools were found',
  'xcrun: error: invalid active developer path',
  'xcrun: error: unable to find utility "git"',
] as const;

function isShimWithoutTools(git: string, stderr: string): boolean {
  return git === SHIM_GIT && SHIM_MISSING_TOOLS.some((text) => stderr.includes(text));
}

/**
 * Builds `-c` options that switch off every filter driver the repo's own
 * config defines (see `repoFilters.ts`). An empty `clean`, `smudge` or
 * `process` makes git skip the filter, and `required=false` stops it failing
 * the command instead. Fails on a name that `-c` cannot express.
 */
async function filterOverrides(
  repoPath: string,
  args: readonly string[],
  spawner: Spawner,
  git: string,
): Promise<{ ok: true; options: string[] } | { ok: false; result: GitResult }> {
  const dirs = await runGit(repoPath, GIT_DIRS, spawner, () => git);
  // Report the failure against the caller's command, not the inner rev-parse.
  if (!dirs.ok) return { ok: false, result: { ok: false, error: { ...dirs.error, args } } };
  const lines = dirs.stdout.split('\n').filter(Boolean);
  if (lines.length !== 2) {
    return { ok: false, result: failure('spawn', 'rev-parse did not print the git dirs', args) };
  }
  const [gitDir, commonDir] = lines.map((dir) => path.resolve(repoPath, dir)) as [string, string];

  const names = await collectFilterNames([
    path.join(commonDir, 'config'),
    // Per-worktree config, read when extensions.worktreeConfig is on.
    path.join(gitDir, 'config.worktree'),
  ]);
  const options: string[] = [];
  for (const name of names) {
    // git splits `-c` at the first `=`, and the key cannot hold a line break.
    if (/[=\0\r\n]/.test(name)) {
      return {
        ok: false,
        result: failure('rejected', `cannot switch off filter ${JSON.stringify(name)}`, args),
      };
    }
    for (const key of ['clean', 'smudge', 'process']) options.push('-c', `filter.${name}.${key}=`);
    options.push('-c', `filter.${name}.required=false`);
  }
  return { ok: true, options };
}

function failure(
  kind: GitErrorKind,
  message: string,
  args: readonly string[],
  stderr = '',
  exitCode: number | null = null,
): GitResult {
  return { ok: false, error: { kind, message, args, stderr, exitCode } };
}

/**
 * Runs one allowlisted git command in `repoPath`. It never rejects. `locate`
 * finds the git binary; tests pass a fake.
 */
export async function runGit(
  repoPath: string,
  args: readonly string[],
  spawner: Spawner = defaultSpawner,
  locate: () => string | null = locateGit,
): Promise<GitResult> {
  const fail = (
    kind: GitErrorKind,
    message: string,
    stderr = '',
    exitCode: number | null = null,
  ): GitResult => failure(kind, message, args, stderr, exitCode);

  const check = validateGitArgs(args);
  if (!check.ok) return fail('rejected', check.reason);
  // A relative path would resolve against the app's own working directory.
  if (!path.isAbsolute(repoPath)) {
    return fail('rejected', `repo path must be absolute: ${repoPath}`);
  }
  // `locateGit` returns an absolute path from absolute folders only, so
  // `execFile` does no lookup of its own and a relative PATH entry such as `.`
  // can't pick a git inside the scanned repo.
  const git = locate();
  if (git === null) return fail('not_found', GIT_NOT_FOUND_MESSAGE);

  let filterOptions: string[] = [];
  let gitArgs = args;
  if (args[0] === 'status') {
    const overrides = await filterOverrides(repoPath, args, spawner, git);
    if (!overrides.ok) return overrides.result;
    filterOptions = overrides.options;
    // filterOverrides reads only the superproject's config, so a submodule
    // could still run its own filters. With `dirty`, status compares each
    // submodule's HEAD with the commit the superproject records but never
    // checks the submodule's work tree. Unlike `-c diff.ignoreSubmodules`, a
    // repo's `submodule.<name>.ignore` cannot override the command-line flag.
    gitArgs = ['status', '--ignore-submodules=dirty', ...args.slice(1)];
  }

  const options: SpawnOptions = {
    cwd: repoPath,
    env: gitEnv(),
    shell: false,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    timeout: TIMEOUT_MS,
    windowsHide: true,
  };

  const argv = [...FORCED_CONFIG, ...filterOptions, ...gitArgs];
  // Logged after the allowlist check and with the forced options, so the
  // end-to-end test sees exactly what reaches the binary.
  e2eLogger(process.env[E2E_GIT_LOG])?.({ argv, GIT_OPTIONAL_LOCKS: options.env.GIT_OPTIONAL_LOCKS ?? null });

  return new Promise((resolve) => {
    try {
      spawner(git, argv, options, (error, stdout, stderr) => {
        if (!error) {
          resolve({ ok: true, stdout });
        } else if (typeof error.code === 'number' && isShimWithoutTools(git, stderr)) {
          resolve(fail('not_found', GIT_NOT_FOUND_MESSAGE, stderr, error.code));
        } else if (typeof error.code === 'number') {
          resolve(fail('exit', `git exited with code ${error.code}`, stderr, error.code));
        } else if (error.killed || error.signal) {
          resolve(fail('exit', `git was stopped by ${error.signal ?? 'a signal'}`, stderr));
        } else if (error.code === 'ENOENT') {
          // Node also reports ENOENT when the cwd is missing, not just git.
          resolve(
            existsSync(repoPath)
              ? fail('not_found', GIT_NOT_FOUND_MESSAGE, stderr)
              : fail('spawn', `repo path does not exist: ${repoPath}`, stderr),
          );
        } else {
          resolve(fail('spawn', error.message, stderr));
        }
      });
    } catch (error) {
      resolve(fail('spawn', error instanceof Error ? error.message : String(error)));
    }
  });
}
