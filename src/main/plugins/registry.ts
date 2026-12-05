// Turns a path the user picked into a stored, disabled plugin and the data for
// its review screen, and enables a plugin only at the file hashes the user
// reviewed (ADR-0047 clauses 1, 4 to 7). The registry acts only on paths it is
// given: it never lists a folder to look for plugins, and a path inside a
// scanned repo gets no special treatment (ADR-0047 clauses 2 and 3).
//
// Until the user approves it, every plugin file is hostile (ADR-0047
// clause 18). A folder plugin's `dashboard-plugin.json` is read only as JSON
// data, and a bare executable runs only from `confirmWarning`, which the caller
// invokes once the user confirms the full-rights warning.

import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { open, readFile, realpath, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createValidator } from '../../../protocol/validate.mjs';
import type { PluginApprovedHashes, PluginKind, PluginRecord, PluginRunResult } from '../../shared/types';
import type { SettingsStore } from '../persistence/settingsStore';
import { MANIFEST_FILE } from './pluginHash';
import { PROTOCOL_SCHEMAS } from './protocolSchemas';
import { describeForReview, type PluginDescribe } from './runner';
import { ensureShellEnv } from './shellEnv';

/** The largest `dashboard-plugin.json` the registry reads, in bytes. */
export const MANIFEST_MAX_BYTES = 262144;

const validate = createValidator(PROTOCOL_SCHEMAS);

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export type AddPluginResult = { ok: true; kind: PluginKind } | { ok: false; message: string };

/**
 * What the review screen shows for a stored plugin:
 * - `warning`: a bare executable. Show the full-rights warning and the path,
 *   then call `confirmWarning`. Nothing has run.
 * - `review`: the plugin's describe data, or for an executable the error its
 *   `describe` run gave. `hashes` are SHA-256 hashes taken when the data was
 *   read: for a folder, the manifest's from the bytes that were parsed, and
 *   for an executable, the file's just before `describe` ran. Pass them to
 *   `approve`.
 * - `refused`: `STALE` when the path is not stored as a plugin of the right
 *   kind, `REFUSED` when its files can't be reviewed. `message` says why.
 */
export type PluginReview =
  | { stage: 'warning'; path: string }
  | {
      stage: 'review';
      path: string;
      kind: PluginKind;
      /** For a folder, the realpath of the command its manifest names. For an executable, the stored path. */
      commandPath: string;
      result: PluginRunResult<PluginDescribe>;
      hashes: PluginApprovedHashes;
    }
  | { stage: 'refused'; path: string; error: 'STALE' | 'REFUSED'; message: string };

export type PluginChangeResult = { ok: true } | { ok: false; error: 'STALE' | 'NEEDS_REVIEW'; message: string };

export interface PluginRegistryDeps {
  getStore(): Pick<SettingsStore, 'get' | 'addPlugin' | 'updatePlugin' | 'removePlugin'>;
}

export interface PluginRegistry {
  /**
   * Stores `absPath` with `enabled: false`: a folder holding a valid
   * `dashboard-plugin.json` as `folder`, a regular file with an execute bit as
   * `executable`. Refuses any other path, or one already stored, with a
   * message and stores nothing. Rejects with `SettingsListCapError` when the
   * plugin list is full.
   */
  addPickedPlugin(absPath: string): Promise<AddPluginResult>;
  /** The review data for a stored folder plugin, or the warning stage for an executable. Never spawns. */
  getReview(pluginPath: string): Promise<PluginReview>;
  /**
   * Runs `describe` for a stored executable. Call it only after the user
   * confirms the full-rights warning (ADR-0047 clause 5). Hashes the file
   * before the run.
   */
  confirmWarning(pluginPath: string): Promise<PluginReview>;
  /**
   * Stores `enabled: true` and `reviewedHashes`, then starts loading the login
   * shell environment, only when the plugin's files still hash to
   * `reviewedHashes`. A folder's manifest must also still pass the review
   * checks. Otherwise returns `NEEDS_REVIEW`, or `STALE` for a path that is not
   * stored, and changes nothing.
   */
  approve(pluginPath: string, reviewedHashes: unknown): Promise<PluginChangeResult>;
  /** Stores `enabled: false`, keeping the approved hashes. */
  disable(pluginPath: string): Promise<PluginChangeResult>;
  /** Deletes the stored record. */
  remove(pluginPath: string): Promise<PluginChangeResult>;
}

