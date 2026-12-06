# ADR-0051: The scanner upgrade is measured first by a committed benchmark, must list 100 repo names within 2 seconds, and stays inside ADR-0003's design unless a further ADR amends it

Date: 2026-12-05
Applies to: src/main/scan/**, scripts/bench-scan.mts

## Status
Accepted

## Relations
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md)
- Related to [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md)
- Related to [ADR-0050](0050-the-100-repo-listing-e2e-check-fails-only-above-4-.md)
- Amended by [ADR-0052](0052-the-scanner-upgrade-s-acceptance-target-is-scan-en.md) clauses 1, 3, 4
- Related to [ADR-0054](0054-the-git-detail-pool-size-is-one-constant-from-4-to.md)

## Context
Feedback 1 says the ADR-0005 trigger has been hit, so the scanner upgrade is now due. The owner chose these answers:
- Measure first, with a committed, repeatable benchmark that pnpm test does not run (R-114).
- The acceptance limit is names and paths listed within 2 s on the 100-repo fixture, under the same background load as the failing runs. Only the walk and name streaming are timed, not git details (R-115).
- The ADR-0003 design (main-process fs.readdir walk, names before git, pool of about 8) may change only if the benchmark shows that the walk or main-thread contention is the cost, and only under a new ADR amending ADR-0003 (R-116).

The upgrade must also keep:
- the read-only git rules (R-19, ADR-0001, ADR-0006);
- the placeholder and no-movement rules (R-22, ADR-0019, ADR-0022);
- the layout rules (R-54).

Without a decision, a contributor could take any of these shortcuts:
- optimise by guesswork;
- move the walk to a worker thread with no record;
- start git before names stream;
- time git details against the 2 s limit;
- put the benchmark in `pnpm test` and slow down every run.

## Decision
1. The scanner upgrade task creates `scripts/bench-scan.mts` and adds it to `package.json` as `bench:scan`. The script builds the 100-repo fixture with `e2e/fixtures/buildFixtures.ts` and runs one refresh through `src/main/scan/orchestrator.ts`. It times the walk and name-streaming phase separately from the git details phase, and prints a breakdown of where the refresh spent its time.
2. The benchmark is never run by the `test` or `test:e2e` scripts, and no vitest file imports it (enforced by a case the upgrade task adds in `test/benchScan.test.ts`, which reads `package.json` and asserts that neither script names `bench:scan` or `bench-scan`).
3. The upgrade's acceptance limit is 2000 ms. The time runs from the start of the scan until the names and paths of all 100 fixture repos have reached the renderer, under the same background load as the failing e2e runs. The benchmark profiles git details, fetch and host counts, but they are not part of this time. Review judges whether the load was comparable.
4. The upgrade is first done within ADR-0003 as amended by ADR-0007. Allowed tuning includes concurrent `fs.readdir` calls, fewer `stat` calls, cheaper ignore matching in `src/main/scan/ignorePatterns.ts`, and a pool size in `src/main/scan/pool.ts` that stays within ADR-0003 clause 6. The walk still never follows a symlink below the root and still dedupes by realpath (enforced by `test/main/scan/walker.test.ts`).
5. Each repo's name and path still reach the renderer before any git command runs for that repo, as ADR-0003 clause 5 says (enforced by `src/main/scan/__tests__/orchestrator.test.ts`).
6. Moving the walk off the main thread, starting git details before the walk ends, or any other change to an ADR-0003 clause needs two things. The first is benchmark output showing that the walk or main-thread contention is the cost. The second is a new ADR that amends those ADR-0003 clauses and quotes that output, merged with or before the code. Until such an ADR exists, no file under `src/main/scan/` imports `node:worker_threads` or `worker_threads` (enforced by a parsed-import rule the upgrade task adds to `scripts/check-git-boundaries.mts`, run as `pnpm run lint:git`).
7. The ADR that amends ADR-0003 under clause 6 is the only change that may lift the `worker_threads` import rule.
8. Every git command the scanner runs, in the benchmark or the app, still goes through `runGit` in `src/main/git/runGit.ts`, with only allowlisted read-only shapes and every ADR-0006 option (enforced by `test/git-allowlist.test.ts` and `test/run-git.test.ts`).
9. Skeletons and list entries don't move during the upgraded scan or a refresh, as ADR-0019 and ADR-0022 require. This holds when names or details arrive in a different order or faster than before (enforced by `e2e/layoutShift.spec.ts`).
10. Trust: the benchmark runs the system git on repos that `e2e/fixtures/buildFixtures.ts` builds in a temporary folder. The script and the fixture builder are trusted app code. The fixture repos are still treated as hostile scanned repos. The benchmark runs git only through the scanner's `runGit` path and never spawns git itself. It never points at a user's real roots.

## Consequences
Easier: the optimisation targets the measured cost, and anyone can rerun the breakdown after a later scanner change. The 2 s limit gives the upgrade a clear done condition. The read-only, placeholder and layout guarantees stay in force throughout.

Harder: the benchmark isn't in the gate, so it can go stale unless someone runs it. A worker-thread or overlapping-git design needs evidence and an extra ADR before any code. Judging "the same background load" stays manual.
