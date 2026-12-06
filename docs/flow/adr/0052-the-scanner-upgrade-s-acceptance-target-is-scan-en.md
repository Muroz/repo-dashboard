# ADR-0052: The scanner upgrade's acceptance target is scan end of the 100-repo fixture within 2.5 seconds on a loaded bench:scan run with default settings, and the walk is left as it is

Date: 2026-12-05
Applies to: src/main/scan/**, scripts/bench-scan.mts, docs/perf/**

## Status
Accepted

## Relations
- Amends [ADR-0051](0051-the-scanner-upgrade-is-measured-first-by-a-committ.md) clauses 1, 3, 4
- Related to [ADR-0050](0050-the-100-repo-listing-e2e-check-fails-only-above-4-.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)
- Related to [ADR-0053](0053-per-repo-git-work-is-cut-only-by-merging-or-droppi.md)
- Related to [ADR-0054](0054-the-git-detail-pool-size-is-one-constant-from-4-to.md)

## Context
R-118 supersedes R-115. R-115 set a 2-second target for listing repo names, and ADR-0051 clause 3 records that target. The benchmark in docs/perf/scan-100.md shows the walk is not the slow part. The last repo name arrives at 949 ms, but git details finish at 2,596 ms. The 3-second misses under e2e background load come from the git-details phase, where spawning git dominates. That is the ADR-0005 clause 3 trigger.

Feedback item 1 and the owner's answers 1 to 4 decide four things:
- the target becomes the whole refresh, up to scan end;
- it assumes default settings;
- it is gated on the existing `pnpm bench:scan --load` mode, not an idle run;
- the e2e limits of ADR-0050 stay as they are.

Feedback item 2 and R-119 say the walk needs no tuning. Without this decision, a contributor could keep optimising the walk against a target that no longer exists. They could also measure on an idle machine, pass with Fetch on refresh or plugins in the mix, or tighten the e2e thresholds as a side effect.

## Decision
1. The upgrade's acceptance limit is 2500 ms. The time runs from the start of the scan to scan end. Scan end means all 100 fixture repos have reached the renderer by name and path, and every repo's git details have been delivered. This replaces the 2000 ms names-listed limit of ADR-0051 clause 3, and R-115 no longer applies.
2. The limit is judged only on a `pnpm bench:scan --load` run. In that run, `scripts/bench-scan.mts` reproduces the e2e background load while it times one refresh through `src/main/scan/orchestrator.ts`. An idle `bench:scan` run never counts as meeting the limit.
3. The benchmark runs with default settings only: `fetchOnRefresh` off, `showHostCounts` off and no plugin enabled. `scripts/bench-scan.mts` takes these settings from `src/main/persistence/defaultSettings.ts` and never overrides them (enforced by a case added to `test/benchScan.test.ts`, which parses the imports of `scripts/bench-scan.mts` and asserts that it imports `defaultSettings.ts`).
4. A run is not a valid measurement if any of these hold: fewer than 100 repos were found, any fixture repo ended with a git error instead of details, or any detail arrived after scan end. In any of these cases `scripts/bench-scan.mts` prints the reason and exits non-zero.
5. The benchmark still prints the walk and name-streaming phase separately from the git-details phase, as ADR-0051 clause 1 says. It also prints the per-repo git call count and the pool size used.
6. The upgrade task records its loaded `bench:scan --load` output, before and after the change, in `docs/perf/scan-100.md`. Review accepts the upgrade only when the after run is at or under 2500 ms.
7. The upgrade makes no change to `src/main/scan/walker.ts` or `src/main/scan/ignorePatterns.ts`. ADR-0051 clause 4's walk tuning (concurrent `fs.readdir`, fewer `stat` calls, cheaper ignore matching) is not part of this upgrade.
8. The e2e limits stay as ADR-0050 sets them: `LIST_TARGET_MS = 3000` and `LIST_FAIL_MS = 4000` in `e2e/clickAndTimeScan.ts`. The 2500 ms limit is never added to any e2e test or to `e2e/clickAndTimeScan.ts` (enforced by `test/clickAndTimeScan.test.ts`).
9. The benchmark is still never run by the `test` or `test:e2e` scripts (enforced by `test/benchScan.test.ts`, as ADR-0051 clause 2 says).
10. Trust: the background load that `--load` produces is app code in `scripts/bench-scan.mts`. It runs only work that the script itself defines and never reads or writes a user's real roots. The fixture repos built by `e2e/fixtures/buildFixtures.ts` stay hostile scanned repos. All git in the run goes through `runGit`, as ADR-0051 clause 10 says.

## Consequences
Easier: the target now measures what users wait for, the full refresh. The upgrade work goes to the phase the benchmark blames, and the loaded run makes results comparable with the e2e failures.

Harder: the target says nothing about Fetch on refresh, host counts or plugins, so those slow paths can regress unmeasured. The benchmark result depends on how faithfully `--load` reproduces CI load. Name-listing speed is now guarded only by R-6 and the e2e check of ADR-0050.
