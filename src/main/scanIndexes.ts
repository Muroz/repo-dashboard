// The open actions trust only `knownPaths` and `notes:save` trusts only
// `scannedRepos`. Both must see every scan event, so they come as a pair with
// one observer, and main cannot wire one and forget the other.

import type { ScanEvent } from '../shared/types';
import { createKnownPaths, type KnownPaths } from './knownPaths';
import { createScannedRepos, type ScannedRepos } from './scannedRepos';

export interface ScanIndexes {
  knownPaths: KnownPaths;
  scannedRepos: ScannedRepos;
  /** Pass as `registerScanIpc`'s `onScanEvent`. */
  onScanEvent(event: ScanEvent): void;
}

export function createScanIndexes(): ScanIndexes {
  const knownPaths = createKnownPaths();
  const scannedRepos = createScannedRepos();
  return {
    knownPaths,
    scannedRepos,
    onScanEvent(event) {
      knownPaths.observe(event);
      scannedRepos.observe(event);
    },
  };
}
