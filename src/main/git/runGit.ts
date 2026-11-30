// The app's only way to run git (ADR-0001). It spawns the system `git` binary
// with no shell, and only for the argument lists in `allowlist.ts`: read-only
// commands, plus the opt-in fetch that ADR-0008 allows.
// `scripts/check-git-boundaries.mts` fails the build if any other module in
// the repo, outside a short list of tests, imports `child_process`.

import { execFile, type ExecFileException } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { E2E_GIT_LOG, e2eLogger } from '../e2eLog';
import { buildSearchPath, realFs, resolveProgram, type ProgramFs } from '../programPath';
import { CREDENTIAL_HELPER_READS, isAllowedFetch, isCredentialHelperRead, validateGitArgs } from './allowlist';
import { collectConnectionKeys, collectFilterNames } from './repoFilters';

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
const SIGNATURE_AND_FSMONITOR = ['-c', 'core.fsmonitor=', '-c', 'log.showSignature=false'] as const;
const FORCED_CONFIG = [
  ...SIGNATURE_AND_FSMONITOR,
  '-c',
  'protocol.allow=never',
  ...BLOCKED_PROTOCOLS.flatMap((name) => ['-c', `protocol.${name}.allow=never`]),
] as const;

/** A fetch that has run this long is stopped (ADR-0008 clause 5). */
export const FETCH_TIMEOUT_MS = 20_000;

/** The transports a fetch may use (ADR-0008 clause 6). */
export const FETCH_PROTOCOLS = ['https', 'ssh', 'git'] as const;

/**
 * The `-c` options for a fetch from `remote`, which replace the all-transports
 * block above (ADR-0011 clause 2). Each one closes a path through which fetch
 * could start a program the repo's config names (ADR-0008 clause 6).
 * `credential.helper=` empties the helper list, so only the user's own helpers
 * that follow it run.
 */
export function fetchConfig(remote: string, credentialHelpers: readonly string[]): string[] {
  return [
    ...SIGNATURE_AND_FSMONITOR,
    '-c',
    'protocol.allow=never',
    ...FETCH_PROTOCOLS.flatMap((name) => ['-c', `protocol.${name}.allow=always`]),
    '-c',
    'core.sshCommand=ssh -o BatchMode=yes',
    '-c',
    'core.gitProxy=',
    '-c',
    'core.askPass=',
    '-c',
    `remote.${remote}.uploadpack=git-upload-pack`,
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'gc.auto=0',
    '-c',
    'maintenance.auto=false',
    // ADR-0013: fetch runs this command to list the refs of each repo in
    // `objects/info/alternates`. Empty, git fails to start it and goes on.
    '-c',
    'core.alternateRefsCommand=',
    '-c',
    'credential.helper=',
    ...credentialHelpers.flatMap((helper) => ['-c', `credential.helper=${helper}`]),
  ];
}

/**
 * The environment for a fetch: `gitEnv` plus `SSH_ASKPASS_REQUIRE=never`
 * (ADR-0008 clause 7), so ssh never starts an askpass program, plus two
 * variables from ADR-0013 that beat repo config where `-c` cannot:
 * - `GIT_ALLOW_PROTOCOL`: a repo's own `protocol.<name>.allow=always` beats
 *   the `-c protocol.allow=never` default, so it could turn `ext::`, `file://`
 *   or a remote helper back on. This variable overrides every `protocol.*`.
 * - `GIT_PROXY_COMMAND`: git keeps the first `core.gitProxy` it reads, which
 *   is the repo's, not the `-c` one. Set, even empty, git reads none.
 */
export function fetchEnv(base: NodeJS.ProcessEnv = process.env, fs: ProgramFs = realFs): NodeJS.ProcessEnv {
  return {
    ...gitEnv(base, fs),
    SSH_ASKPASS_REQUIRE: 'never',
    GIT_ALLOW_PROTOCOL: FETCH_PROTOCOLS.join(':'),
    GIT_PROXY_COMMAND: '',
  };
}

