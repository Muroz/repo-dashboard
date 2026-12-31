// Types shared by the main process, the preload and the renderer.

import type { ProtocolVersion } from '../../protocol/validate.mjs';
import type { PageInput } from './pluginViews';

export type { ProtocolVersion };

/**
 * The one definition of the project types (ADR-0041 clause 1). The marker
 * files for each live in `src/main/project/detectProjectTypes.ts`.
 */
export type ProjectType =
  | 'node'
  | 'rust'
  | 'python'
  | 'go'
  | 'swift'
  | 'java'
  | 'kotlin'
  | 'ruby'
  | 'php'
  | 'dotnet'
  | 'elixir';

/** Every project type, in the order the card badges and the type filter show them. */
export const ALL_PROJECT_TYPES: readonly ProjectType[] = [
  'node',
  'rust',
  'python',
  'go',
  'swift',
  'java',
  'kotlin',
  'ruby',
  'php',
  'dotnet',
  'elixir',
];

/** The text a badge or filter toggle shows for each type. */
export const PROJECT_TYPE_LABELS: Readonly<Record<ProjectType, string>> = {
  node: 'Node',
  rust: 'Rust',
  python: 'Python',
  go: 'Go',
  swift: 'Swift',
  java: 'Java',
  kotlin: 'Kotlin',
  ruby: 'Ruby',
  php: 'PHP',
  dotnet: '.NET',
  elixir: 'Elixir',
};

export type RepoHead =
  | { kind: 'branch'; name: string }
  | { kind: 'detached'; shortHash: string };

export interface WorkingTreeChanges {
  staged: number;
  modified: number;
  untracked: number;
}

/**
 * Counts against the locally known upstream ref. The app fetches only when
 * the user turns on Fetch on refresh (ADR-0008).
 */
export interface UpstreamStatus {
  name: string;
  ahead: number;
  behind: number;
}

export interface LastCommit {
  subject: string;
  author: string;
  /** ISO 8601. */
  date: string;
}

/**
 * One linked worktree from `git worktree list --porcelain`. Every field comes
 * from files the scanned repo controls, so treat it as hostile text (ADR-0020
 * clause 8).
 */
export interface WorktreeInfo {
  path: string;
  /** `null` when the worktree has a detached HEAD. */
  branch: string | null;
  /** git marks it `prunable`. */
  prunable: boolean;
  /** Its folder is gone, is not local, or `fs.realpath` fails on it. */
  missing: boolean;
}

/**
 * `ok` means main may run git in the worktree. For the other two it runs none
 * (ADR-0020 clause 5).
 */
export type WorktreeState = 'ok' | 'prunable' | 'missing';

/** A worktree's state. `prunable` wins when both flags are set. */
export function worktreeState(worktree: Pick<WorktreeInfo, 'prunable' | 'missing'>): WorktreeState {
  if (worktree.prunable) return 'prunable';
  return worktree.missing ? 'missing' : 'ok';
}

/**
 * Names a worktree by the main repo entry's `id` and the worktree's index in
 * that repo's `worktrees`. Main looks the path up in its own scan state, so
 * the renderer never sends a worktree path (ADR-0020 clause 8).
 */
export interface WorktreeRef {
  repoId: string;
  index: number;
}

/**
 * A fetch that failed because ssh could not use the user's key. `stderrLines`
 * are git's stderr lines as git printed them. They come from git, ssh and the
 * remote server, so the renderer shows them only as plain text (ADR-0037
 * clause 5).
 */
export interface SshKeyFetchFailure {
  kind: 'SSH_KEY';
  stderrLines: string[];
}

/**
 * How a fetch ended. `SSH_KEY` is the one failure with its own message
 * (ADR-0037 clause 3). Every other failure has no `kind` and carries the line
 * the card shows.
 */
export type FetchResult =
  | { ok: true }
  | { ok: false; kind?: never; message: string }
  | ({ ok: false } & SshKeyFetchFailure);

export interface RepoDetails {
  head: RepoHead;
  changes: WorkingTreeChanges;
  /** `null` when the branch has no upstream or HEAD is detached. */
  upstream: UpstreamStatus | null;
  /** `null` when the repo has no commits yet. */
  lastCommit: LastCommit | null;
  /** Origin, or the first remote by name, with credentials removed. */
  remoteUrl: string | null;
  /**
   * The repo's web page, built by `toWebPageUrl` in
   * `src/main/git/remoteUrl.ts` from `remoteUrl`. `null` when the repo has no
   * remote or the remote maps to no https page (ADR-0042 clauses 1 to 3). For
   * display only: to open it, the renderer sends the realpath to
   * `repo:openWebPage`, never this URL.
   */
  webPageUrl: string | null;
  /**
   * `remoteUrl` as `normalizeRemoteUrl` in `src/main/git/remoteUrl.ts` returns
   * it. The renderer compares it with `HostCountsMessage.remoteUrl`, so it
   * never parses a remote itself.
   */
  normalizedRemoteUrl: string | null;
  /** Linked worktrees only; the main working tree is the entry itself. */
  worktrees: WorktreeInfo[];
  projectTypes: ProjectType[];
  /**
   * Why this scan's fetch failed or was stopped (ADR-0008 clause 5). Absent
   * when the scan did not fetch or the fetch worked.
   */
  fetchError?: string;
  /**
   * Set instead of `fetchError` when ssh could not use the user's key
   * (ADR-0037). The card shows a fixed message and keeps git's lines under a
   * disclosure.
   */
  fetchSshKeyFailure?: SshKeyFetchFailure;
  /**
   * True when the repo's own config defines a filter driver, so the app
   * refuses to fast-forward it (ADR-0009 clause 5). The scan reads the config
   * only for a branch that would otherwise qualify, so it is absent otherwise.
   */
  definesFilters?: boolean;
}

/**
 * What a worktree row shows when the user expands it: the card's branch, file
 * counts, upstream and last commit, read for that worktree's folder.
 */
export type WorktreeDetails = Pick<RepoDetails, 'head' | 'changes' | 'upstream' | 'lastCommit'>;

/**
 * What a collapsed worktree row shows: branch or detached HEAD, file counts
 * and upstream, from one `git status` (ADR-0020 clause 3).
 */
export type WorktreeSummary = Pick<RepoDetails, 'head' | 'changes' | 'upstream'>;

/** What the renderer keeps from one `worktreeSummary` event. */
export type WorktreeSummaryResult = { summary: WorktreeSummary } | { error: string };

export type RepoStatus = 'loading' | 'loaded' | 'error';

export interface RepoEntry {
  /** The repo's realpath, which the scanner dedupes by. */
  id: string;
  /** Folder name. */
  name: string;
  /**
   * The path through the configured root folder (see `Settings.roots`), before
   * resolving a symlink at or above that root, so it can differ from `id`
   * (ADR-0007 clause 3).
   */
  path: string;
  /** `path` with the home directory shown as `~`. */
  displayPath: string;
  status: RepoStatus;
  details?: RepoDetails;
  error?: string;
  /**
   * Each linked worktree's summary, keyed by its path in `details.worktrees`.
   * A worktree with no key here is still loading, unless it is prunable or
   * missing, which never get one (ADR-0020 clause 5).
   */
  worktreeSummaries?: ReadonlyMap<string, WorktreeSummaryResult>;
  /**
   * `true` from `scanStarted` until this scan sends the entry's `repoDetails`
   * or `repoError`, or until `scanFinished` if it sends neither, for an entry
   * that already has `details`. Main may already hold this scan's worktree list then, so
   * a `WorktreeRef` index from `details.worktrees` could name another worktree.
   */
  detailsStale?: true;
}

/**
 * Events the main process streams to the renderer during a scan. Per
 * ADR-0003, `repoFound` arrives before any git command runs for that repo.
 * Exactly one of `repoDetails`, `repoError` or `repoGrouped` follows once its
 * git job finishes, unless a `scanError` stops the git jobs first.
 */
