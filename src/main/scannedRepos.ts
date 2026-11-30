// The repos the scan reported, by realpath, with the path and remote a note
// records. The notes handlers read only this, never the renderer's copy, so a
// note can only attach to a repo the scan found.

import type { ScanEvent } from '../shared/types';

export interface ScannedRepo {
  /** The path through the configured root, as `repoFound` sent it. */
  path: string;
  /** `undefined` until `repoDetails` arrives; `null` when the repo has no remote. */
  remoteUrl: string | null | undefined;
}

export interface ScannedRepos {
  /** Feed every event the scan emits. */
  observe(event: ScanEvent): void;
  get(realpath: unknown): ScannedRepo | undefined;
}

export function createScannedRepos(): ScannedRepos {
  // As in `knownPaths.ts`, the last finished scan stays valid until the next
  // one finishes, because the renderer keeps showing its entries until then.
  let finished = new Map<string, ScannedRepo>();
  let current = new Map<string, ScannedRepo>();

  return {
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
          current.set(event.realpath, { path: event.path, remoteUrl: undefined });
          break;
        case 'repoDetails': {
          const repo = current.get(event.id);
          if (repo) repo.remoteUrl = event.details.remoteUrl;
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
      // Mid-scan, the details may not have arrived yet; the last scan's remote
      // is a better guess than none.
      return { path: now.path, remoteUrl: now.remoteUrl === undefined ? before?.remoteUrl : now.remoteUrl };
    },
  };
}
