// Hashes the files of a stored plugin, so the runner can compare them with the
// hashes the user approved (ADR-0047 clause 7). It reads files and starts no
// process, so code that may not import the runner, such as e2e fixtures, can
// still use it.

import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { PluginApprovedHashes, PluginRecord } from '../../shared/types';
import { hashPluginFile, readPluginFileCapped } from './pluginFiles';

/** The file name of a folder plugin's manifest. */
export const MANIFEST_FILE = 'dashboard-plugin.json';

/** The largest `dashboard-plugin.json` the app reads, in bytes. */
export const MANIFEST_MAX_BYTES = 262144;

export interface PluginFileHashes {
  /**
   * The file to spawn: `record.path` for an executable, or the manifest's
   * `command` joined to the folder. `null` when a folder plugin's manifest
   * can't be read or names no command inside the folder.
   */
  commandPath: string | null;
  /** SHA-256 of the command file in hex, or `null` when it can't be read or is not a regular file. */
  command: string | null;
  /**
   * Folder plugins only: SHA-256 of the manifest in hex, or `null` when it
   * can't be read, is not a regular file or is larger than MANIFEST_MAX_BYTES.
   */
  manifest?: string | null;
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The command path a manifest names, or `null` when the manifest isn't JSON,
 * has no string `command`, or the command's realpath is not inside the
 * folder's realpath (ADR-0047 clause 4).
 */
async function commandInFolder(folder: string, manifest: Buffer): Promise<string | null> {
  let command: unknown;
  try {
    command = (JSON.parse(manifest.toString('utf8')) as { command?: unknown } | null)?.command;
  } catch {
    return null;
  }
  if (typeof command !== 'string') return null;
  // `path.join` keeps even an absolute command under the folder. A symlink can
  // still point out of it, so the realpaths decide.
  const joined = path.join(folder, command);
  try {
    const [realFolder, realCommand] = await Promise.all([realpath(folder), realpath(joined)]);
    if (path.relative(realFolder, realCommand).startsWith(`..${path.sep}`)) return null;
  } catch {
    return null;
  }
  return joined;
}

/**
 * Hashes the command file and, for a folder plugin, `dashboard-plugin.json`.
 * The manifest's bytes are read once, so the hash and the command it names
 * come from the same read. A file that is missing, is not a regular file or,
 * for the manifest, is larger than MANIFEST_MAX_BYTES gets a `null` hash.
 */
export async function hashPluginFiles(record: Pick<PluginRecord, 'path' | 'kind'>): Promise<PluginFileHashes> {
  if (record.kind === 'executable') {
    return { commandPath: record.path, command: await hashPluginFile(record.path) };
  }
  const manifestBytes = await readPluginFileCapped(path.join(record.path, MANIFEST_FILE), MANIFEST_MAX_BYTES);
  if (manifestBytes === null || manifestBytes === 'too-large') return { commandPath: null, command: null, manifest: null };
  const commandPath = await commandInFolder(record.path, manifestBytes);
  return {
    commandPath,
    command: commandPath === null ? null : await hashPluginFile(commandPath),
    manifest: sha256(manifestBytes),
  };
}

/**
 * True when the command file exists and matches `approved.command` and, for a
 * folder plugin, the manifest exists and matches `approved.manifest`.
 */
export function hashesMatch(
  record: Pick<PluginRecord, 'kind'>,
  hashes: PluginFileHashes,
  approved: PluginApprovedHashes,
): boolean {
  if (hashes.command === null || hashes.command !== approved.command) return false;
  if (record.kind === 'executable') return true;
  return hashes.manifest === approved.manifest;
}