export type ScanEvent =
  /**
   * `scanId` matches the one on this scan's `HostCountsMessage`s. It is absent
   * when main could not read the settings, so no scan ran.
   */
  | { type: 'scanStarted'; roots: string[]; scanId?: number }
  | {
      type: 'repoFound';
      /** The repo's realpath, which the scanner dedupes by. */
      id: string;
      name: string;
      /**
       * The path through the configured root folder (see `Settings.roots`),
       * before resolving a symlink at or above that root, so it can differ
       * from `realpath` (ADR-0007 clause 3).
       */
      path: string;
      realpath: string;
      displayPath: string;
      /**
       * True when the repo's `.git` is a file, so it may be a linked worktree
       * that a later `repoGrouped` folds into its main repo.
       */
      maybeWorktree: boolean;
    }
  /**
   * `scanId` is the id from this scan's `scanStarted`. The renderer drops
   * details from any other scan (ADR-0053 clause 9).
   */
  | { type: 'repoDetails'; scanId: number; id: string; details: RepoDetails }
  /**
   * Main always sets `scanId`, as on `repoDetails`. The renderer drops an
   * error whose `scanId` names another scan (ADR-0053 clause 9).
   */
  | { type: 'repoError'; scanId?: number; id: string; message: string }
  /**
   * The repo is a linked worktree of `mainId`, which this scan also found.
   * Drop the entry: the main repo's `worktrees` lists it. The scan can only
   * tell after `repoFound`, because asking git is the only allowed way to know.
   */
  | { type: 'repoGrouped'; id: string; mainId: string }
  /**
   * One linked worktree's summary, sent after its repo's `repoDetails`.
   * `index` is its place in that repo's `worktrees`. The scan sends none for
   * a prunable or missing worktree. `error` says why git failed.
   */
  | ({ type: 'worktreeSummary'; repoId: string; index: number } & (
      | { summary: WorktreeSummary }
      | { error: string }
    ))
  | { type: 'rootError'; path: string; code: string; message: string }
  /** A folder below a root that the scan could not read or skipped (ADR-0007 clause 2). */
  | { type: 'dirError'; path: string; code: string; message: string }
  /**
   * A failure that stops every git job in the scan, sent at most once per
   * scan. `GIT_NOT_FOUND` means no git binary was found; the walk still lists
   * each repo, but no `repoDetails` or `repoError` follows for the ones whose
   * job had not finished.
   */
  | { type: 'scanError'; code: 'GIT_NOT_FOUND'; message: string }
  /**
   * The walk has ended and every possible worktree is grouped or known to
   * stay an entry, so no `repoFound` or `repoGrouped` follows. Sent at most
   * once per scan, before `scanFinished`. A scan that fails early can skip
   * it, and the renderer then shows the list at `scanFinished`.
   */
  | { type: 'discoveryFinished' }
  | { type: 'scanFinished' };

/**
 * A repo's open issue and pull request counts (ADR-0043). `OFF` means the
 * setting is off, `UNSUPPORTED` that the remote is not a github.com or
 * gitlab.com repo, and `UNAVAILABLE` that the request failed.
 */
export type HostCountsResult =
  | { kind: 'OFF' }
  | { kind: 'UNSUPPORTED' }
  | { kind: 'UNAVAILABLE' }
  | { kind: 'OK'; issues: number; pulls: number };

/**
 * One repo's counts, sent after its `repoDetails`, and possibly after
 * `scanFinished`. Main sends none while the setting is off.
 */
export interface HostCountsMessage {
  /** The scan that asked for the counts, as in its `scanStarted`. */
  scanId: number;
  realpath: string;
  /** `RepoDetails.normalizedRemoteUrl` when main asked, such as `github.com/owner/name`. */
  remoteUrl: string | null;
  result: Exclude<HostCountsResult, { kind: 'OFF' }>;
}

export type SortOrder = 'name' | 'lastCommit';
export type ListFilter = 'all' | 'changes';

/**
 * The app's colour theme. `system` follows the macOS appearance. Main applies
 * it only through `nativeTheme.themeSource` (ADR-0017 clause 9).
 */
export type Theme = 'system' | 'light' | 'dark';

/** Every theme, in the order the Settings view lists them. */
export const THEMES: readonly Theme[] = ['system', 'light', 'dark'];

/** Contents of `settings.json` in userData (ADR-0004). */
export interface Settings {
  /** Absolute folders the scanner walks. May be empty. */
  roots: string[];
  /** Picomatch globs, relative to each root, for folders the scanner never enters (ADR-0003 clause 3). */
  ignorePatterns: string[];
  /** Folder names the scanner never enters. */
  skipList: string[];
  sort: SortOrder;
  filter: ListFilter;
  /**
   * The list shows only repos with at least one of these types. `[]` turns
   * the type filter off and shows every repo.
   */
  typeFilter: ProjectType[];
  /**
   * When `true`, each scan runs `git fetch` in each repo before reading it.
   * Off by default, since it contacts each repo's remote (ADR-0002, ADR-0008).
   */
  fetchOnRefresh: boolean;
  /**
   * When `true`, a card whose branch is only behind shows an Update button
   * that fast-forwards it. Off by default, since it writes to the repo
   * (ADR-0009 clause 1).
   */
  allowFastForward: boolean;
  /**
   * When `true`, the app may ask github.com and gitlab.com for each repo's
   * open issue and pull request counts. Off by default, since it contacts
   * each repo's host (ADR-0043 clause 1). A file value that is not a boolean
   * loads as `false`.
   */
  showHostCounts: boolean;
  /** Defaults to `system`, also when the file holds an unknown value (ADR-0017 clause 8). */
  theme: Theme;
  /** Plugins the user added by hand (ADR-0047 clause 1). Defaults to `[]`. */
  plugins: PluginRecord[];
}

/** Every plugin kind. */
export const PLUGIN_KINDS = ['executable', 'folder'] as const;

/**
 * How a plugin ships: one executable file, or a folder holding
 * `dashboard-plugin.json` and the command it names.
 */
export type PluginKind = (typeof PLUGIN_KINDS)[number];

/**
 * The SHA-256 hashes the user approved in the review screen (ADR-0047
 * clause 7). `manifest` is the hash of `dashboard-plugin.json`, so only a
 * folder plugin has one.
 */
export interface PluginApprovedHashes {
  command: string;
  manifest?: string;
}

/**
 * One plugin stored in `settings.json`. A plugin is identified by its
 * absolute `path` (ADR-0047 clause 8). It is stored with `enabled: false` and
 * `approvedHashes: null` until the user approves it.
 */
export interface PluginRecord {
  path: string;
  kind: PluginKind;
  enabled: boolean;
  approvedHashes: PluginApprovedHashes | null;
  /**
   * The protocol version that the `describe` the user approved declared
   * (ADR-0055 clause 11). `updatePlugin` and loading leave it out for version
   * 0, and a record without it reads as 0, since records stored before
   * version 1 existed are all version 0. Read it with `pluginProtocolVersion` in
   * `src/main/persistence/settingsStore.ts`.
   */
  protocolVersion?: ProtocolVersion;
  /**
   * The values the user saved in the plugin's `settings.section`, keyed by
   * field id. It may hold ids the plugin's latest `describe` no longer
   * declares; main keeps them stored but never shows or sends them (ADR-0049
   * clause 12). Absent until the first value is saved.
   */
  settings?: PluginSettingValues;
}

/** A value of one plugin settings field. Phase 1 has no secret type (ADR-0049 clause 12). */
export type PluginSettingValue = string | number | boolean;

/** Plugin settings values keyed by field id. */
export type PluginSettingValues = Record<string, PluginSettingValue>;

/** The field types of `settingsFields` in `protocol/schemas/describe.schema.json`. */
export const PLUGIN_SETTING_FIELD_TYPES = ['text', 'boolean', 'number', 'select'] as const;

export type PluginSettingFieldType = (typeof PLUGIN_SETTING_FIELD_TYPES)[number];

/** One entry of a valid `describe`'s `settingsFields`. Treat `label`, `description` and `options` as hostile text. */
export interface PluginSettingField {
  id: string;
  label: string;
  type: PluginSettingFieldType;
  description?: string;
  /** Present on a `select` field only. */
  options?: string[];
  /**
   * The value a version 1 action's `select` input starts at. The describe
   * schema allows it only there, and `protocol/validate.mjs` refuses one that
   * is not in `options` (ADR-0061 clause 6).
   */
  default?: string;
}

/**
 * One plugin's section in Settings: an enabled plugin whose latest `describe`
 * this session has a `settings.section` contribution. `values` holds only the
 * stored values of the fields in `fields` that fit the field's type. Every
 * string here came from the plugin or the user, so show it only as text.
 */
export interface PluginSettingsSection {
  pluginPath: string;
  /** The `title` of the plugin's first `settings.section` contribution. */
  title: string;
  fields: PluginSettingField[];
  values: PluginSettingValues;
}

/**
 * The result of saving one plugin settings value. Main saves nothing when `ok`
 * is `false`:
 * - `STALE`: the path is not a stored, enabled plugin, or its latest
 *   `describe` this session declares no such field in a `settings.section`.
 * - `invalid-value`: the value does not fit the field's type, or is not one of
 *   a `select` field's options.
 */
export type PluginSettingResult =
  | { ok: true; value: PluginSettingValue }
  | { ok: false; error: 'STALE' | 'invalid-value' };

/** The most characters of a plugin's stderr that a `PluginRunResult` holds. */
export const PLUGIN_STDERR_CAP_CHARS = 4096;

/**
 * Why a plugin run gave no value:
 * - `TIMEOUT`: the run passed the time limit, so main killed it.
 * - `EXIT`: the plugin exited with a non-zero code or was killed by a signal.
 * - `OUTPUT_CAP`: stdout and stderr together passed the size limit, so main
 *   killed it.
 * - `NOT_JSON`: stdout is not JSON.
 * - `SCHEMA`: stdout breaks the protocol schema, or an action names a page the
 *   plugin's latest `describe` doesn't declare.
 * - `SPAWN`: the process could not start.
 * - `STALE`: the plugin is not stored or not enabled, or the view or repo is
 *   not in the latest `describe` or scan. For a job call, it also covers a
 *   plugin whose approved protocol version has no job verbs, and a request
 *   whose fields are malformed, such as a job id outside the `run` schema's
 *   pattern. Main started nothing.
 * - `NEEDS_REVIEW`: a plugin file is missing or changed since approval, or its
 *   `describe` now declares a protocol version other than the approved one.
 *   Main disabled the plugin and ran nothing more (ADR-0047 clause 7, ADR-0055
 *   clause 11).
 * - `REFUSED`: the plugin's files can't be reviewed, for example a missing
 *   command file, or its `describe` declares a protocol version the app
 *   doesn't support. Only the Settings review flow shows it, for a `refused`
 *   review stage.
 */
