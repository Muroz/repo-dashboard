// Times one refresh of the 100-repo fixture through the real scanner and
// prints where it spent its time (ADR-0051 clause 1). Run it with
// `pnpm run bench:scan`; `pnpm test` never runs it (ADR-0051 clause 2).
//
//   --count <n>  repos in the fixture (default 100)
//   --runs <n>   scans of the same fixture (default 5)
//   --load <n>   busy-loop node processes kept running during every scan (default 0)
//
// Trust (ADR-0051 clause 10): this script and the fixture builder are trusted
// code. The fixture repos count as hostile scanned repos, so every git command
// after the build goes through `runScan` and `runGit`. The script never spawns
// git, never reads the user's settings and scans only its own temporary folder.

import cluster, { type Worker } from 'node:cluster';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { buildManyRepos } from '../e2e/fixtures/buildFixtures.ts';
import { DEFAULT_SKIP_LIST } from '../src/main/persistence/defaultSettings.ts';
import { runScan } from '../src/main/scan/orchestrator.ts';
import {
  medianAndMax,
  summarizeScanTimings,
  toTimedScanEvent,
  type ScanTimings,
  type TimedScanEvent,
} from '../src/main/scan/scanTimings.ts';

interface Options {
  count: number;
  runs: number;
  load: number;
}

function parseOptions(argv: string[]): Options {
  // `pnpm run bench:scan -- --load 4` passes the `--` on.
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const { values } = parseArgs({
    args,
    options: {
      count: { type: 'string', default: '100' },
      runs: { type: 'string', default: '5' },
      load: { type: 'string', default: '0' },
    },
  });
  const int = (name: string, text: string, min: number): number => {
    if (!/^\d+$/.test(text) || Number(text) < min) {
      throw new Error(`--${name} must be a whole number of at least ${min}, got ${JSON.stringify(text)}`);
    }
    return Number(text);
  };
  return { count: int('count', values.count, 1), runs: int('runs', values.runs, 1), load: int('load', values.load, 0) };
}

/**
 * Starts `n` node processes that spin forever, to stand in for the background
 * load of a busy machine. `node:cluster` forks `process.execPath` with these
 * `execArgv`, so each child is `node -e 'for(;;){}'` and can run nothing else.
 */
function startLoad(n: number, into: Worker[]): void {
  cluster.setupPrimary({ execArgv: ['-e', 'for(;;){}'], silent: true });
  for (let i = 0; i < n; i++) into.push(cluster.fork());
}

function stopLoad(workers: readonly Worker[]): void {
  for (const worker of workers) worker.process.kill('SIGKILL');
}

interface RunResult extends ScanTimings {
  /** Main-thread event-loop delay from `scanStarted` to the last `repoFound`, or null with no samples. */
  loopDelayP99Ms: number | null;
  loopDelayMaxMs: number | null;
}

async function runOnce(root: string): Promise<RunResult> {
  const histogram = monitorEventLoopDelay({ resolution: 1 });
  const timed: TimedScanEvent[] = [];
  let loopDelayP99Ms: number | null = null;
  let loopDelayMaxMs: number | null = null;
  let scanError: string | null = null;

  try {
    await runScan(
      // A literal request: the user's roots and settings never reach the
      // benchmark. Fetch stays off and no `hostCounts` dep means no counts.
      { roots: [root], skipList: [...DEFAULT_SKIP_LIST], ignorePatterns: [], fetchOnRefresh: false },
      (event) => {
        const at = performance.now();
        const stamped = toTimedScanEvent(event, at);
        if (stamped !== null) timed.push(stamped);
        if (event.type === 'scanStarted') {
          histogram.enable();
          histogram.reset();
        } else if (event.type === 'repoFound') {
          // The histogram reports nanoseconds. Each repoFound overwrites the
          // last, so what remains covers the scan up to the last name.
          loopDelayP99Ms = histogram.count === 0 ? null : histogram.percentile(99) / 1e6;
          loopDelayMaxMs = histogram.count === 0 ? null : histogram.max / 1e6;
        } else if (event.type === 'discoveryFinished') {
          // No repoFound follows this event.
          histogram.disable();
        } else if (event.type === 'scanError') {
          scanError = event.message;
        }
      },
    );
  } finally {
    histogram.disable();
  }
  if (scanError !== null) throw new Error(`The scan failed: ${scanError}`);
  return { ...summarizeScanTimings(timed), loopDelayP99Ms, loopDelayMaxMs };
}

const ms = (value: number | null): string => (value === null ? 'n/a' : `${value.toFixed(1)} ms`);

function printRun(index: number, r: RunResult): void {
  console.log(`run ${index}`);
  console.log(`  repos found              ${r.repoCount}`);
  console.log(`  first name               ${ms(r.firstNameMs)}`);
  console.log(`  last name (walk)         ${ms(r.lastNameMs)}`);
  console.log(`  details end (git)        ${ms(r.detailsEndMs)}`);
  console.log(`  total                    ${ms(r.totalMs)}`);
  console.log(`  name to details p50      ${ms(r.p50Ms)}`);
  console.log(`  name to details p95      ${ms(r.p95Ms)}`);
  console.log(`  name to details max      ${ms(r.maxMs)}`);
  console.log(`  event-loop delay p99     ${ms(r.loopDelayP99Ms)}`);
  console.log(`  event-loop delay max     ${ms(r.loopDelayMaxMs)}`);
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const cpus = os.cpus();
  console.log(`cpu        ${cpus[0]?.model ?? 'unknown'}`);
  console.log(`cores      ${cpus.length}`);
  console.log(`platform   ${os.platform()} ${os.release()}, node ${process.version}`);
  console.log(`options    --count ${options.count} --runs ${options.runs} --load ${options.load}`);

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'bench-scan-'));
  const load: Worker[] = [];
  try {
    const root = path.join(tmp, 'repos');
    // The builder's git config lives outside the scanned root.
    const configDir = path.join(tmp, 'config');
    await mkdir(configDir);
    const buildStart = performance.now();
    buildManyRepos(root, configDir, options.count);
    console.log(`fixture    ${options.count} repos built in ${ms(performance.now() - buildStart)}`);
    console.log('');

    startLoad(options.load, load);
    const lastNames: number[] = [];
    for (let i = 1; i <= options.runs; i++) {
      const result = await runOnce(root);
      printRun(i, result);
      if (result.repoCount !== options.count) {
        console.log(`  warning: expected ${options.count} repos, found ${result.repoCount}`);
      }
      if (result.lastNameMs !== null) lastNames.push(result.lastNameMs);
    }

    const { median, max } = medianAndMax(lastNames);
    console.log('');
    console.log(`last name over ${lastNames.length} runs: median ${ms(median)}, max ${ms(max)}`);
  } finally {
    stopLoad(load);
    await rm(tmp, { recursive: true, force: true });
  }
}

await main();
