// The repos the scan reported, by realpath, with the path and remote a note
// records and the worktree list `git worktree list` gave. The notes and
// worktree handlers read only this, never the renderer's copy, so a note can
// only attach to a repo the scan found, and git only runs in a worktree the
// scan listed.

import path from 'node:path';
import type { ProjectType, ScanEvent, WorktreeInfo } from '../shared/types';

export interface ScannedRepo {
  /** The path through the configured root, as `repoFound` sent it. */
  path: string;
  /** `undefined` until `repoDetails` arrives; `null` when the repo has no remote. */
  remoteUrl: string | null | undefined;
  /** `undefined` until `repoDetails` arrives. */
  worktrees?: readonly WorktreeInfo[] | undefined;
  /** `undefined` until `repoDetails` arrives. */
  projectTypes?: readonly ProjectType[] | undefined;
}

export interface ScannedRepos {
  /** Feed every event the scan emits. */
  observe(event: ScanEvent): void;
  get(realpath: unknown): ScannedRepo | undefined;
  /**
   * The remote URL `get` reports, with credentials stripped. `undefined` when
   * the realpath is in neither the current nor the last finished scan, or no
   * scan has read its remote; `null` when the repo has no remote. A finished
   * scan replaces every remote of the scan before it.
   */
  getLatestRemote(realpath: unknown): string | null | undefined;
  /**
   * True when `p`, after `path.resolve`, is a linked worktree that a repo in
   * the current or last scan lists.
   */
  isListedWorktree(p: string): boolean;
}

export function createScannedRepos(): ScannedRepos {
  // As in `knownPaths.ts`, the last finished scan stays valid until the next
  // one finishes, because the renderer keeps showing its entries until then.
  let finished = new Map<string, ScannedRepo>();
  let current = new Map<string, ScannedRepo>();

  const repos: ScannedRepos = {
    observe(event) {
      switch (event.type) {
        case 'scanStarted':
          current = new Map();
          break;
        case 'scanFinished':
          finished = current;
          current = new Map();
          break;
        case 'repoFound':
          current.set(event.realpath, { path: event.path, remoteUrl: undefined, worktrees: undefined });
          break;
        case 'repoDetails': {
          const repo = current.get(event.id);
          if (repo) {
            repo.remoteUrl = event.details.remoteUrl;
            repo.worktrees = event.details.worktrees.map((worktree) => ({ ...worktree }));
            repo.projectTypes = [...event.details.projectTypes];
          }
          break;
        }
        case 'repoGrouped':
          current.delete(event.id);
          break;
        default:
          break;
      }
    },
    get(realpath) {
      if (typeof realpath !== 'string') return undefined;
      const now = current.get(realpath);
      const before = finished.get(realpath);
      if (now === undefined) return before && { ...before };
      // Mid-scan, the details may not have arrived yet. The renderer still
      // shows the last scan's, so its remote and worktrees stand until then.
      return {
        path: now.path,
        remoteUrl: now.remoteUrl === undefined ? before?.remoteUrl : now.remoteUrl,
        worktrees: now.worktrees ?? before?.worktrees,
        projectTypes: now.projectTypes ?? before?.projectTypes,
      };
    },
    getLatestRemote(realpath) {
      return repos.get(realpath)?.remoteUrl;
    },
    isListedWorktree(p) {
      const target = path.resolve(p);
      return [finished, current].some((repos) =>
        [...repos.values()].some((repo) => repo.worktrees?.some((worktree) => path.resolve(worktree.path) === target)),
      );
    },
  };
  return repos;
}