export type PluginRunErrorKind =
  | 'TIMEOUT'
  | 'EXIT'
  | 'OUTPUT_CAP'
  | 'NOT_JSON'
  | 'SCHEMA'
  | 'SPAWN'
  | 'STALE'
  | 'NEEDS_REVIEW'
  | 'REFUSED';

/**
 * The outcome of one plugin call. `value` has passed schema validation. On an
 * error, `stderr` holds at most `PLUGIN_STDERR_CAP_CHARS` characters of the
 * plugin's stderr. It is `''` when no process ran. Treat `message` and `stderr` as
 * hostile plain text (ADR-0047 clause 18).
 */
export type PluginRunResult<T = unknown> =
  | { ok: true; value: T }
  | { ok: false; kind: PluginRunErrorKind; message: string; stderr: string };

/**
 * The result of a plugin change. Main saves nothing when `ok` is `false`:
 * - `invalid-path`: the path is not an absolute path string.
 * - `invalid-kind`: the kind is not one of `PLUGIN_KINDS`.
 * - `duplicate-path`: a plugin with that path is already stored.
 * - `unknown-plugin`: no stored plugin has that path.
 */
export type PluginResult =
  | { ok: true }
  | { ok: false; error: 'invalid-path' | 'invalid-kind' | 'duplicate-path' | 'unknown-plugin' };

/** The parts of a valid `describe` output that main reads. */
export interface PluginDescribe {
  contributions: {
    kind: string;
    id: string;
    /** The schema requires it. Main's checks don't read it, so test data may leave it out. */
    title?: string;
    view?: string;
    /** `false` keeps the view out of launch and Refresh calls (ADR-0047 clause 14). */
    statusOnRefresh?: boolean;
    when?: { files: string[] };
    /** The input keys a version 1 page declares (ADR-0066 clause 5). Hostile plugin data that the schema checked. */
    inputs?: string[];
  }[];
  /** The schema requires it; test fixtures that never read it may leave it out. */
  settingsFields?: PluginSettingField[];
  [key: string]: unknown;
}

/**
 * An action's target: a page of the same plugin, or, in a version 1 plugin, an
 * action its `describe` declares, with optional preset input keyed by input id
 * (ADR-0061 clause 3). Treat every value in `input` as hostile.
 */
export type PluginStatusActionTarget =
  | { page: string; input?: Record<string, string> }
  | { run: string; input?: Record<string, string | number | boolean> };

/** One action of a `status` output or of a `done` event's next steps. Treat `label` as hostile text. */
export interface PluginStatusAction {
  label: string;
  target: PluginStatusActionTarget;
}

/** A valid `status` output. Its `protocolVersion` is the version the plugin declared, which main validated it against. */
export interface PluginStatus {
  protocolVersion: ProtocolVersion;
  primitives: unknown[];
  actions?: PluginStatusAction[];
}

/** A valid version 1 `run` output. `jobId` matches the `run` schema's pattern. */
export interface PluginRunOutput {
  protocolVersion: 1;
  jobId: string;
}

/**
 * One valid line of version 1 `events` output. Each `kind` adds its own
 * payload fields, which `protocol/schemas/v1/events.schema.json` lists. Treat
 * every string in it as hostile text (ADR-0057 clause 17).
 */
export type PluginJobEvent = PluginDoneEvent | PluginOtherJobEvent;

interface PluginJobEventBase {
  seq: number;
  time: string;
  jobId: string;
  [payload: string]: unknown;
}

/** A valid `done` event. */
export interface PluginDoneEvent extends PluginJobEventBase {
  kind: 'done';
  /**
   * Actions to offer once the job ends, at most 3. Main forwards them only
   * after `actionTargetErrors` backs each target against the latest describe
   * (ADR-0061 clause 4). `jobs.json` never stores them.
   */
  nextSteps?: PluginStatusAction[];
}

export interface PluginOtherJobEvent extends PluginJobEventBase {
  kind: 'progress' | 'log' | 'decision' | 'message';
}

/**
 * One action of a valid version 1 `describe`. A user's press runs it as a job.
 * Treat `label` and `confirm` as hostile text.
 */
export interface PluginAction {
  id: string;
  label: string;
  /** `repo` runs on one scanned repo; `none` runs on no repo. */
  scope: 'repo' | 'none';
  /** The form fields the user fills in, with the same shape as `settingsFields`. */
  inputs?: PluginSettingField[];
  confirm?: string;
  cancellable?: boolean;
  /**
   * Declared by the plugin. The app never reads it: whether a job takes a
   * typed reply comes from the `acceptsText` of the job's thread.
   */
  acceptsText?: boolean;
  /** Marks the action `protocol/plugin-check` runs as its sample job (ADR-0055 clause 8). */
  sample?: boolean;
}

/** A valid decision primitive (`protocol/schemas/v1/decision.schema.json`). Treat every string as hostile text. */
export interface PluginDecision {
  type: 'decision';
  id: string;
  title: string;
  summary: string;
  options: { id: string; label: string }[];
  discards?: string[];
  requiresNotes?: string[];
  detail?: unknown;
  jobName?: string;
}

/** A JSON value, as `jobs.json` stores a job's input. */
export type JobJsonValue = string | number | boolean | null | JobJsonValue[] | { [key: string]: JobJsonValue };

/** A job record's key in `jobs.json`: always plugin path plus job id, never the job id alone (ADR-0056 clause 8). */
export interface PluginJobKey {
  pluginPath: string;
  jobId: string;
}

/** The job states a record can hold. `running`, `waiting` and `cancelling` are active; the rest are finished. */
export type PluginJobState = 'running' | 'waiting' | 'cancelling' | 'done' | 'failed' | 'cancelled';

/** What each kind of History entry holds (ADR-0063 clause 2). */
export interface JobHistoryDataByKind {
  /** The job's input as an ordered list of label and value pairs. */
  start: { input: { label: string; value: string }[] };
  log: { text: string };
  message: { text: string };
  /** Render `summary` and `detail` only as restricted Markdown (ADR-0049, required by ADR-0063 clause 11). */
  question: {
    decisionId: string;
    title: string;
    options: { id: string; label: string }[];
    summary: string;
    detail: string;
  };
  /** `decisionId` and `title` are those of the question it answers. */
  answer: { decisionId: string; title: string; choice: string; notes: string };
  cancel: Record<string, never>;
  end: { outcome: string };
}

export type JobHistoryKind = keyof JobHistoryDataByKind;

/**
 * Who wrote an entry, and when. `you` and `app` entries carry an app-clock
 * time in milliseconds. A `plugin` entry carries the plugin's own event time
 * as display text only, since no code compares it with the app clock
 * (ADR-0063 clause 7).
 */
export type JobHistoryStamp = { actor: 'you' | 'app'; at: number } | { actor: 'plugin'; pluginTime: string };

/** One audit entry in a job record's History. Entries keep append order. */
export type JobHistoryEntry = {
  [K in JobHistoryKind]: JobHistoryStamp & { kind: K; data: JobHistoryDataByKind[K] };
}[JobHistoryKind];

/** A job's audit list. `dropped` counts the `log` and `message` entries the cap removed. */
export interface JobHistory {
  entries: JobHistoryEntry[];
  dropped: number;
}

/**
 * One record in `jobs.json`: the ADR-0056 clause 3 fields plus `history` and
 * `lastOpenedAt` (ADR-0063 clause 1). `jobId`, `state`, `outcome` and
 * `summary` came from plugin output.
 */
export interface PluginJobRecord extends PluginJobKey {
  actionId: string;
  /** The user's form values, stored as entered. */
  input: JobJsonValue;
  /** The repo's realpath, or `null` for a job that runs on no repo. */
  repo: string | null;
  /** ISO 8601 time the app stored the record. */
  startedAt: string;
  /** The last state the app saw. */
  state: PluginJobState;
  /** From the `done` event; absent until one arrives. */
  outcome?: string;
  summary?: string;
  history: JobHistory;
  /** When the user last opened the job page, as app-clock milliseconds. `null` if they never opened it. */
  lastOpenedAt: number | null;
}

export type JobRecord = PluginJobRecord;

/** What the renderer sends to start an action as a job. */
export interface RunActionRequest {
  pluginPath: string;
  actionId: string;
  /** A realpath from the latest scan for a `repo`-scope action, `null` for a `none`-scope one. */
  repo: string | null;
  /**
   * The form values keyed by input id. Together with `presetInput` they must
   * fill every declared input, and hold nothing else.
   */
  input: Record<string, PluginSettingValue>;
  /**
   * The preset input of the pressed `{ run, input }` target, as the plugin
   * printed it. Main checks it against the latest `describe` and merges it over
   * `input`, so a preset value wins on a shared field (ADR-0061 clauses 8 and 9).
   */
  presetInput?: Record<string, PluginSettingValue>;
}

/** What the renderer sends to answer a job's open decision. */
export interface AnswerRequest extends PluginJobKey {
  decisionId: string;
  choice: string;
  notes?: string;
}

