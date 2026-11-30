// The repo and worktree paths the scan reported. The open actions accept only
// these, so the renderer cannot make main start a program on any other path.

import path from 'node:path';
import type { ScanEvent } from '../shared/types';

export interface KnownPaths {
  /** Feed every event the scan emits. */
  observe(event: ScanEvent): void;
  /**
   * True when `p` is absolute and, after `path.resolve`, equals a known path.
   * It never resolves symlinks, so only the spelling the scan sent matches.
   */
  isKnownPath(p: unknown): p is string;
}

function addRepoPaths(set: Set<string>, event: ScanEvent): void {
  if (event.type === 'repoFound') {
    set.add(path.resolve(event.path));
    set.add(path.resolve(event.realpath));
  } else if (event.type === 'repoDetails') {
    for (const worktree of event.details.worktrees) set.add(path.resolve(worktree.path));
  }
}

export function createKnownPaths(): KnownPaths {
  // The renderer keeps the last scan's entries on screen until the next scan
  // finishes (see `reduceScan`), so their paths stay known until then too.
  let finished = new Set<string>();
  let current = new Set<string>();

  return {
    observe(event) {
      if (event.type === 'scanStarted') {
        current = new Set();
      } else if (event.type === 'scanFinished') {
        finished = current;
        current = new Set();
      } else {
        addRepoPaths(current, event);
      }
    },
    isKnownPath(p): p is string {
      // A relative path would resolve against main's working folder, and
      // `code` would read one that starts with `-` as an option.
      if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
      const resolved = path.resolve(p);
      return finished.has(resolved) || current.has(resolved);
    },
  };
}
