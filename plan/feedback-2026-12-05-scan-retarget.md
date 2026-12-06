# Feedback, 2026-12-05

From feedback-2026-12-05-scan-retarget.md: each item and what answers it.

| Feedback | Answered by |
|---|---|
| Retarget the scanner upgrade: amend ADR-0051 clause 3 so the target is the whole refresh, scan end within 2.5 seconds under the same background load, measured by `bench:scan`. (The benchmark shows the walk is not the slow part: last repo name at 949 ms, git details finish at 2,596 ms. The 3-second misses come from the git-details phase under load, where spawning git dominates, the ADR-0005 clause 3 trigger.) | R-118, T-116, T-119 |
| Rewrite T-115 to cut the git work per repo, through fewer git calls per repo and the detail pool's size, without breaking the read-only git rules (ADR-0001) or showing stale data (ADR-0005 clause 7). The walk needs no tuning. | R-119, R-120, T-115, T-117, T-118, T-119 |