/** What the renderer sends to cancel a job. */
export type CancelRequest = PluginJobKey;

/** What the renderer sends to reply in a job's thread. */
export interface MessageRequest extends PluginJobKey {
  text: string;
}

/** What the renderer sends to open a job. */
export type OpenJobRequest = PluginJobKey;

/** The result of `markJobOpened`. `INVALID_STATE` means main's clock gave no finite time. */
export type JobMarkOpenedResult = 'OK' | 'STALE' | 'INVALID_STATE';

/** What the renderer sends to say which jobs are on screen. */
export interface SetVisibleJobsRequest {
  keys: PluginJobKey[];
}

/**
 * Why main started or sent nothing for a job request:
 * - `STALE`: the request is malformed; its job, action, repo, decision or
 *   choice no longer matches `jobs.json`, the latest `describe`, the latest
 *   scan or the job's latest open decision; or the job's state no longer
 *   allows the call, for example a cancel of a finished job.
 * - `NEEDS_REVIEW`: the plugin is not stored, not enabled, not approved or not
 *   protocol version 1.
 * - `REFUSED`: the request is current but not allowed, for example a cancel
 *   of an action not declared `cancellable`, a choice that needs notes sent
 *   without them, or a reply to a thread that takes no text.
 * - `DUPLICATE`: a `running` or `waiting` job with the same plugin, action,
 *   repo and input exists; `jobId` names it.
 * - `FAILED`: main called the plugin and the call failed, or `run` printed a
 *   job id this plugin already used. Treat `error`'s `message` and `stderr`
 *   as hostile plain text.
 */
export type PluginJobFailure =
  | { ok: false; kind: 'STALE' | 'NEEDS_REVIEW' | 'REFUSED'; message: string }
  | { ok: false; kind: 'DUPLICATE'; jobId: string; message: string }
  | { ok: false; kind: 'FAILED'; error: Extract<PluginRunResult, { ok: false }> };

export type RunActionResult = { ok: true; jobId: string; job: PluginJobRecord } | PluginJobFailure;

/** The result of `answer`, `cancel` and `message`. */
export type JobCallReply = { ok: true } | PluginJobFailure;

/**
 * The result of `openJob`: the stored record and the events main holds in
 * memory for this session, oldest first. Main runs no plugin for it.
 */
export type OpenJobResult = { ok: true; job: PluginJobRecord; events: PluginJobEvent[] } | PluginJobFailure;

/**
 * What main pushes on `plugin:jobUpdate`:
 * - `events`: a poll returned new events; `state` is the job's state after them.
 * - `error`: an `events` poll failed; main changed no state.
 * - `state`: main set the job's state after a successful `answer` or `cancel`.
 * - `decision`: a version 1 `status` result named the open decision of a job
 *   whose record is `waiting`. Main holds it in memory only.
 */
export type PluginJobUpdate =
  | { type: 'events'; key: PluginJobKey; events: PluginJobEvent[]; state: PluginJobState }
  | { type: 'error'; key: PluginJobKey; error: Extract<PluginRunResult, { ok: false }> }
  | { type: 'state'; key: PluginJobKey; state: PluginJobState }
  | { type: 'decision'; key: PluginJobKey; decision: PluginDecision };

/**
 * The job calls the preload exposes as `window.repoDashboard.jobs`. Main
 * checks every request against `jobs.json`, the stored plugins, the latest
 * `describe` and the latest scan before it calls a plugin (ADR-0057 clause 16).
 */
export interface PluginJobsApi {
  /** Starts an action as a job. Call it only from the user's press, after any confirmation and form. */
  runAction(request: RunActionRequest): Promise<RunActionResult>;
  answer(request: AnswerRequest): Promise<JobCallReply>;
  /** Call it only after the user confirms the cancel. */
  cancel(request: CancelRequest): Promise<JobCallReply>;
  message(request: MessageRequest): Promise<JobCallReply>;
  /** The job's record and in-memory events. Runs no plugin. */
  openJob(request: OpenJobRequest): Promise<OpenJobResult>;
  /** Every record in `jobs.json`. */
  listJobs(): Promise<PluginJobRecord[]>;
  /** Replaces the set of jobs on screen, which main polls more often. */
  setVisibleJobs(request: SetVisibleJobsRequest): Promise<void>;
  /**
   * Stores the app-clock time as the job's `lastOpenedAt`. Call it when the
   * job page opens. Runs no plugin. `STALE`: `jobs.json` no longer holds the
   * job, and main wrote nothing.
   */
  markJobOpened(pluginPath: string, jobId: string): Promise<JobMarkOpenedResult>;
  /** Calls `listener` with each job update main pushes. Returns a function that removes the listener. */
  onJobUpdate(listener: (update: PluginJobUpdate) => void): () => void;
}

/** A valid version 1 `cancel` output. */
export interface PluginCancelOutput {
  protocolVersion: 1;
  state: 'cancelling' | 'cancelled';
}

/** A valid version 1 `answer` or `message` output, which holds nothing else. */
export interface PluginAckOutput {
  protocolVersion: 1;
}

/**
 * The result of one `repo.card` view call that a launch or Refresh scan made
 * for one repo. Main sends it on `plugins:cardResult` as soon as the call ends,
 * before that scan's `scanFinished`.
 */
export interface PluginCardResult {
  /** The scan that made the call, as in its `scanStarted`. */
  scanId: number;
  pluginPath: string;
  viewId: string;
  repoRealpath: string;
  /** Treat an error's `message` and `stderr` as hostile plain text (ADR-0047 clause 18). */
  result: PluginRunResult<PluginStatus>;
}

/**
 * What the review screen shows for a stored plugin:
 * - `warning`: a bare executable. Show the full-rights warning, which says the
 *   plugin runs with the user's rights, and the path. Then call
 *   `confirmWarning`. Nothing has run.
 * - `review`: the plugin's describe data, or for an executable the error its
 *   `describe` run gave. `hashes` are SHA-256 hashes taken when the data was
 *   read: for a folder, the command file's and the manifest's, the manifest's
 *   from the bytes that were parsed; for an executable, the file's just before
 *   `describe` ran. Pass them to `approve`.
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

/**
 * A stored plugin's state as Settings shows it. A never-approved plugin needs
 * a review. An approved one that is off shows Disabled, whether the user or a
 * hash mismatch turned it off: the stored record doesn't say which.
 */
export type PluginStatusLabel = 'Enabled' | 'Disabled' | 'Needs review';

/**
 * One row of Settings' plugin list, from `plugins:summaries`. `describe` is
 * the describe main resolves for an enabled plugin, else a folder plugin's
 * `dashboard-plugin.json` after the add flow's checks, else `null`. `name` and
 * `version` are its non-empty string fields. Without one, `name` is the path's
 * last segment and `version` is `null`. Render every string here only as text.
 */
export interface PluginSummary {
  path: string;
  kind: PluginKind;
  enabled: boolean;
  status: PluginStatusLabel;
  name: string;
  version: string | null;
  describe: PluginDescribe | null;
}

/** The result of approving, disabling or removing a plugin. Main changed nothing when `ok` is `false`. */
export type PluginChangeResult = { ok: true } | { ok: false; error: 'STALE' | 'NEEDS_REVIEW'; message: string };

/**
 * The result of `plugins:pick`. `canceled` means the user closed the picker
 * and main stored nothing. On a refusal, `message` says why, and main stored
 * nothing.
 */
export type PluginPickResult = { canceled: true } | { ok: true; plugin: PluginRecord } | { ok: false; message: string };

/**
 * The result of `plugins:openLink`. `REFUSED`: the value was not an `https:`
 * URL main accepts, and main showed nothing. `CANCELLED`: the user did not
 * pick Open. `FAILED`: the user picked Open and `shell.openExternal` threw.
 */
export type PluginOpenLinkResult = { ok: true } | { ok: false; reason: 'REFUSED' | 'CANCELLED' | 'FAILED' };

/**
 * The plugin calls the preload exposes as `window.repoDashboard.plugins`. Each
 * call that takes a path returns `STALE` and does nothing when the path is not
 * a stored plugin (ADR-0047 clause 8).
 */
