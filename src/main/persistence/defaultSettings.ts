// The settings the app uses when `settings.json` is absent or unreadable.
// `settingsStore.ts` reads them from here, so you can change a default
// without touching the load and save logic.

import path from 'node:path';
import type { Settings } from '../../shared/types';

// The scanner skips these folder names at any depth (ADR-0003 clause 3).
// The source-tree convention in `.flows.yaml` skips build output (`dist`,
// `out`, `coverage`) only at a repo root, yet `dist` stays here on purpose:
// task T-003 in `plan/tasks.yaml` (this persistence layer) names this exact
// list in its acceptance criteria. Change that task before you remove `dist`.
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
  };
}
