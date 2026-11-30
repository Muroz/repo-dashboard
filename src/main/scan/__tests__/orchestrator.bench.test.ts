// The 3-second listing target (ADR-0005 clause 2) for the walk alone. git is
// mocked and slow, so the test also shows that git work never holds back a
// repoFound event. T-017 checks the same target end to end with real git.

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ScanEvent } from '../../../shared/types';
import { runGit } from '../../git/runGit';
import { runScan } from '../orchestrator';
import { fakeGit } from './fakeGit';

vi.mock('../../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../git/runGit')>()),
  runGit: vi.fn(),
  locateGit: () => '/usr/bin/git',
}));

const REPO_COUNT = 100;
const LIMIT_MS = 3000;

let base: string;

beforeAll(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'scan-bench-')));
  for (let i = 0; i < REPO_COUNT; i++) {
    // Spread the repos over a few levels, as a real code folder would be.
    const repo = path.join(base, `group${i % 10}`, `team${i % 3}`, `repo${i}`);
    await mkdir(path.join(repo, '.git'), { recursive: true });
    await writeFile(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(path.join(repo, 'package.json'), '{}\n');
  }
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

it(`emits repoFound for ${REPO_COUNT} repos within ${LIMIT_MS} ms of scan start`, async () => {
  vi.mocked(runGit).mockImplementation(fakeGit({ delayMs: 50 }));
  const foundAt: number[] = [];
  let detailCount = 0;

  const start = performance.now();
  await runScan({ roots: [base], skipList: [], ignorePatterns: [] }, (event: ScanEvent) => {
    if (event.type === 'repoFound') foundAt.push(performance.now() - start);
    if (event.type === 'repoDetails') detailCount++;
  });

  expect(foundAt).toHaveLength(REPO_COUNT);
  expect(Math.max(...foundAt)).toBeLessThan(LIMIT_MS);
  expect(detailCount).toBe(REPO_COUNT);
}, 30_000);