export interface PluginsApi {
  /** Every stored plugin. */
  list(): Promise<PluginRecord[]>;
  /** Every stored plugin with its name, version, status and known describe. Never runs a plugin. */
  summaries(): Promise<PluginSummary[]>;
  /** Opens a file-or-folder picker and stores the chosen path as a disabled plugin. */
  pick(): Promise<PluginPickResult>;
  /** The review data for a folder, or the warning stage for an executable. Never runs the plugin. */
  review(path: string): Promise<PluginReview>;
  /** Runs `describe` for a stored executable. Call it only after the user confirms the full-rights warning. */
  confirmWarning(path: string): Promise<PluginReview>;
  /** Enables the plugin when its files still match `hashes` from the review. */
  approve(path: string, hashes: PluginApprovedHashes): Promise<PluginChangeResult>;
  disable(path: string): Promise<PluginChangeResult>;
  remove(path: string): Promise<PluginChangeResult>;
  /**
   * Asks main to open a link from a plugin document. Main opens only an
   * `https:` URL, and only after the user confirms it in a main-process dialog
   * (ADR-0049 clause 6).
   */
  openLink(url: string): Promise<PluginOpenLinkResult>;
  /**
   * Runs the view of a plugin page. Pass `repoRealpath` for a `repo.page` and
   * leave it out for a `nav.page`. Main returns `STALE` and runs nothing when
   * the plugin, the page id in its latest `describe` or the repo in the latest
   * scan no longer matches (ADR-0049 clause 14). `input` is a page target's
   * input as plugin output gave it. Main checks it again against the page's
   * declared `inputs` and returns `STALE` when it no longer fits (ADR-0066
   * clause 8). Treat an error's `message` and `stderr` as hostile plain text
   * (ADR-0047 clause 18).
   */
  openPage(path: string, pageId: string, repoRealpath?: string, input?: PageInput): Promise<PluginRunResult<PluginStatus>>;
  /**
   * The result main holds in memory for a page opened with this input, if
   * any. Main runs the same checks as `openPage` and runs no plugin. It
   * answers `{ entry: null }` when a check fails, when `input` is empty or
   * when it holds no result (ADR-0069 clause 9).
   */
  cachedPage(request: PluginCachedPageRequest): Promise<PluginCachedPageResult>;
  /**
   * The contributions of each enabled, approved plugin, in stored order, from
   * a `describe` main validated. Main runs no plugin for this call. If main
   * has no `describe` for a plugin while a scan runs, the answer waits for
   * that scan's `describe` of it or for the scan to end. A plugin with no
   * `describe`, or whose `describe` failed, is left out.
   */
  contributions(): Promise<PluginContributions[]>;
  /**
   * Calls `listener` with each `repo.card` result a scan sends. Returns a
   * function that removes the listener.
   */
  onCardResult(listener: (result: PluginCardResult) => void): () => void;
}

/**
 * One result of a page opened with input, as main holds it for the session in
 * `src/main/plugins/pageInputCache.ts` (ADR-0069 clauses 5 to 10). `result`
 * is validated plugin output; treat every value in it as hostile.
 */
export interface PageInputCacheEntry {
  result: Extract<PluginRunResult<PluginStatus>, { ok: true }>;
  /** `Date.now()` when main stored the result. */
  cachedAt: number;
  /** The plugin's stored approved hashes when main stored the result. */
  hashes: PluginApprovedHashes;
  /** The keys of the input the page was opened with. */
  inputKeys: string[];
}

/** The request of `plugins:cachedPage`. Leave `repoRealpath` out for a `nav.page`. */
export interface PluginCachedPageRequest {
  pluginPath: string;
  pageId: string;
  repoRealpath?: string;
  input: PageInput;
}

export interface PluginCachedPageResult {
  entry: PageInputCacheEntry | null;
}

/** One enabled plugin's contributions, as `plugins:contributions` returns them. Treat every value as hostile text (ADR-0049 clause 16). */
export interface PluginContributions {
  path: string;
  contributions: PluginDescribe['contributions'];
  /** The actions of a version 1 `describe`; absent when it declares none. */
  actions?: PluginAction[];
}

/** The settings the repo list toolbar reads and changes over IPC. */
export type ListPrefs = Pick<Settings, 'sort' | 'filter' | 'typeFilter'>;

/** The settings `settings:update` changes. */
export type UpdatableSettings = Pick<Settings, 'sort' | 'filter' | 'typeFilter' | 'theme'>;

/**
 * The result of adding an ignore pattern or skip list entry. Main checks the
 * value and saves nothing when it is invalid; `error` says why, for display.
 */
export type ListEditResult = { ok: true; list: string[] } | { ok: false; error: string };

/**
 * A repo group the user made (ADR-0040). Main creates the `id`; a rename
 * changes only `name`. Show `name` only as plain text (ADR-0040 clause 10).
 */
export interface RepoGroup {
  id: string;
  name: string;
}

/** The longest group name main saves, after trimming. */
export const MAX_GROUP_NAME_LENGTH = 60;

/** The most groups main saves. */
export const MAX_GROUPS = 100;

/**
 * One repo's place in a group, stored in `settings.json` (ADR-0040 clause 3).
 * A repo has at most one. `realpath` and `originUrl` come from the scan, so
 * treat them as hostile text.
 */
export interface GroupMember {
  realpath: string;
  /**
   * The scan's remote URL with credentials stripped. `null` when the repo had
   * no remote, `stripCredentials` refused it, or the scan had not read the
   * remote yet when the repo was first moved into a group.
   */
  originUrl: string | null;
  groupId: string;
}

/**
 * The result of a group change. Main saves nothing when `ok` is `false`:
 * - `invalid-name`: the trimmed name is empty, longer than
 *   `MAX_GROUP_NAME_LENGTH` or not a string.
 * - `duplicate-name`: another group has the same name, ignoring case.
 * - `unknown-group`: no group has that id.
 * - `unknown-repo`: the realpath is not a repo from the current or last scan.
 * - `limit`: there are already `MAX_GROUPS` groups.
 */
export type GroupResult =
  | { ok: true }
  | { ok: false; error: 'invalid-name' | 'duplicate-name' | 'unknown-group' | 'unknown-repo' | 'limit' };

/**
 * The result of a group change you can undo: a repo move, a bulk move, a new
 * group or a deletion (ADR-0065 clause 5). On success, `changeToken` names
 * this change for `undoGroupChange`, and `undoMs` is how long, in
 * milliseconds, main accepts that undo. A success that changed nothing has
 * `changeToken: null` and `undoMs: 0`, offers no undo, and leaves the token
 * of the change before it undoable. The failures are those of `GroupResult`.
 */
export type GroupChangeResult =
  | { ok: true; changeToken: string | null; undoMs: number }
  | Extract<GroupResult, { ok: false }>;

/**
 * The result of `undoGroupChange`. `STALE` means main restored nothing: the
 * token is not text or not the newest change's, its undo time has passed, a
 * rename, reorder, fold change or scan reconciliation wrote groups after it,
 * or it was already used.
 */
export type UndoGroupChangeResult = { ok: true } | { ok: false; error: 'STALE' };

/** Which way `groups:reorder` moves a group in the stored order. */
export type GroupDirection = 'up' | 'down';

/**
 * The result of moving a group up or down. Main saves nothing when `ok` is
 * `false`:
 * - `unknown-group`: no group has that id.
 * - `at-edge`: the group is already first and moves up, or last and moves down.
 * - `invalid-direction`: the direction is not `up` or `down`.
 */
export type MoveGroupResult = { ok: true } | { ok: false; error: 'unknown-group' | 'at-edge' | 'invalid-direction' };

/**
 * The folded-section key of the Ungrouped section. Every other key is a group
 * id. Ungrouped is not a stored group (ADR-0065 clause 2), and main-made group
 * ids are UUIDs, so this key can't name a group.
 */
export const UNGROUPED_FOLD_KEY = 'ungrouped';

/**
 * What `groups:list` returns. `members` holds only records whose group
 * exists; any other repo is Ungrouped (ADR-0040 clause 7).
 */
export interface GroupList {
  groups: RepoGroup[];
  members: { realpath: string; groupId: string }[];
}

/** One entry in `notes.json` in userData (ADR-0004 clause 4). */
export interface NoteRecord {
  id: string;
  /**
   * The repo's real path, with symlinks resolved, that the note belongs to.
   * This is the key for matching a note to a repo. It changes only when the
   * user saves the note again, or when a scan no longer finds this path and
   * the app moves the note to the one current repo with the same
   * `normalizedOriginUrl` (ADR-0004 clause 5).
   */
  realpath: string;
  /** Origin URL with credentials stripped; `null` when the repo has no origin. */
  normalizedOriginUrl: string | null;
  /**
   * The repo's path as the scanner last reported it, for display. It differs
   * from `realpath` when the scanner reached the repo through a symlink. It
   * also lets an orphaned note show where its repo was. A note is orphaned
   * when no scanned repo has its `realpath`, and the scan found no single
   * repo it can safely move to by `normalizedOriginUrl` (ADR-0004 clause 6).
   * `reconcileNotes` in `src/main/notes/reconcile.ts` lists the rules.
   */
  lastKnownPath: string;
  /**
   * The remote URL last seen for the repo, with credentials removed like
   * `RepoDetails.remoteUrl`; `null` when there was none. Shown to the user;
   * `normalizedOriginUrl` is the key for matching.
   */
  lastKnownRemote: string | null;
  text: string;
  /** ISO 8601. */
  updatedAt: string;
  /**
   * `true` when the last scan that could read the note's location matched it
   * to no repo (ADR-0004 clause 6). Absent otherwise, and in files saved
   * before reconciliation existed.
   */
  orphaned?: true;
}

/** The longest note text main saves, so every save can rewrite `notes.json` quickly (ADR-0004). */
export const MAX_NOTE_LENGTH = 20_000;

/**
 * What the renderer sends to save a note. Main takes the repo's path and
 * remote from its own scan results, not from the renderer.
 */
export interface NoteSaveRequest {
  /** The entry's `id`, which is the repo's realpath. */
  realpath: string;
  text: string;
}

/**
 * `UNKNOWN_REPO` means the realpath is not a repo from the current or last
 * scan. `TOO_LONG` means the text is over the size limit. `FAILED` means main
 * rejected the request or could not save it, for example text that is not a
 * string or a failed write to `notes.json`. Main saves nothing in all three
 * cases.
 */
