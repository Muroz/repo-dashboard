import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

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
