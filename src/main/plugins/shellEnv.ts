// Reads the user's login shell environment for plugin processes. An app opened
// from Finder inherits launchd's short PATH, so tools that a plugin needs, such
// as node from pnpm, nvm or fnm, would be missing. The shell runs at most once
// per session. Callers start it only when a plugin is enabled (ADR-0047
// clauses 12 and 16).
// The login shell is trusted to run with the user's rights (ADR-0047 clause 18).

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { recordSpawn } from '../e2eLog';

export const SHELL_ENV_TIMEOUT_MS = 5000;
/** Limit on the shell's stdout and stderr together. */
export const SHELL_ENV_OUTPUT_CAP_BYTES = 1048576;

const FALLBACK_SHELL = '/bin/zsh';

export type ShellEnv = Record<string, string | undefined>;

let pending: Promise<ShellEnv> | null = null;
let loaded: ShellEnv | null = null;

/**
 * Resolves to the login shell's environment. Every call shares one promise, so
 * the shell starts at most once per session. On a timeout, a cap overrun, a
 * non-zero exit, a spawn error or a missing marker it resolves to a copy of
 * `process.env`. It never rejects.
 */
export function ensureShellEnv(): Promise<ShellEnv> {
  pending ??= readShellEnv().then((env) => {
    loaded = env;
    return env;
  });
  return pending;
}

/**
 * Returns what `ensureShellEnv()` resolved to, or `null` before it settles.
 * Never starts the shell.
 */
export function getLoadedShellEnv(): ShellEnv | null {
  return loaded;
}

/** Forgets the shared promise and the result, so each test starts fresh. */
export function __resetShellEnvForTests(): void {
  pending = null;
  loaded = null;
}

function loginShell(): string {
  const { shell } = os.userInfo();
  return shell && path.isAbsolute(shell) ? shell : FALLBACK_SHELL;
}

function readShellEnv(): Promise<ShellEnv> {
  // An interactive shell may print a banner or a prompt around the command's
  // output, so only the bytes between the two markers count.
  const marker = randomBytes(16).toString('hex');
  // `-i` makes zsh load `.zshrc`, where pnpm, nvm and fnm usually set PATH.
  const command = `printf '%s' ${marker}; /usr/bin/env -0; printf '%s' ${marker}`;

  return new Promise((resolve) => {
    let settled = false;
    const stdout: Buffer[] = [];
    let bytes = 0;

    const finish = (env: ShellEnv | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(env ?? { ...process.env });
    };

    // Aborting makes Node send SIGKILL to the shell alone, so any process the
    // shell started keeps running. Only the runner calls `.kill(` (ADR-0057
    // clause 4).
    const controller = new AbortController();
    let child: ReturnType<typeof spawn>;
    try {
      const shell = loginShell();
      recordSpawn({ kind: 'shellEnv', path: shell });
      // `detached` puts the shell in its own session with no controlling
      // terminal. Otherwise an interactive shell started from a terminal can be
      // stopped by SIGTTOU or SIGTTIN when it sets up job control.
      child = spawn(shell, ['-ilc', command], {
        shell: false,
        cwd: os.homedir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
        signal: controller.signal,
        killSignal: 'SIGKILL',
      });
    } catch {
      resolve({ ...process.env });
      return;
    }

    // The abort also makes the child emit an AbortError 'error' event, which
    // the handler below turns into the same fallback. A process the shell
    // started may hold the pipes open, so destroying them stops the reads.
    const kill = (): void => {
      controller.abort();
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(null);
    };
    const timer = setTimeout(kill, SHELL_ENV_TIMEOUT_MS);

    const count = (chunk: Buffer): boolean => {
      bytes += chunk.length;
      if (bytes > SHELL_ENV_OUTPUT_CAP_BYTES) {
        kill();
        return false;
      }
      return true;
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      if (count(chunk)) stdout.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      count(chunk);
    });
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      finish(code === 0 ? parseBetweenMarkers(Buffer.concat(stdout).toString('utf8'), marker) : null);
    });
  });
}

/**
 * Parses the NUL-separated `env -0` output between the first marker and the
 * last one after it. Returns `null` when either marker is missing.
 */
export function parseBetweenMarkers(text: string, marker: string): ShellEnv | null {
  const start = text.indexOf(marker);
  if (start === -1) return null;
  const from = start + marker.length;
  const end = text.lastIndexOf(marker);
  if (end < from) return null;

  const env: ShellEnv = {};
  for (const entry of text.slice(from, end).split('\0')) {
    const eq = entry.indexOf('=');
    // A key can't be empty, so an entry that starts with `=` is skipped too.
    if (eq <= 0) continue;
    env[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return env;
}