export type NoteSaveResult =
  | { ok: true; note: NoteRecord | null }
  | { ok: false; code: 'UNKNOWN_REPO' | 'TOO_LONG' | 'FAILED' };

/**
 * How to reattach an orphaned note to an entry that already has a note.
 * `replace` deletes the entry's note and keeps the orphan's text. `merge`
 * keeps one note with the entry's text, a blank line, then the orphan's text.
 */
export type ReattachMode = 'replace' | 'merge';

/** What the renderer sends to reattach an orphaned note to a current entry. */
export interface NoteReattachRequest {
  noteId: string;
  /** The target entry's `id`, which is its realpath. */
  targetRealpath: string;
  /** Leave out until main answers `CONFLICT`, then send the user's choice. */
  mode?: ReattachMode;
}

/**
 * `CONFLICT` means the target already has a note and the request had no
 * `mode`. `NOT_ORPHAN` means the note does not exist or is not orphaned.
 * `UNKNOWN_REPO` means the target is not a repo from the current or last scan.
 * `TOO_LONG` means a merge would pass `MAX_NOTE_LENGTH`. `FAILED` means main
 * rejected the request or could not save it, for example an unknown `mode`
 * or a failed write to `notes.json`. Main saves nothing when `ok` is `false`.
 */
export type NoteReattachResult =
  | { ok: true; note: NoteRecord }
  | { ok: false; code: 'CONFLICT' | 'NOT_ORPHAN' | 'UNKNOWN_REPO' | 'TOO_LONG' | 'FAILED' };

/** `NOT_ORPHAN` and `FAILED` mean the same as in `NoteReattachResult`. */
export type NoteDeleteResult = { ok: true } | { ok: false; code: 'NOT_ORPHAN' | 'FAILED' };

export const IPC_CHANNELS = {
  /** Renderer to main. Main ignores it while a scan is running (ADR-0003). */
  scanStart: 'scan:start',
  /** Main to renderer. Carries one `ScanEvent`. */
  scanEvent: 'scan:event',
  /** Main to renderer. Carries one `HostCountsMessage`. */
  scanHostCounts: 'scan:hostCounts',
  /** Renderer to main, invoke. Resolves to the saved `Settings`. */
  settingsGet: 'settings:get',
  /** Renderer to main, invoke. Saves a `Partial<UpdatableSettings>` and resolves to the saved `UpdatableSettings`. */
  settingsUpdate: 'settings:update',
  /** Renderer to main, invoke. Opens a folder picker; resolves to the new roots, or `null` if cancelled. */
  settingsAddRootViaPicker: 'settings:addRootViaPicker',
  /** Renderer to main, invoke. Removes a root; resolves to the new roots. */
  settingsRemoveRoot: 'settings:removeRoot',
  /** Renderer to main, invoke. Resolves to a `ListEditResult` for the ignore patterns. */
  settingsAddIgnorePattern: 'settings:addIgnorePattern',
  /** Renderer to main, invoke. Resolves to the new ignore patterns. */
  settingsRemoveIgnorePattern: 'settings:removeIgnorePattern',
  /** Renderer to main, invoke. Resolves to a `ListEditResult` for the skip list. */
  settingsAddSkipEntry: 'settings:addSkipEntry',
  /** Renderer to main, invoke. Resolves to the new skip list. */
  settingsRemoveSkipEntry: 'settings:removeSkipEntry',
  /** Renderer to main, invoke. Restores the default skip list and resolves to it. */
  settingsResetSkipList: 'settings:resetSkipList',
  /** Renderer to main, invoke. Takes a boolean; resolves to the saved `fetchOnRefresh`. */
  settingsSetFetchOnRefresh: 'settings:setFetchOnRefresh',
  /** Renderer to main, invoke. Takes a boolean; resolves to the saved `allowFastForward`. */
  settingsSetAllowFastForward: 'settings:setAllowFastForward',
  /** Renderer to main, invoke. Takes a boolean; resolves to the saved `showHostCounts`. */
  settingsSetShowHostCounts: 'settings:setShowHostCounts',
  /** Renderer to main, invoke. Resolves to the `PluginSettingsSection`s of the enabled plugins. */
  settingsGetPluginSections: 'settings:getPluginSections',
  /**
   * Renderer to main, invoke. Takes a plugin path, a field id and a value;
   * resolves to a `PluginSettingResult`.
   */
  settingsSetPluginValue: 'settings:setPluginValue',
  /** Renderer to main, invoke. Opens a scanned repo or worktree path in VS Code; resolves to an `OpenResult`. */
  openVSCode: 'open:vscode',
  /** Renderer to main, invoke. Shows a scanned path in Finder; resolves to an `OpenResult`. */
  openFinder: 'open:finder',
  /** Renderer to main, invoke. Opens Terminal.app at a scanned path; resolves to an `OpenResult`. */
  openTerminal: 'open:terminal',
  /** Renderer to main, invoke. Resolves to every `NoteRecord` in `notes.json`. */
  notesGetAll: 'notes:get-all',
  /** Renderer to main, invoke. Saves a `NoteSaveRequest`; resolves to a `NoteSaveResult`. */
  notesSave: 'notes:save',
  /** Renderer to main, invoke. Resolves to the orphaned `NoteRecord`s. */
  notesListOrphans: 'notes:listOrphans',
  /** Renderer to main, invoke. Takes a `NoteReattachRequest`; resolves to a `NoteReattachResult`. */
  notesReattach: 'notes:reattach',
  /**
   * Renderer to main, invoke. Takes a note id; resolves to a `NoteDeleteResult`.
   * The only channel that deletes a note, and only an orphan (ADR-0004 clause 6).
   */
  notesDeleteOrphan: 'notes:deleteOrphan',
  /**
   * Renderer to main, invoke. Takes a URL from a link in a note; resolves to
   * an `OpenLinkResult`. Main opens only http, https and mailto URLs, in the
   * user's default app.
   */
  notesOpenExternal: 'notes:openExternal',
  /**
   * Renderer to main, invoke. Takes a `CommitsBetweenRequest`; resolves to a
   * `CommitsBetweenResult`. The only channel that runs the ranged log (ADR-0010).
   */
  gitCommitsBetween: 'git:commitsBetween',
  /**
   * Renderer to main, invoke. Takes a `FastForwardRequest`; resolves to a
   * `FastForwardResult`. The only channel that runs `git merge` (ADR-0009).
   */
  repoFastForward: 'repo:fastForward',
  /**
   * Renderer to main, invoke. Takes a `WorktreeRef`; resolves to a
   * `WorktreeDetailsResult`. Runs git only for a worktree the last scan listed.
   */
  worktreeDetails: 'worktree:details',
  /**
   * Renderer to main, invoke. Takes a `WorktreeRef`. Stops that worktree's
   * running details read, which then resolves to `{ cancelled: true }`.
   */
  worktreeCancelDetails: 'worktree:cancelDetails',
  /** Renderer to main, invoke. Resolves to a `GroupList`. */
  groupsList: 'groups:list',
  /** Renderer to main, invoke. Takes a name; resolves to a `GroupChangeResult`. */
  groupsCreate: 'groups:create',
  /** Renderer to main, invoke. Takes a group id and a name; resolves to a `GroupResult`. */
  groupsRename: 'groups:rename',
  /** Renderer to main, invoke. Takes a group id; resolves to a `GroupChangeResult`. */
  groupsDelete: 'groups:delete',
  /**
   * Renderer to main, invoke. Takes a repo's realpath and a group id, or
   * `null` for Ungrouped; resolves to a `GroupChangeResult`. Main reads the repo's
   * remote from its own scan results.
   */
  groupsMove: 'groups:move',
  /**
   * Renderer to main, invoke. Takes a group id and a `GroupDirection`;
   * resolves to a `MoveGroupResult`.
   */
  groupsReorder: 'groups:reorder',
  /**
   * Renderer to main, invoke. Takes a list of repo realpaths and a group id,
   * or `null` for Ungrouped; resolves to a `GroupChangeResult`. Main moves none of
   * them unless every realpath is in its scan results, and reads each repo's
   * remote from there.
   */
  groupsMoveMany: 'groups:moveMany',
  /**
   * Renderer to main, invoke. Takes a name and a list of repo realpaths;
   * resolves to a `GroupChangeResult`. Main checks the realpaths as `groups:moveMany`
   * does, then adds the group and its members in one write.
   */
  groupsCreateWithMembers: 'groups:createWithMembers',
  /**
   * Renderer to main, invoke. Takes a `changeToken` from a `GroupChangeResult`;
   * resolves to an `UndoGroupChangeResult`.
   */
  groupsUndo: 'groups:undo',
  /**
   * Renderer to main, invoke. Takes a list of folded section keys, each a
   * group id or `UNGROUPED_FOLD_KEY`; resolves to a `ListEditResult` with the saved keys.
   */
  listPrefsSetFoldedSections: 'listPrefs:setFoldedSections',
  /** Renderer to main, invoke. Resolves to the stored folded section keys. */
  listPrefsGetFoldedSections: 'listPrefs:getFoldedSections',
  /**
   * Renderer to main, invoke. Takes `{ realpath }`; resolves to an
   * `OpenRepoPageResult`. Main rebuilds the page URL from its own scan state
   * and opens it only when it is https (ADR-0042 clauses 5 and 6).
   */
  repoOpenWebPage: 'repo:openWebPage',
  /**
   * Renderer to main, invoke. Takes `{ realpath, kind }` with a `HostListKind`;
   * resolves to an `OpenRepoPageResult`. Opens the github.com or gitlab.com
   * issue or pull request list the same way (ADR-0043 clause 9).
   */
  repoOpenHostList: 'repo:openHostList',
  /** Renderer to main, invoke. Resolves to the stored `PluginRecord`s. */
  pluginsList: 'plugins:list',
  /** Renderer to main, invoke. Resolves to a `PluginSummary` per stored plugin, in stored order. */
  pluginsSummaries: 'plugins:summaries',
  /**
   * Renderer to main, invoke. Opens main's file-or-folder picker; resolves to
   * a `PluginPickResult`. The only channel that adds a plugin path (ADR-0047
   * clause 1).
   */
  pluginsPick: 'plugins:pick',
  /** Renderer to main, invoke. Takes a plugin path; resolves to a `PluginReview`. */
  pluginsReview: 'plugins:review',
  /** Renderer to main, invoke. Takes a plugin path; resolves to a `PluginReview`. */
  pluginsConfirmWarning: 'plugins:confirmWarning',
  /** Renderer to main, invoke. Takes a plugin path and its reviewed hashes; resolves to a `PluginChangeResult`. */
  pluginsApprove: 'plugins:approve',
  /** Renderer to main, invoke. Takes a plugin path; resolves to a `PluginChangeResult`. */
  pluginsDisable: 'plugins:disable',
  /** Renderer to main, invoke. Takes a plugin path; resolves to a `PluginChangeResult`. */
  pluginsRemove: 'plugins:remove',
  /** Renderer to main, invoke. Takes a URL from a plugin document; resolves to a `PluginOpenLinkResult`. */
  pluginsOpenLink: 'plugins:openLink',
  /**
   * Renderer to main, invoke. Takes a plugin path, a page id, for a
   * `repo.page` a repo realpath, and an optional `PageInput`; resolves to a
   * `PluginRunResult<PluginStatus>`.
   */
  pluginsOpenPage: 'plugins:openPage',
  /** Renderer to main, invoke. Takes a `PluginCachedPageRequest`; resolves to a `PluginCachedPageResult`. */
  pluginsCachedPage: 'plugins:cachedPage',
  /** Renderer to main, invoke. Takes nothing; resolves to a `PluginContributions[]`. */
  pluginsContributions: 'plugins:contributions',
  /** Main to renderer. Carries one `PluginCardResult`. */
  pluginCardResult: 'plugins:cardResult',
  /** Renderer to main, invoke. Takes a `RunActionRequest`; resolves to a `RunActionResult`. */
  pluginRunAction: 'plugin:runAction',
  /** Renderer to main, invoke. Takes an `AnswerRequest`; resolves to a `JobCallReply`. */
  pluginAnswer: 'plugin:answer',
  /** Renderer to main, invoke. Takes a `CancelRequest`; resolves to a `JobCallReply`. */
  pluginCancel: 'plugin:cancel',
  /** Renderer to main, invoke. Takes a `MessageRequest`; resolves to a `JobCallReply`. */
  pluginMessage: 'plugin:message',
  /** Renderer to main, invoke. Takes an `OpenJobRequest`; resolves to an `OpenJobResult`. */
  pluginOpenJob: 'plugin:openJob',
  /** Renderer to main, invoke. Takes nothing; resolves to the `PluginJobRecord`s in `jobs.json`. */
  pluginListJobs: 'plugin:listJobs',
  /** Renderer to main, invoke. Takes a `SetVisibleJobsRequest`; resolves when main has applied it. */
  pluginSetVisibleJobs: 'plugin:setVisibleJobs',
  /**
   * Renderer to main, invoke. Takes a plugin path and a job id; resolves to a
   * `JobMarkOpenedResult`, `'STALE'` when either is not text or `jobs.json`
   * holds no such record.
   */
  jobsMarkOpened: 'jobs:markOpened',
  /** Main to renderer. Carries one `PluginJobUpdate`. */
  pluginJobUpdate: 'plugin:jobUpdate',
  /**
   * Main to renderer. Carries nothing. Main sends it once for each back swipe
   * or `browser-backward` app command the window gets.
   */
  navigateBack: 'navigate:back',
} as const;

