// Turns a path the user picked into a stored, disabled plugin and the data for
// its review screen, and enables a plugin only at the file hashes the user
// reviewed (ADR-0047 clauses 1, 4 to 7). The registry acts only on paths it is
// given: it never lists a folder to look for plugins, and a path inside a
// scanned repo gets no special treatment (ADR-0047 clauses 2 and 3).
//
// Until the user approves it, every plugin file is hostile (ADR-0047
// clause 18). A folder plugin's `dashboard-plugin.json` is read only as JSON
// data, and a bare executable runs only from `confirmWarning`, which the caller
// invokes once the user confirms the full-rights warning: the screen that shows
// the executable's path and says it runs with the user's rights (ADR-0047
// clause 5).

import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  PluginApprovedHashes,
  PluginChangeResult,
  PluginDescribe,
  PluginKind,
  PluginRecord,
  PluginReview,
  PluginStatusLabel,
  PluginSummary,
  ProtocolVersion,
} from '../../shared/types';
import { describeErrors, type DescribeForChecks } from '../../../protocol/validate.mjs';
import { pluginProtocolVersion, type SettingsStore } from '../persistence/settingsStore';
import { hashPluginFile, readPluginFileCapped } from './pluginFiles';
import { MANIFEST_FILE, MANIFEST_MAX_BYTES } from './pluginHash';
import { declaredProtocolVersion, validateProtocol, validationErrorText } from './protocolSchemas';
import { describeForReview } from './runner';
import { ensureShellEnv } from './shellEnv';
import { dropPlugin } from './statusCache';

export { MANIFEST_MAX_BYTES };
export { contributionApplies, type ContributionWhen } from './contributionApplies';

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export type AddPluginResult = { ok: true; kind: PluginKind } | { ok: false; message: string };

export type { PluginChangeResult, PluginReview };

export interface PluginRegistryDeps {
  getStore(): Pick<SettingsStore, 'get' | 'addPlugin' | 'updatePlugin' | 'removePlugin'>;
  /**
   * The scan runner's latest valid `describe` of the plugin this session, for
   * `resolveDescribe`. Leave out when no runner exists, as in tests of the
   * add and review flow.
   */
  latestDescribe?(pluginPath: string): PluginDescribe | null;
}

/** The describe main acts on for a plugin, or why it has none. */
export type ResolvedDescribe =
  | { ok: true; describe: PluginDescribe }
  | { ok: false; kind: 'STALE' | 'NEEDS_REVIEW'; message: string };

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
   * Stores `enabled: true`, `reviewedHashes` and the protocol version that the
   * reviewed describe declares, then starts loading the login shell
   * environment. It runs no setup or health check (ADR-0057 clause 13). It
   * does this only when the plugin's files still hash to
   * `reviewedHashes`. A folder's manifest must also still pass the review
   * checks. Otherwise returns `NEEDS_REVIEW`, or `STALE` for a path that is not
   * stored, and changes nothing.
   */
  approve(pluginPath: string, reviewedHashes: unknown): Promise<PluginChangeResult>;
  /** Stores `enabled: false`, keeping the approved hashes, and drops the plugin's cached status results and reviewed describe. */
  disable(pluginPath: string): Promise<PluginChangeResult>;
  /** Deletes the stored record and drops the plugin's cached status results and reviewed describe. */
  remove(pluginPath: string): Promise<PluginChangeResult>;
  /**
   * The describe the user reviewed before the last successful `approve` of
   * `pluginPath` this session: the folder's manifest, or the executable's
   * `confirmWarning` output. Returns it only while `hashes` equal the hashes
   * approved with it, else `null`. Held in memory only, and never spawns.
   */
  reviewedDescribe(pluginPath: string, hashes: PluginApprovedHashes): PluginDescribe | null;
  /**
   * The describe that contributions and job calls use for a stored, enabled,
   * approved plugin: the runner's latest describe, else the one the user
   * approved this session. That fallback holds only while the stored approved
   * hashes and protocol version are the ones the user approved it at
   * (ADR-0047 clauses 7 and 8, ADR-0055 clause 11). Returns `STALE` for a path
   * that is not stored or has no describe, and `NEEDS_REVIEW` for a plugin
   * that is not enabled and approved. Never spawns and never hashes the files;
   * the runner checks them before each spawn.
   */
  resolveDescribe(pluginPath: string): ResolvedDescribe;
  /**
   * A `PluginSummary` per stored plugin, in stored order. The describe is the
   * one `resolveDescribe` gives, else, for a folder, its manifest when it
   * passes the add flow's checks (ADR-0047 clause 4) and, for an enabled
   * plugin, still has the approved hashes, else `null`. The name and version
   * come from that describe, else from any manifest that passes the checks,
   * else the name is the path's last segment. Never
   * spawns: the list may hold plugins the user has not reviewed.
   */
  listSummaries(): Promise<PluginSummary[]>;
}