export type CredentialHelpersResult = { ok: true; helpers: string[] } | { ok: false; error: GitError };

/** Resolves to the credential helpers the user's own git config names. */
export type CredentialHelperReader = () => Promise<CredentialHelpersResult>;

// `git config --get-all` prints one value per line. An empty line is an empty
// value, which resets the helper list, so keep it.
function configValues(stdout: string): string[] {
  const lines = stdout.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * Builds a reader that runs the two `git config` calls in
 * `CREDENTIAL_HELPER_READS` on its first use and reuses the result after, so
 * a scan reads the helpers once rather than once per repo. System helpers come
 * first, the order git itself reads them in.
 */
export function createCredentialHelperReader(
  spawner: Spawner = defaultSpawner,
  locate: () => string | null = locateGit,
): CredentialHelperReader {
  let pending: Promise<CredentialHelpersResult> | null = null;
  const read = async (): Promise<CredentialHelpersResult> => {
    const helpers: string[] = [];
    for (const args of [...CREDENTIAL_HELPER_READS].reverse()) {
      const result = await runGit(os.tmpdir(), args, spawner, locate);
      if (result.ok) helpers.push(...configValues(result.stdout));
      // Exit code 1 means the key is not set, or the config file is missing.
      else if (result.error.exitCode !== 1) return { ok: false, error: result.error };
    }
    return { ok: true, helpers };
  };
  return () => (pending ??= read());
}

export interface RunGitOptions {
  /** Supplies the helpers a fetch passes on. Defaults to a fresh read. */
  credentialHelpers?: CredentialHelperReader;
}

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

/** Finds the repo's own config files: `config`, and `config.worktree`. */
async function repoConfigFiles(
  repoPath: string,
  args: readonly string[],
  spawner: Spawner,
  git: string,
): Promise<{ ok: true; files: string[] } | { ok: false; result: GitResult }> {
  const dirs = await runGit(repoPath, GIT_DIRS, spawner, () => git);
  // Report the failure against the caller's command, not the inner rev-parse.
  if (!dirs.ok) return { ok: false, result: { ok: false, error: { ...dirs.error, args } } };
  const lines = dirs.stdout.split('\n').filter(Boolean);
  if (lines.length !== 2) {
    return { ok: false, result: failure('spawn', 'rev-parse did not print the git dirs', args) };
  }
  const [gitDir, commonDir] = lines.map((dir) => path.resolve(repoPath, dir)) as [string, string];
  return {
    ok: true,
    files: [
      path.join(commonDir, 'config'),
      // Per-worktree config, read when extensions.worktreeConfig is on.
      path.join(gitDir, 'config.worktree'),
    ],
  };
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
  const files = await repoConfigFiles(repoPath, args, spawner, git);
  if (!files.ok) return files;
  const names = await collectFilterNames(files.files);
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

/** The message for a fetch that ran past `FETCH_TIMEOUT_MS`. */
export const FETCH_TIMEOUT_MESSAGE = `git fetch was stopped after ${FETCH_TIMEOUT_MS / 1000} seconds`;

/**
 * True when execFile's own `timeout` stopped git: it sends SIGTERM and marks
 * the error `killed`. A full output buffer is killed the same way, so its code
 * rules it out.
 */
function isTimeoutKill(error: ExecFileException): boolean {
  return error.killed === true && error.signal === 'SIGTERM' && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
}

// The user's credential helper strings can hold a token or a path, so the
// end-to-end log keeps only the empty reset.
function redactHelper(arg: string): string {
  return arg.startsWith('credential.helper=') && arg !== 'credential.helper=' ? 'credential.helper=<redacted>' : arg;
}

function stopChild(child: unknown): void {
  const kill = (child as { kill?: unknown } | null | undefined)?.kill;
  // SIGTERM, not SIGKILL: git removes its lock files on SIGTERM, so a stopped
  // fetch can't leave a stale `.lock` that blocks the user's next git command.
  if (typeof kill === 'function') kill.call(child, 'SIGTERM');
}

/**
 * Runs one allowlisted git command in `repoPath`. It never rejects. `locate`
 * finds the git binary; tests pass a fake. The credential helper reads ignore
 * `repoPath` and run in the temp folder, outside any scanned repo.
 */
export async function runGit(
  repoPath: string,
  args: readonly string[],
  spawner: Spawner = defaultSpawner,
  locate: () => string | null = locateGit,
  runOptions: RunGitOptions = {},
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

  const isFetch = isAllowedFetch(args);
  let forcedConfig: readonly string[] = FORCED_CONFIG;
  let filterOptions: string[] = [];
  let gitArgs = args;
  if (isFetch) {
    // A URL-scoped `http.<url>.*` key beats any `-c http.*` option, so the
    // repo could turn off certificate checks, add a proxy or write a cookie
    // file while git sends the user's credentials. Refuse instead (ADR-0014).
    const files = await repoConfigFiles(repoPath, args, spawner, git);
    if (!files.ok) return files.result;
    const keys = await collectConnectionKeys(files.files);
    if (keys.length > 0) {
      return fail('rejected', `the repo's config sets ${keys[0]}, which can change how git connects`);
    }
    const helpers = await (runOptions.credentialHelpers ?? createCredentialHelperReader(spawner, () => git))();
    if (!helpers.ok) {
      return fail('spawn', `could not read your credential helpers: ${helpers.error.message}`);
    }
    forcedConfig = fetchConfig(args[args.length - 1]!, helpers.helpers);
  } else if (args[0] === 'status') {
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

  const cwd = isCredentialHelperRead(args) ? os.tmpdir() : repoPath;
  const options: SpawnOptions = {
    cwd,
    env: isFetch ? fetchEnv() : gitEnv(),
    shell: false,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    timeout: isFetch ? FETCH_TIMEOUT_MS : TIMEOUT_MS,
    windowsHide: true,
  };

  const argv = [...forcedConfig, ...filterOptions, ...gitArgs];
  // Logged after the allowlist check and with the forced options, so the
  // end-to-end test sees exactly what reaches the binary.
  e2eLogger(process.env[E2E_GIT_LOG])?.({
    argv: argv.map(redactHelper),
    GIT_OPTIONAL_LOCKS: options.env.GIT_OPTIONAL_LOCKS ?? null,
  });

  return new Promise((resolve) => {
    let settled = false;
    let child: unknown;
    // execFile's own `timeout` also stops git. This timer resolves the call
    // even if git outlives the signal, so a hung fetch never holds a pool slot.
    const timer = isFetch
      ? setTimeout(() => {
          stopChild(child);
          settle(fail('exit', FETCH_TIMEOUT_MESSAGE));
        }, FETCH_TIMEOUT_MS)
      : undefined;
    function settle(result: GitResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    }
    try {
      child = spawner(git, argv, options, (error, stdout, stderr) => {
        if (!error) {
          settle({ ok: true, stdout });
        } else if (typeof error.code === 'number' && isShimWithoutTools(git, stderr)) {
          settle(fail('not_found', GIT_NOT_FOUND_MESSAGE, stderr, error.code));
        } else if (typeof error.code === 'number') {
          settle(fail('exit', `git exited with code ${error.code}`, stderr, error.code));
        } else if (isFetch && isTimeoutKill(error)) {
          settle(fail('exit', FETCH_TIMEOUT_MESSAGE, stderr));
        } else if (error.killed || error.signal) {
          settle(fail('exit', `git was stopped by ${error.signal ?? 'a signal'}`, stderr));
        } else if (error.code === 'ENOENT') {
          // Node also reports ENOENT when the cwd is missing, not just git.
          settle(
            existsSync(cwd)
              ? fail('not_found', GIT_NOT_FOUND_MESSAGE, stderr)
              : fail('spawn', `repo path does not exist: ${cwd}`, stderr),
          );
        } else {
          settle(fail('spawn', error.message, stderr));
        }
      });
    } catch (error) {
      settle(fail('spawn', error instanceof Error ? error.message : String(error)));
    }
  });
}