/**
 * What an open action takes: a repo or worktree path exactly as the scan sent
 * it, or a `WorktreeRef`. For a ref, main resolves the path from its own scan
 * state and checks it with `fs.realpath` before it opens anything.
 */
export type OpenTarget = string | WorktreeRef;

/**
 * The result of an open action. `ENOENT` means the VS Code `code` command is
 * not installed. `UNKNOWN_PATH` means the path is not a repo or worktree from
 * the current or last scan, so main started nothing. `FAILED` means VS Code,
 * Finder or Terminal could not open the path for any other reason, for example
 * because the path is not a folder.
 */
export type OpenResult = { ok: true } | { ok: false; code: 'ENOENT' | 'UNKNOWN_PATH' | 'FAILED' };

/**
 * The result of opening a link from a note. `REFUSED` means the URL is not an
 * http, https or mailto URL, so main opened nothing. `FAILED` means the
 * system could not open it.
 */
export type OpenLinkResult = { ok: true } | { ok: false; code: 'REFUSED' | 'FAILED' };

/** Which list `repo:openHostList` opens: open issues, or open pull (merge) requests. */
export type HostListKind = 'issues' | 'pulls';

/**
 * The result of opening a repo's web page or host list. `STALE` means main
 * opened nothing, because:
 *
 * - the realpath is not in the latest scan;
 * - the repo has no remote, or no scan has read its remote yet;
 * - its remote maps to no https URL;
 * - for `repo:openHostList` only, the remote names no github.com or
 *   gitlab.com repo, which covers other hosts and unsupported path shapes;
 * - the request was malformed, including an unknown `kind`;
 * - or the system could not open the page.
 */
export type OpenRepoPageResult = { ok: true } | { ok: false; error: 'STALE' };

/** Which count's commits to list: `ahead` is in HEAD but not its upstream, `behind` the reverse. */
export type CommitSide = 'ahead' | 'behind';

export const COMMIT_SIDES: readonly CommitSide[] = ['ahead', 'behind'];

/** The most commits one commit list holds (ADR-0010 clause 1). */
export const MAX_LISTED_COMMITS = 100;

/** One commit in a commit list. */
export interface CommitSummary {
  shortHash: string;
  subject: string;
  /** Author name. */
  author: string;
  /** Author date, strict ISO 8601. */
  date: string;
}

/** What the renderer sends to list the commits behind a count. */
export interface CommitsBetweenRequest {
  /** A repo or worktree path exactly as the scan sent it. */
  path: string;
  side: CommitSide;
}

/**
 * At most `MAX_LISTED_COMMITS` commits, newest first. `UNKNOWN_PATH` means the
 * path is missing or is not a repo or worktree from the current or last scan,
 * so main ran no git. `FAILED` means the side is not `ahead` or `behind`, or
 * git failed; `message` says why, for display.
 */
export type CommitsBetweenResult =
  | { ok: true; commits: CommitSummary[] }
  | { ok: false; code: 'UNKNOWN_PATH' | 'FAILED'; message?: string };

/** What the renderer sends to fast-forward one repo. */
export interface FastForwardRequest {
  /** The entry's `id`, which is the repo's realpath. */
  realpath: string;
}

/**
 * On success, `details` holds the repo as git left it. When `ok` is `false`,
 * `message` says why, for the card:
 * - `UNKNOWN_REPO`: not a repo from the current or last scan.
 * - `DISABLED`: the `allowFastForward` setting is off.
 * - `WORK_TREE`: the repo's config puts its work tree in any folder other
 *   than the repo's own, a subfolder included (ADR-0032). `folder` is the
 *   path git printed, as plain text from the hostile repo, for display only.
 * - `NOT_ELIGIBLE`: the branch no longer qualifies (ADR-0009 clause 3).
 * - `FILTERS`: the repo defines its own filter driver (ADR-0009 clause 5).
 * - `CONFIG_KEY`: the repo's config sets a key that a filter from the user's
 *   own config, such as git-lfs, would read (ADR-0016 clause 1).
 * - `WORKTREE`: the request names a worktree, which the app never updates
 *   (ADR-0020 clause 7).
 * - `FAILED`: the repo's folder is gone, a git call failed, or the merge
 *   worked but main could not read the repo again. `message` is git's stderr when it printed one, otherwise
 *   the app's own text.
 * Every code but `FAILED` means main ran no `git merge`.
 */
export type FastForwardResult =
  | { ok: true; details: RepoDetails }
  | { ok: false; code: 'WORK_TREE'; message: string; folder: string }
  | {
      ok: false;
      code:
        | 'UNKNOWN_REPO'
        | 'DISABLED'
        | 'NOT_ELIGIBLE'
        | 'FILTERS'
        | 'CONFIG_KEY'
        | 'WORKTREE'
        | 'FAILED';
      message: string;
    };