function pluginStatusLabel(record: Pick<PluginRecord, 'enabled' | 'approvedHashes'>): PluginStatusLabel {
  if (record.enabled) return 'Enabled';
  return record.approvedHashes === null ? 'Needs review' : 'Disabled';
}

/** The non-empty string at `key` of a describe, else `null`. */
function describedText(describe: PluginDescribe | null, key: 'name' | 'version'): string | null {
  const value = describe?.[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

type FolderCheck =
  | {
      ok: true;
      describe: PluginDescribe;
      version: ProtocolVersion;
      commandPath: string;
      hashes: { command: string; manifest: string };
    }
  | { ok: false; message: string };

const refuse = (message: string): { ok: false; message: string } => ({ ok: false, message });

/**
 * Runs the folder checks of ADR-0047 clause 4: the manifest is JSON that
 * declares a supported protocol version and passes that version's
 * `manifest.schema.json`, and the realpath of its `command` is a file inside
 * the folder's realpath. The manifest hash comes from the same bytes that were
 * parsed.
 */
async function checkFolder(folder: string): Promise<FolderCheck> {
  const bytes = await readPluginFileCapped(path.join(folder, MANIFEST_FILE), MANIFEST_MAX_BYTES);
  if (bytes === null) return refuse(`${MANIFEST_FILE} is missing or is not a regular file.`);
  if (bytes === 'too-large') return refuse(`${MANIFEST_FILE} is larger than ${MANIFEST_MAX_BYTES} bytes.`);
  let manifest: unknown;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch {
    return refuse(`${MANIFEST_FILE} is not JSON.`);
  }
  // The declared version is hostile; it only picks one of the supported
  // schema sets (ADR-0055 clause 12).
  const declared = declaredProtocolVersion(manifest);
  if (!declared.ok) {
    return refuse(
      declared.reason === 'unsupported'
        ? `${MANIFEST_FILE} ${declared.message}.`
        : `${MANIFEST_FILE} breaks the manifest schema: ${declared.message}`,
    );
  }
  const outcome = validateProtocol('manifest.schema.json', manifest, declared.version);
  if (!outcome.ok) return refuse(`${MANIFEST_FILE} breaks the manifest schema: ${validationErrorText(outcome)}`);
  // The manifest stands in for `describe` on the review screen, so it gets the
  // describe check the schema can't make (ADR-0061 clause 6).
  const [badDescribe] = describeErrors(manifest as DescribeForChecks);
  if (badDescribe !== undefined) return refuse(`${MANIFEST_FILE} breaks the manifest schema: ${badDescribe}`);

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

  // The stat only picks the message. The hasher checks the file type again on
  // the handle it reads, so a swap after the stat still gives null.
  if (!(await statOrNull(realCommand))?.isFile()) return refuse(`The command ${MANIFEST_FILE} names is not a regular file.`);
  const commandHash = await hashPluginFile(realCommand);
  if (commandHash === null) return refuse(`The command ${MANIFEST_FILE} names can't be read.`);
  return {
    ok: true,
    describe: manifest as PluginDescribe,
    version: declared.version,
    commandPath: realCommand,
    hashes: { command: commandHash, manifest: sha256(bytes) },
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

const isReviewedHashes = (value: unknown): value is PluginApprovedHashes =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as PluginApprovedHashes).command === 'string' &&
  ((value as PluginApprovedHashes).manifest === undefined || typeof (value as PluginApprovedHashes).manifest === 'string');

const STALE_MESSAGE = 'No plugin is stored at that path.';

const sameHashes = (a: PluginApprovedHashes, b: PluginApprovedHashes): boolean =>
  a.command === b.command && a.manifest === b.manifest;

interface PinnedDescribe {
  hashes: PluginApprovedHashes;
  describe: PluginDescribe;
}

export function createPluginRegistry(deps: PluginRegistryDeps): PluginRegistry {
  // An executable's last valid `confirmWarning` output, with the command hash
  // taken before it ran. `approve` keeps it only at that same hash.
  const confirmed = new Map<string, PinnedDescribe>();
  // The describe the user approved, for `resolveDescribe` before any scan has
  // run `describe` at these hashes.
  const reviewed = new Map<string, PinnedDescribe>();
  const stored = (pluginPath: string): PluginRecord | undefined =>
    deps.getStore().get().plugins.find((plugin) => plugin.path === pluginPath);

  const stale = (pluginPath: string): PluginReview => ({ stage: 'refused', path: pluginPath, error: 'STALE', message: STALE_MESSAGE });
  const refused = (pluginPath: string, message: string): PluginReview => ({ stage: 'refused', path: pluginPath, error: 'REFUSED', message });

  // Drops the session's cached results and pinned describes for the path.
  const forget = (pluginPath: string): void => {
    dropPlugin(pluginPath);
    reviewed.delete(pluginPath);
    confirmed.delete(pluginPath);
  };

  const reviewedDescribe = (pluginPath: string, hashes: PluginApprovedHashes): PluginDescribe | null => {
    const pinned = reviewed.get(pluginPath);
    return pinned !== undefined && sameHashes(pinned.hashes, hashes) ? pinned.describe : null;
  };

  const resolveDescribe = (pluginPath: string): ResolvedDescribe => {
    const record = stored(pluginPath);
    if (record === undefined) return { ok: false, kind: 'STALE', message: STALE_MESSAGE };
    if (!record.enabled || record.approvedHashes === null) {
      return { ok: false, kind: 'NEEDS_REVIEW', message: 'The plugin is not enabled. Review it again in Settings.' };
    }
    const latest = deps.latestDescribe?.(pluginPath) ?? null;
    if (latest !== null) return { ok: true, describe: latest };
    const approved = reviewedDescribe(pluginPath, record.approvedHashes);
    if (approved !== null && approved.protocolVersion === pluginProtocolVersion(record)) return { ok: true, describe: approved };
    return { ok: false, kind: 'STALE', message: 'The app has no describe of the plugin at its approved files this session.' };
  };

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
      const command = isExecutableFile(await statOrNull(pluginPath)) ? await hashPluginFile(pluginPath) : null;
      if (command === null) return refused(pluginPath, 'The plugin file is missing or is not an executable file.');
      const result = await describeForReview(pluginPath, 'declared');
      if (result.ok) confirmed.set(pluginPath, { hashes: { command }, describe: result.value });
      else confirmed.delete(pluginPath);
      // `describeForReview` gives REFUSED only for an unsupported protocol
      // version. The add stored the executable before its describe could run
      // (ADR-0047 clause 5), so a record never approved is removed to leave
      // nothing stored, as a refused folder does (ADR-0055 clause 1). The
      // check runs inside the write queue, so an approval that lands first
      // keeps its record. An approved record keeps its settings and is
      // disabled instead.
      if (!result.ok && result.kind === 'REFUSED') {
        const removed = await deps.getStore().removePlugin(pluginPath, (current) => current.approvedHashes === null);
        if (!removed.ok) await deps.getStore().updatePlugin(pluginPath, { enabled: false });
        forget(pluginPath);
        return refused(pluginPath, result.message);
      }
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
      let describe: PluginDescribe | null;
      if (record.kind === 'folder') {
        const check = await checkFolder(pluginPath);
        if (!check.ok) return needsReview;
        current = check.hashes;
        describe = check.describe;
      } else {
        const command = await hashPluginFile(pluginPath);
        if (command === null) return needsReview;
        current = { command };
        const shown = confirmed.get(pluginPath);
        describe = shown !== undefined && sameHashes(shown.hashes, current) ? shown.describe : null;
      }
      if (!sameHashes(current, reviewedHashes)) return needsReview;

      // Each describe here passed the schemas of the version it declares
      // (ADR-0055 clause 11). With no confirmed describe, the app stores
      // version 0, so the runner disables the plugin if its describe declares
      // another version.
      const protocolVersion: ProtocolVersion = describe === null ? 0 : (describe.protocolVersion as ProtocolVersion);
      const result = await deps.getStore().updatePlugin(pluginPath, { enabled: true, approvedHashes: current, protocolVersion });
      if (!result.ok) return { ok: false, error: 'STALE', message: STALE_MESSAGE };
      if (describe === null) reviewed.delete(pluginPath);
      else reviewed.set(pluginPath, { hashes: current, describe });
      // Not awaited: the shell may take seconds, and the runner falls back to
      // `process.env` until it settles (ADR-0047 clause 12).
      void ensureShellEnv();
      return { ok: true };
    },

    async disable(pluginPath) {
      const result = await deps.getStore().updatePlugin(pluginPath, { enabled: false });
      // Also when the path is no longer stored: its results are of no use then.
      dropPlugin(pluginPath);
      reviewed.delete(pluginPath);
      return changed(result);
    },

    async remove(pluginPath) {
      const result = await deps.getStore().removePlugin(pluginPath);
      forget(pluginPath);
      return changed(result);
    },

    reviewedDescribe,

    resolveDescribe,

    async listSummaries() {
      const records = deps.getStore().get().plugins;
      return Promise.all(
        records.map(async (record): Promise<PluginSummary> => {
          const resolved = resolveDescribe(record.path);
          let describe: PluginDescribe | null = resolved.ok ? resolved.describe : null;
          let named = describe;
          if (describe === null && record.kind === 'folder') {
            const check = await checkFolder(record.path);
            if (check.ok) {
              named = check.describe;
              // An enabled plugin's details show what the user approved, so a
              // manifest edited since then names the row but fills no details.
              const approved = record.approvedHashes;
              if (!record.enabled || (approved !== null && sameHashes(approved, check.hashes))) describe = check.describe;
            }
          }
          return {
            path: record.path,
            kind: record.kind,
            enabled: record.enabled,
            status: pluginStatusLabel(record),
            name: describedText(named, 'name') ?? path.basename(record.path),
            version: describedText(named, 'version'),
            describe,
          };
        }),
      );
    },
  };
}
