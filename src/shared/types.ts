// Types shared by the main process, the preload and the renderer.

export type ProjectType = 'node' | 'rust' | 'python' | 'go';

export type RepoHead =
  | { kind: 'branch'; name: string }
  | { kind: 'detached'; shortHash: string };

export interface WorkingTreeChanges {
  staged: number;
  modified: number;
  untracked: number;
}

/** Counts against the locally known upstream ref. The app never fetches. */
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

export interface WorktreeInfo {
  path: string;
  /** `null` when the worktree has a detached HEAD. */
  branch: string | null;
  prunable: boolean;
  missing: boolean;
}

export interface RepoDetails {
  head: RepoHead;
  changes: WorkingTreeChanges;
  /** `null` when the branch has no upstream or HEAD is detached. */
  upstream: UpstreamStatus | null;
  /** `null` when the repo has no commits yet. */
  lastCommit: LastCommit | null;
  /** Origin, or the first remote by name, with credentials removed. */
  remoteUrl: string | null;
  /** Linked worktrees only; the main working tree is the entry itself. */
  worktrees: WorktreeInfo[];
  projectTypes: ProjectType[];
}

export type RepoStatus = 'loading' | 'loaded' | 'error';

export interface RepoEntry {
  id: string;
  /** Folder name. */
  name: string;
  /** Absolute real path; the scanner dedupes repos by it. */
  path: string;
  /** `path` with the home directory shown as `~`. */
  displayPath: string;
  status: RepoStatus;
  details?: RepoDetails;
  error?: string;
}

/**
 * Events the main process streams to the renderer during a scan. Per
 * ADR-0003, `repoFound` arrives before any git command runs for that repo,
 * and `repoDetails` or `repoError` follows once its git job finishes.
 */
export type ScanEvent =
  | { type: 'scanStarted'; roots: string[] }
  | { type: 'repoFound'; id: string; name: string; path: string; displayPath: string }
  | { type: 'repoDetails'; id: string; details: RepoDetails }
  | { type: 'repoError'; id: string; message: string }
  | { type: 'rootError'; path: string; code: string; message: string }
  | { type: 'scanFinished' };

export const IPC_CHANNELS = {
  /** Renderer to main. Main ignores it while a scan is running (ADR-0003). */
  scanStart: 'scan:start',
  /** Main to renderer. Carries one `ScanEvent`. */
  scanEvent: 'scan:event',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

/** The API the preload exposes to the renderer as `window.repoDashboard`. */
export interface RepoDashboardApi {
  startScan(): void;
  /** Returns a function that removes the listener. */
  onScanEvent(listener: (event: ScanEvent) => void): () => void;
}
