// The settings the app uses when `settings.json` is absent or unreadable.
// `settingsStore.ts` reads them from here, so you can change a default
// without touching the load and save logic.

import path from 'node:path';
import type { Settings } from '../../shared/types';

// The scanner skips these folder names at any depth (ADR-0003 clause 3).
export const DEFAULT_SKIP_LIST: readonly string[] = [
  'node_modules',
  'dist',
  'build',
  'target',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
  'vendor',
];

export function defaultSettings(homeDir: string): Settings {
  return {
    roots: [path.join(homeDir, 'Coding')],
    ignorePatterns: [],
    skipList: [...DEFAULT_SKIP_LIST],
    sort: 'name',
    filter: 'all',
    typeFilter: [],
    // Off until the user turns it on: a fetch contacts the network (ADR-0002 clause 3).
    fetchOnRefresh: false,
    // Off until the user turns it on: an update writes to the repo (ADR-0009 clause 1).
    allowFastForward: false,
    // Off until the user turns it on: counts contact github.com and gitlab.com
    // (ADR-0043 clause 1, ADR-0002 clause 3).
    showHostCounts: false,
    theme: 'system',
    // The user adds each plugin by hand (ADR-0047 clause 1).
    plugins: [],
  };
}