/**
 * `{ cancelled: true }` means `cancelWorktreeDetails`, or a newer request for
 * the same worktree, stopped the read. Otherwise, when `ok` is `false`,
 * `message` says why, for the row:
 * - `UNKNOWN_WORKTREE`: the repo id or index names no worktree in main's
 *   scan state.
 * - `UNAVAILABLE`: the worktree is `prunable` or `missing`, as `state` says.
 * - `FAILED`: a git call failed.
 * Main runs no git for the first two codes.
 */
export type WorktreeDetailsResult =
  | { ok: true; details: WorktreeDetails }
  | { ok: false; code: 'UNKNOWN_WORKTREE' | 'FAILED'; message: string }
  | { ok: false; code: 'UNAVAILABLE'; state: Exclude<WorktreeState, 'ok'>; message: string }
  | { cancelled: true };

export type IpcChannel =(typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

/** The API the preload exposes to the renderer as `window.repoDashboard`. */
export interface RepoDashboardApi {
  startScan(): void;
  /** Returns a function that removes the listener. */
  onScanEvent(listener: (event: ScanEvent) => void): () => void;
  /** Returns a function that removes the callback. */
  onHostCounts(callback: (message: HostCountsMessage) => void): () => void;
  getListPrefs(): Promise<ListPrefs>;
  /** Saves the given fields to `settings.json` and resolves to the saved values. */
  updateListPrefs(patch: Partial<ListPrefs>): Promise<ListPrefs>;
  openInVSCode(target: OpenTarget): Promise<OpenResult>;
  revealInFinder(target: OpenTarget): Promise<OpenResult>;
  openTerminal(target: OpenTarget): Promise<OpenResult>;
  /** The roots, ignore patterns and skip list the Settings view edits. */
  getScanSettings(): Promise<ScanSettings>;
  /** Resolves to the new roots, or `null` when the user cancels the picker. */
  addRootViaPicker(): Promise<string[] | null>;
  removeRoot(root: string): Promise<string[]>;
  addIgnorePattern(pattern: string): Promise<ListEditResult>;
  removeIgnorePattern(pattern: string): Promise<string[]>;
  addSkipEntry(entry: string): Promise<ListEditResult>;
  removeSkipEntry(entry: string): Promise<string[]>;
  resetSkipList(): Promise<string[]>;
  getFetchOnRefresh(): Promise<boolean>;
  /** Resolves to the saved value. */
  setFetchOnRefresh(on: boolean): Promise<boolean>;
  getNotes(): Promise<NoteRecord[]>;
  saveNote(request: NoteSaveRequest): Promise<NoteSaveResult>;
  listOrphanedNotes(): Promise<NoteRecord[]>;
  reattachNote(request: NoteReattachRequest): Promise<NoteReattachResult>;
  deleteOrphanedNote(noteId: string): Promise<NoteDeleteResult>;
  /** Opens a link from a note in the user's browser or mail app. */
  openNoteLink(url: string): Promise<OpenLinkResult>;
  /** Lists the commits behind a card's ahead or behind count. Runs git only when called. */
  getCommitsBetween(request: CommitsBetweenRequest): Promise<CommitsBetweenResult>;
  getAllowFastForward(): Promise<boolean>;
  /** Resolves to the saved value. */
  setAllowFastForward(on: boolean): Promise<boolean>;
  getShowHostCounts(): Promise<boolean>;
  /** Resolves to the saved value. */
  setShowHostCounts(on: boolean): Promise<boolean>;
  getTheme(): Promise<Theme>;
  /** Sends `{ theme }` over `settings:update` and resolves to the saved theme. */
  setTheme(theme: Theme): Promise<Theme>;
  /** Fast-forwards one repo's branch to its upstream. Runs git only when called. */
  fastForward(request: FastForwardRequest): Promise<FastForwardResult>;
  /** Reads one listed worktree's details. Runs git only when called. */
  getWorktreeDetails(ref: WorktreeRef): Promise<WorktreeDetailsResult>;
  /** Stops a running `getWorktreeDetails` for the same worktree. */
  cancelWorktreeDetails(ref: WorktreeRef): Promise<void>;
  listGroups(): Promise<GroupList>;
  createGroup(name: string): Promise<GroupChangeResult>;
  renameGroup(id: string, name: string): Promise<GroupResult>;
  /** Deletes the group; its repos become Ungrouped. */
  deleteGroup(id: string): Promise<GroupChangeResult>;
  /** Moves a repo, named by its entry `id`, into a group, or to Ungrouped with `null`. */
  moveRepoToGroup(realpath: string, groupId: string | null): Promise<GroupChangeResult>;
  /** Swaps a group with its neighbour in the section order. */
  moveGroup(id: string, direction: GroupDirection): Promise<MoveGroupResult>;
  /** Moves repos, named by their entry ids, into a group, or to Ungrouped with `null`. */
  moveRepos(realpaths: string[], groupId: string | null): Promise<GroupChangeResult>;
  /** Adds a group at the end of the order with these repos as its members. */
  createGroupWithMembers(name: string, realpaths: string[]): Promise<GroupChangeResult>;
  /** Undoes the newest repo move, new group or deletion, named by its `changeToken`. */
  undoGroupChange(changeToken: string): Promise<UndoGroupChangeResult>;
  /** Saves the folded section keys, each a group id or `UNGROUPED_FOLD_KEY`. */
  setFoldedSections(keys: string[]): Promise<ListEditResult>;
  /** The stored folded section keys, each a group id or `UNGROUPED_FOLD_KEY`. */
  getFoldedSections(): Promise<string[]>;
  /** Opens the web page of a repo, named by its entry `id`, in the default browser. */
  openRepoWebPage(realpath: string): Promise<OpenRepoPageResult>;
  /** Opens a github.com or gitlab.com repo's issue or pull request list in the default browser. */
  openRepoHostList(realpath: string, kind: HostListKind): Promise<OpenRepoPageResult>;
  /** The settings sections of the enabled plugins, with their stored values. */
  getPluginSettingsSections(): Promise<PluginSettingsSection[]>;
  /** Saves one plugin settings value under that plugin's record in `settings.json`. */
  setPluginSettingValue(pluginPath: string, fieldId: string, value: PluginSettingValue): Promise<PluginSettingResult>;
  /**
   * Calls `callback` for each back swipe or `browser-backward` app command
   * that main forwards. Returns a function that removes the callback.
   */
  onNavigateBack(callback: () => void): () => void;
  plugins: PluginsApi;
  jobs: PluginJobsApi;
}

/** The part of `RepoDashboardApi` that `useBackNavigation` uses. */
export type BackNavigationApi = Pick<RepoDashboardApi, 'onNavigateBack'>;

/** The part of `RepoDashboardApi` the worktree rows use. */
export type WorktreeDetailsApi = Pick<RepoDashboardApi, 'getWorktreeDetails' | 'cancelWorktreeDetails'>;

/** The part of `RepoDashboardApi` the Update button uses. */
export type FastForwardApi = Pick<RepoDashboardApi, 'fastForward'>;

/** The part of `RepoDashboardApi` a card's web page link and count buttons use. */
export type RepoPageApi = Pick<RepoDashboardApi, 'openRepoWebPage' | 'openRepoHostList'>;

/** The part of `RepoDashboardApi` the commit list uses. */
export type CommitsApi = Pick<RepoDashboardApi, 'getCommitsBetween'>;

/** The part of `RepoDashboardApi` that reads and saves notes. */
export type NotesApi = Pick<RepoDashboardApi, 'getNotes' | 'saveNote'>;

/** The part of `RepoDashboardApi` that opens links in a note. */
export type NoteLinksApi = Pick<RepoDashboardApi, 'openNoteLink'>;

/** The part of `RepoDashboardApi` that lists and changes repo groups. */
export type GroupsApi = Pick<
  RepoDashboardApi,
  | 'listGroups'
  | 'createGroup'
  | 'renameGroup'
  | 'deleteGroup'
  | 'moveRepoToGroup'
  | 'moveGroup'
  | 'moveRepos'
  | 'createGroupWithMembers'
  | 'undoGroupChange'
>;

/** The part of `RepoDashboardApi` the Orphaned notes view uses. */
export type OrphansApi = Pick<RepoDashboardApi, 'listOrphanedNotes' | 'reattachNote' | 'deleteOrphanedNote'>;

/** The settings that decide what a scan walks (ADR-0003 clause 3). */
export type ScanSettings = Pick<Settings, 'roots' | 'ignorePatterns' | 'skipList'>;

/** The part of `RepoDashboardApi` that opens a folder in another app. */
export type OpenersApi = Pick<RepoDashboardApi, 'openInVSCode' | 'revealInFinder' | 'openTerminal'>;

/** The part of `RepoDashboardApi` the Settings view uses. */
export type SettingsApi = Pick<
  RepoDashboardApi,
  | 'getScanSettings'
  | 'addRootViaPicker'
  | 'removeRoot'
  | 'addIgnorePattern'
  | 'removeIgnorePattern'
  | 'addSkipEntry'
  | 'removeSkipEntry'
  | 'resetSkipList'
  | 'getFetchOnRefresh'
  | 'setFetchOnRefresh'
  | 'getAllowFastForward'
  | 'setAllowFastForward'
  | 'getShowHostCounts'
  | 'setShowHostCounts'
  | 'getTheme'
  | 'setTheme'
  | 'getPluginSettingsSections'
  | 'setPluginSettingValue'
  | 'plugins'
>;