type FolderCheck =
  | { ok: true; describe: PluginDescribe; commandPath: string; hashes: { command: string; manifest: string } }
  | { ok: false; message: string };

const refuse = (message: string): { ok: false; message: string } => ({ ok: false, message });

/**
 * Reads at most `MANIFEST_MAX_BYTES + 1` bytes of a regular file. Returns
 * `'too-large'` past the cap, and `null` when the file can't be opened or read
 * or is not a regular file, so a FIFO or a device can't block or flood the
 * read. `O_NONBLOCK` keeps `open` from waiting on a FIFO writer.
 */
async function readManifest(file: string): Promise<Buffer | 'too-large' | null> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (info.size > MANIFEST_MAX_BYTES) return 'too-large';
    // The file may grow after the stat, so the read stops one byte past the cap.
    const buffer = Buffer.alloc(MANIFEST_MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > MANIFEST_MAX_BYTES ? 'too-large' : buffer.subarray(0, length);
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/**
 * Runs the folder checks of ADR-0047 clause 4: the manifest is JSON that
 * passes `manifest.schema.json`, and the realpath of its `command` is a file
 * inside the folder's realpath. The manifest hash comes from the same bytes
 * that were parsed.
 */
async function checkFolder(folder: string): Promise<FolderCheck> {
  const bytes = await readManifest(path.join(folder, MANIFEST_FILE));
  if (bytes === null) return refuse(`${MANIFEST_FILE} is missing or is not a regular file.`);
  if (bytes === 'too-large') return refuse(`${MANIFEST_FILE} is larger than ${MANIFEST_MAX_BYTES} bytes.`);
  let manifest: unknown;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch {
    return refuse(`${MANIFEST_FILE} is not JSON.`);
  }
  const [first] = validate('manifest.schema.json', manifest);
  if (first !== undefined) return refuse(`${MANIFEST_FILE} breaks the manifest schema: ${first.path || '(root)'} ${first.message}`);

  const { command } = manifest as { command: string };
  let realFolder: string;
  let realCommand: string;
  try {
    [realFolder, realCommand] = await Promise.all([realpath(folder), realpath(path.join(folder, command))]);
  } catch {
    return refuse(`The command ${MANIFEST_FILE} names does not exist.`);
  }
  const inside = realFolder.endsWith(path.sep) ? realFolder : realFolder + path.sep;
  if (!realCommand.startsWith(inside)) return refuse(`The command ${MANIFEST_FILE} names is outside the plugin folder.`);

  let commandBytes: Buffer;
  try {
    if (!(await stat(realCommand)).isFile()) return refuse(`The command ${MANIFEST_FILE} names is not a regular file.`);
    commandBytes = await readFile(realCommand);
  } catch {
    return refuse(`The command ${MANIFEST_FILE} names can't be read.`);
  }
  return {
    ok: true,
    describe: manifest as PluginDescribe,
    commandPath: realCommand,
    hashes: { command: sha256(commandBytes), manifest: sha256(bytes) },
  };
}

async function statOrNull(file: string): Promise<Stats | null> {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

const isExecutableFile = (info: Stats | null): boolean => info !== null && info.isFile() && (info.mode & 0o111) !== 0;

async function hashOrNull(file: string): Promise<string | null> {
  try {
    return sha256(await readFile(file));
  } catch {
    return null;
  }
}

const isReviewedHashes = (value: unknown): value is PluginApprovedHashes =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as PluginApprovedHashes).command === 'string' &&
  ((value as PluginApprovedHashes).manifest === undefined || typeof (value as PluginApprovedHashes).manifest === 'string');

const STALE_MESSAGE = 'No plugin is stored at that path.';

export function createPluginRegistry(deps: PluginRegistryDeps): PluginRegistry {
  const stored = (pluginPath: string): PluginRecord | undefined =>
    deps.getStore().get().plugins.find((plugin) => plugin.path === pluginPath);

  const stale = (pluginPath: string): PluginReview => ({ stage: 'refused', path: pluginPath, error: 'STALE', message: STALE_MESSAGE });
  const refused = (pluginPath: string, message: string): PluginReview => ({ stage: 'refused', path: pluginPath, error: 'REFUSED', message });

  const changed = (result: { ok: boolean }): PluginChangeResult =>
    result.ok ? { ok: true } : { ok: false, error: 'STALE', message: STALE_MESSAGE };

  return {
    async addPickedPlugin(absPath) {
      if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) return refuse('The plugin path is not absolute.');
      const info = await statOrNull(absPath);
      let kind: PluginKind;
      if (info?.isDirectory()) {
        const check = await checkFolder(absPath);
        if (!check.ok) return check;
        kind = 'folder';
      } else if (isExecutableFile(info)) {
        kind = 'executable';
      } else {
        return refuse(`Pick a folder that holds ${MANIFEST_FILE}, or an executable file.`);
      }
      const result = await deps.getStore().addPlugin({ path: absPath, kind });
      // The path is absolute and the kind valid, so a duplicate is the only
      // error the store can still return.
      if (!result.ok) return refuse('That plugin is already added.');
      return { ok: true, kind };
    },

    async getReview(pluginPath) {
      const record = stored(pluginPath);
      if (record === undefined) return stale(pluginPath);
      if (record.kind === 'executable') return { stage: 'warning', path: pluginPath };
      const check = await checkFolder(pluginPath);
      if (!check.ok) return refused(pluginPath, check.message);
      return {
        stage: 'review',
        path: pluginPath,
        kind: 'folder',
        commandPath: check.commandPath,
        result: { ok: true, value: check.describe },
        hashes: check.hashes,
      };
    },

    async confirmWarning(pluginPath) {
      const record = stored(pluginPath);
      if (record === undefined || record.kind !== 'executable') return stale(pluginPath);
      // Hashed before the run, so approval pins the file as it was when the
      // shown describe started, not as it is later.
      const command = isExecutableFile(await statOrNull(pluginPath)) ? await hashOrNull(pluginPath) : null;
      if (command === null) return refused(pluginPath, 'The plugin file is missing or is not an executable file.');
      const result = await describeForReview(pluginPath);
      return { stage: 'review', path: pluginPath, kind: 'executable', commandPath: pluginPath, result, hashes: { command } };
    },

    async approve(pluginPath, reviewedHashes) {
      const record = stored(pluginPath);
      if (record === undefined) return { ok: false, error: 'STALE', message: STALE_MESSAGE };
      const needsReview: PluginChangeResult = {
        ok: false,
        error: 'NEEDS_REVIEW',
        message: 'The plugin files are missing or changed since the review. Review the plugin again.',
      };
      if (!isReviewedHashes(reviewedHashes)) return needsReview;

      let current: PluginApprovedHashes;
      if (record.kind === 'folder') {
        const check = await checkFolder(pluginPath);
        if (!check.ok) return needsReview;
        current = check.hashes;
      } else {
        const command = await hashOrNull(pluginPath);
        if (command === null) return needsReview;
        current = { command };
      }
      if (current.command !== reviewedHashes.command || current.manifest !== reviewedHashes.manifest) return needsReview;

      const result = await deps.getStore().updatePlugin(pluginPath, { enabled: true, approvedHashes: current });
      if (!result.ok) return { ok: false, error: 'STALE', message: STALE_MESSAGE };
      // Not awaited: the shell may take seconds, and the runner falls back to
      // `process.env` until it settles (ADR-0047 clause 12).
      void ensureShellEnv();
      return { ok: true };
    },

    async disable(pluginPath) {
      return changed(await deps.getStore().updatePlugin(pluginPath, { enabled: false }));
    },

    async remove(pluginPath) {
      return changed(await deps.getStore().removePlugin(pluginPath));
    },
  };
}

/** The parts of a `describe` contribution that `contributionApplies` reads. */
export interface ContributionWhen {
  when?: { files: readonly string[] };
}

/**
 * True when `contribution` has no `when`, or when one of its `when.files`
 * equals one of `topLevelNames`. Pass the names `fs.readdir` lists in the
 * repo's top folder. It compares names only and reads no file (ADR-0049
 * clause 13).
 */
export function contributionApplies(contribution: ContributionWhen, topLevelNames: readonly string[]): boolean {
  if (contribution.when === undefined) return true;
  return contribution.when.files.some((file) => topLevelNames.includes(file));
}
