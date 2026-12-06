// Times one refresh of the 100-repo fixture through the real scanner and
// prints where it spent its time (ADR-0051 clause 1, ADR-0052). Run it with
// `pnpm run bench:scan`; `pnpm test` never runs it (ADR-0051 clause 2).
//
//   --count <n>  repos in the fixture (default 100)
//   --runs <n>   scans of the same fixture (default 5)
//   --load <n>   busy-loop node processes kept running during every scan (default 0)
//   --pool <n>   git detail pool size, 4 to 8 (default DEFAULT_CONCURRENCY in pool.ts)
//
// Scan end, the time ADR-0052 clause 1 limits to 2500 ms, runs from
// `scanStarted` until every repo name and every repo's git details have
// arrived. Only a run with `--load` counts toward that limit (clause 2).
//
// Trust (ADR-0051 clause 10, ADR-0052 clause 10): this script and the fixture
// builder are trusted code. The fixture repos count as hostile scanned repos,
// so every git command after the build goes through `runScan` and `runGit`.
// The script never spawns git, never reads the user's settings and scans only
// its own temporary folder.

import cluster, { type Worker } from 'node:cluster';
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { buildManyRepos } from '../e2e/fixtures/buildFixtures.ts';
import { gitCallCount } from '../src/main/git/runGit.ts';
import { defaultSettings } from '../src/main/persistence/defaultSettings.ts';
import { runScan, type ScanRequest } from '../src/main/scan/orchestrator.ts';
import {
  invalidRunReason,
  medianAndMax,
  summarizeScanTimings,
  toTimedScanEvent,
  type ScanTimings,
  type TimedScanEvent,
} from '../src/main/scan/scanTimings.ts';
import { parseBenchOptions, type BenchOptions } from './benchScanOptions.mts';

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
  /** git processes `runGit` started during the scan. */
  gitCalls: number;
  /** Null when the run is a valid measurement (ADR-0052 clause 4). */
  invalidReason: string | null;
}

async function runOnce(request: ScanRequest, options: BenchOptions): Promise<RunResult> {
  const histogram = monitorEventLoopDelay({ resolution: 1 });
  const timed: TimedScanEvent[] = [];
  let loopDelayP99Ms: number | null = null;
  let loopDelayMaxMs: number | null = null;
  let scanError: string | null = null;
  const gitCallsBefore = gitCallCount();

  try {
    await runScan(
      request,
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
      // No `hostCounts` and no `plugins`, so the scan requests no counts and
      // calls no plugin (ADR-0052 clause 3).
      { concurrency: options.pool },
    );
  } finally {
    histogram.disable();
  }
  if (scanError !== null) throw new Error(`The scan failed: ${scanError}`);
  return {
    ...summarizeScanTimings(timed),
    loopDelayP99Ms,
    loopDelayMaxMs,
    gitCalls: gitCallCount() - gitCallsBefore,
    invalidReason: invalidRunReason(timed, options.count),
  };
}

const ms = (value: number | null): string => (value === null ? 'n/a' : `${value.toFixed(1)} ms`);

function printRun(index: number, r: RunResult, pool: number): void {
  const perRepo = r.repoCount === 0 ? 'n/a' : (r.gitCalls / r.repoCount).toFixed(2);
  console.log(`run ${index}`);
  console.log(`  repos found              ${r.repoCount}`);
  console.log(`  first name               ${ms(r.firstNameMs)}`);
  console.log(`  last name (walk)         ${ms(r.lastNameMs)}`);
  console.log(`  details end (git)        ${ms(r.detailsEndMs)}`);
  console.log(`  scan end                 ${ms(r.scanEndMs)}`);
  console.log(`  total                    ${ms(r.totalMs)}`);
  console.log(`  name to details p50      ${ms(r.p50Ms)}`);
  console.log(`  name to details p95      ${ms(r.p95Ms)}`);
  console.log(`  name to details max      ${ms(r.maxMs)}`);
  console.log(`  event-loop delay p99     ${ms(r.loopDelayP99Ms)}`);
  console.log(`  event-loop delay max     ${ms(r.loopDelayMaxMs)}`);
  console.log(`  git calls per repo       ${perRepo}`);
  console.log(`  pool size                ${pool}`);
}

async function main(): Promise<void> {
  let options: BenchOptions;
  try {
    options = parseBenchOptions(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  const cpus = os.cpus();
  console.log(`cpu        ${cpus[0]?.model ?? 'unknown'}`);
  console.log(`cores      ${cpus.length}`);
  console.log(`platform   ${os.platform()} ${os.release()}, node ${process.version}`);
  console.log(
    `options    --count ${options.count} --runs ${options.runs} --load ${options.load} --pool ${options.pool}`,
  );

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'bench-scan-'));
  const load: Worker[] = [];
  // Ctrl-C or a kill would otherwise leave the busy-loop processes spinning.
  const onSignal = (signal: NodeJS.Signals): void => {
    stopLoad(load);
    rmSync(tmp, { recursive: true, force: true });
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const root = path.join(tmp, 'repos');
    // The builder's git config lives outside the scanned root.
    const configDir = path.join(tmp, 'config');
    await mkdir(configDir);
    const buildStart = performance.now();
    buildManyRepos(root, configDir, options.count);
    console.log(`fixture    ${options.count} repos built in ${ms(performance.now() - buildStart)}`);
    console.log('');

    // Default settings only, never the user's: Fetch on refresh stays off
    // (ADR-0052 clause 3). `defaultSettings` takes a home folder only to
    // build its default roots, which the benchmark replaces with the fixture.
    const settings = defaultSettings(tmp);
    const request: ScanRequest = {
      roots: [root],
      skipList: settings.skipList,
      ignorePatterns: settings.ignorePatterns,
      fetchOnRefresh: settings.fetchOnRefresh,
    };

    startLoad(options.load, load);
    const lastNames: number[] = [];
    const scanEnds: number[] = [];
    for (let i = 1; i <= options.runs; i++) {
      const result = await runOnce(request, options);
      printRun(i, result, options.pool);
      if (result.invalidReason !== null) {
        console.error(`run ${i} is not a valid measurement: ${result.invalidReason}`);
        process.exitCode = 1;
        return;
      }
      if (result.lastNameMs !== null) lastNames.push(result.lastNameMs);
      if (result.scanEndMs !== null) scanEnds.push(result.scanEndMs);
    }

    const names = medianAndMax(lastNames);
    const ends = medianAndMax(scanEnds);
    const idle = options.load === 0 ? ' (idle run: does not count toward the 2500 ms limit)' : '';
    console.log('');
    console.log(`last name over ${lastNames.length} runs: median ${ms(names.median)}, max ${ms(names.max)}`);
    console.log(`scan end over ${scanEnds.length} runs: median ${ms(ends.median)}, max ${ms(ends.max)}${idle}`);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    stopLoad(load);
    await rm(tmp, { recursive: true, force: true });
  }
}

await main();
