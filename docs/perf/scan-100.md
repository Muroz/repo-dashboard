# Scanning 100 repos

`pnpm run bench:scan` builds the 100-repo fixture from `e2e/fixtures/buildFixtures.ts` in a temporary folder, scans it with `runScan` and real git, and prints where each refresh spent its time (ADR-0051 clause 1). Each run reports:

- **Last name (walk):** time from `scanStarted` to the last `repoFound`, that is, until every repo name has been sent. This is the time ADR-0051 clause 3 limits to 2000 ms.
- **Details end (git):** time to the last `repoDetails` or `repoError`.
- **Name to details:** per repo, the wait from its `repoFound` to its details, as p50, p95 and max.
- **Event-loop delay:** p99 and max of the main thread's event-loop delay from `scanStarted` to the last `repoFound`.

`--load <n>` keeps `n` busy-loop node processes running during every scan, to stand in for a busy machine. ADR-0051 clause 3 asks for the same background load as the failing e2e runs, and review judges whether a run's load was comparable.

## Baseline

The scanner before the upgrade, measured on 2026-12-05 on an Apple M2 with 8 cores. The upgrade's target is a last name within 2000 ms under comparable load (ADR-0051 clauses 1 and 3).

`pnpm run bench:scan`:

```text
cpu        Apple M2
cores      8
platform   darwin 23.6.0, node v22.23.4
options    --count 100 --runs 5 --load 0
fixture    100 repos built in 10523.0 ms

run 1
  repos found              100
  first name               5.6 ms
  last name (walk)         948.9 ms
  details end (git)        2595.6 ms
  total                    2595.6 ms
  name to details p50      872.1 ms
  name to details p95      1672.8 ms
  name to details max      1717.6 ms
  event-loop delay p99     32.1 ms
  event-loop delay max     107.7 ms
run 2
  repos found              100
  first name               0.9 ms
  last name (walk)         1122.6 ms
  details end (git)        3220.9 ms
  total                    3220.9 ms
  name to details p50      1473.2 ms
  name to details p95      2083.3 ms
  name to details max      2165.2 ms
  event-loop delay p99     56.0 ms
  event-loop delay max     76.5 ms
run 3
  repos found              100
  first name               0.9 ms
  last name (walk)         1427.3 ms
  details end (git)        3722.0 ms
  total                    3722.0 ms
  name to details p50      1281.6 ms
  name to details p95      2262.4 ms
  name to details max      2300.9 ms
  event-loop delay p99     97.0 ms
  event-loop delay max     141.7 ms
run 4
  repos found              100
  first name               19.4 ms
  last name (walk)         1461.1 ms
  details end (git)        4863.2 ms
  total                    4863.2 ms
  name to details p50      1159.6 ms
  name to details p95      3297.3 ms
  name to details max      3402.1 ms
  event-loop delay p99     88.2 ms
  event-loop delay max     148.8 ms
run 5
  repos found              100
  first name               1.2 ms
  last name (walk)         1729.0 ms
  details end (git)        5136.8 ms
  total                    5136.8 ms
  name to details p50      1750.9 ms
  name to details p95      3320.0 ms
  name to details max      3414.4 ms
  event-loop delay p99     93.7 ms
  event-loop delay max     124.2 ms

last name over 5 runs: median 1427.3 ms, max 1729.0 ms
```

`pnpm run bench:scan -- --load 4`:

```text
cpu        Apple M2
cores      8
platform   darwin 23.6.0, node v22.23.4
options    --count 100 --runs 5 --load 4
fixture    100 repos built in 10641.4 ms

run 1
  repos found              100
  first name               57.7 ms
  last name (walk)         2284.5 ms
  details end (git)        5094.7 ms
  total                    5094.7 ms
  name to details p50      1790.6 ms
  name to details p95      2762.3 ms
  name to details max      2952.1 ms
  event-loop delay p99     98.4 ms
  event-loop delay max     174.7 ms
run 2
  repos found              100
  first name               4.8 ms
  last name (walk)         954.8 ms
  details end (git)        5120.9 ms
  total                    5120.9 ms
  name to details p50      2367.5 ms
  name to details p95      4192.7 ms
  name to details max      4252.9 ms
  event-loop delay p99     69.7 ms
  event-loop delay max     119.4 ms
run 3
  repos found              100
  first name               1.9 ms
  last name (walk)         2175.4 ms
  details end (git)        4149.8 ms
  total                    4149.9 ms
  name to details p50      1082.8 ms
  name to details p95      2060.6 ms
  name to details max      2108.9 ms
  event-loop delay p99     64.6 ms
  event-loop delay max     130.2 ms
run 4
  repos found              100
  first name               1.3 ms
  last name (walk)         2453.8 ms
  details end (git)        5059.8 ms
  total                    5059.9 ms
  name to details p50      1506.2 ms
  name to details p95      2446.9 ms
  name to details max      2607.4 ms
  event-loop delay p99     100.3 ms
  event-loop delay max     104.4 ms
run 5
  repos found              100
  first name               4.4 ms
  last name (walk)         1582.1 ms
  details end (git)        4206.1 ms
  total                    4206.2 ms
  name to details p50      1981.5 ms
  name to details p95      2619.4 ms
  name to details max      2729.3 ms
  event-loop delay p99     76.1 ms
  event-loop delay max     115.1 ms

last name over 5 runs: median 2175.4 ms, max 2453.8 ms
```
