# Scan target, measured, 2026-12-05

From T-114's benchmark baseline in docs/perf/scan-100.md.

## Feedback

- The benchmark shows the walk is not the slow part: on an idle Apple M2 the last repo name arrives at 949 ms, while git details finish at 2,596 ms. The e2e check times Refresh until the scan ends, which is after every repo's git details, so the 3-second misses come from the git-details phase under load, where spawning git dominates (the ADR-0005 clause 3 trigger). Retarget the scanner upgrade: amend ADR-0051 clause 3 so the target is the whole refresh, scan end within 2.5 seconds under the same background load, measured by `bench:scan`, and rewrite T-115 to cut the git work per repo, through fewer git calls per repo and the detail pool's size, without breaking the read-only git rules (ADR-0001) or showing stale data (ADR-0005 clause 7). The walk needs no tuning.
