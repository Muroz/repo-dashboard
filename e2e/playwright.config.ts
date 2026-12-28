import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import { E2E_HIDDEN_WINDOW } from '../src/main/e2eLog';

// Keeps the launched app's window off the screen and out of the focus. Only an
// app launched with the inherited environment, or with this variable passed
// through in its `env`, starts hidden; `test/unit/e2eLaunchEnv.test.ts` checks
// each launch. `pnpm run test:e2e:headed` sets it to `0` to show the window.
process.env[E2E_HIDDEN_WINDOW] ??= '1';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  // Each test launches its own app, and one times a scan; parallel runs would
  // skew that timing.
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  reporter: 'list',
  // Keep traces and screenshots out of the worktree.
  outputDir: path.join(os.tmpdir(), 'repo-dashboard-e2e-results'),
});
