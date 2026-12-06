# Scanning 100 repos

`pnpm run bench:scan` builds the 100-repo fixture from `e2e/fixtures/buildFixtures.ts` in a temporary folder, scans it with `runScan` and real git, and prints where each refresh spent its time (ADR-0051 clause 1). The scan uses the app's default settings from `src/main/persistence/defaultSettings.ts`: Fetch on refresh, host counts and plugins are all off (ADR-0052 clause 3). Every time runs from `scanStarted`, the first event a scan sends to the renderer. Each run reports:

- **Repos found:** distinct repos among the `repoFound` events.
- **First name:** time to the first `repoFound`.
- **Last name (walk):** time to the last `repoFound`, that is, until the scanner has sent every repo's name and path to the renderer.
- **Details end (git):** time to the last `repoDetails` or `repoError`.
- **Scan end:** the later of the last `repoFound` and the last `repoDetails`, that is, until the renderer has every repo's name and every repo's git details.
- **Total:** time to `scanFinished`.
- **Name to details:** per repo, the wait from its `repoFound` to its details, as p50, p95 and max.
- **Event-loop delay:** p99 and max of the main thread's event-loop delay from `scanStarted` to the last `repoFound`.
- **Git calls per repo:** git processes `runGit` started during the run, divided by repos found.
- **Pool size:** how many git detail jobs run at once, set with `--pool <n>` from 4 to 8. It defaults to `DEFAULT_CONCURRENCY` in `src/main/scan/pool.ts`.

The summary prints the median and max of last name and of scan end over all runs.

The script rejects a run that is not a valid measurement, prints why and exits non-zero (ADR-0052 clause 4). A run is invalid when it found fewer repos than `--count`, when any repo ended with a git error instead of details, or when any details arrived after `scanFinished`.

## The scan-end limit

The scanner upgrade, the work that ADR-0051 and ADR-0052 set out to speed up the scan, passes when the max scan end over the 5 runs of `pnpm run bench:scan -- --load 4` is at most 2500 ms (ADR-0052 clause 1).

`--load <n>` keeps `n` busy-loop node processes running during every scan. `--load 4` is the fixed stand-in for the background load of the e2e runs whose 100-repo listing check failed (ADR-0050), so every Before and After figure uses it. A run with `--load 0` is idle and never counts toward the limit (ADR-0052 clause 2); its summary line says so.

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

## Before (scan end, --load 4)

The current scanner, measured on 2026-12-05 on an Apple M2 with 8 cores. Its max scan end of 4606.0 ms is the figure the upgrade must bring to 2500 ms or less.

`pnpm run bench:scan -- --load 4`:

```text
cpu        Apple M2
cores      8
platform   darwin 23.6.0, node v22.23.4
options    --count 100 --runs 5 --load 4 --pool 8
fixture    100 repos built in 10849.4 ms

run 1
  repos found              100
  first name               2.3 ms
  last name (walk)         1369.5 ms
  details end (git)        3329.2 ms
  scan end                 3329.2 ms
  total                    3329.2 ms
  name to details p50      1340.1 ms
  name to details p95      2021.0 ms
  name to details max      2065.3 ms
  event-loop delay p99     66.9 ms
  event-loop delay max     128.0 ms
  git calls per repo       5.00
  pool size                8
run 2
  repos found              100
  first name               14.6 ms
  last name (walk)         1306.8 ms
  details end (git)        3527.6 ms
  scan end                 3527.6 ms
  total                    3527.6 ms
  name to details p50      1214.9 ms
  name to details p95      2132.9 ms
  name to details max      2240.9 ms
  event-loop delay p99     49.5 ms
  event-loop delay max     98.7 ms
  git calls per repo       5.00
  pool size                8
run 3
  repos found              100
  first name               2.3 ms
  last name (walk)         2252.9 ms
  details end (git)        4029.0 ms
  scan end                 4029.0 ms
  total                    4029.1 ms
  name to details p50      1335.1 ms
  name to details p95      1738.6 ms
  name to details max      1788.6 ms
  event-loop delay p99     86.1 ms
  event-loop delay max     129.2 ms
  git calls per repo       5.00
  pool size                8
run 4
  repos found              100
  first name               1.0 ms
  last name (walk)         1568.0 ms
  details end (git)        4379.3 ms
  scan end                 4379.3 ms
  total                    4379.3 ms
  name to details p50      1787.3 ms
  name to details p95      2778.0 ms
  name to details max      2814.2 ms
  event-loop delay p99     99.6 ms
  event-loop delay max     115.3 ms
  git calls per repo       5.00
  pool size                8
run 5
  repos found              100
  first name               1.2 ms
  last name (walk)         1410.5 ms
  details end (git)        4606.0 ms
  scan end                 4606.0 ms
  total                    4606.1 ms
  name to details p50      1966.8 ms
  name to details p95      3220.6 ms
  name to details max      3310.6 ms
  event-loop delay p99     86.2 ms
  event-loop delay max     104.5 ms
  git calls per repo       5.00
  pool size                8

last name over 5 runs: median 1410.5 ms, max 2252.9 ms
scan end over 5 runs: median 4029.0 ms, max 4606.0 ms
```

## After call cuts

The scanner after it stopped running redundant git calls per repo (ADR-0053), measured on 2026-12-06 on an Apple M2 with 8 cores, with the pool size unchanged at 8. The scan now runs no `log -1` for a branch with no commit, and reuses the grouping step's `worktree list` for a linked worktree that stays an entry. That entry's own row in its worktree list takes its summary from the entry's `status` instead of running a second one. A plain repo with commits still needs `status`, `log -1`, `remote -v` and `worktree list`.

`git calls per repo` stays at 5.00 because `buildManyRepos` makes 100 plain repos with commits, none of which the cuts touch. The fifth process is the `rev-parse` that `runGit` runs before each `status` to find the repo's filter drivers (ADR-0006 clause 6). The fixture build took 4056.3 ms compared with 10849.4 ms in the Before run, so the machine was less busy, and this run does not show how much of the drop in scan end this change made.

`pnpm run bench:scan -- --load 4`:

```text
cpu        Apple M2
cores      8
platform   darwin 23.6.0, node v22.23.4
options    --count 100 --runs 5 --load 4 --pool 8
fixture    100 repos built in 4056.3 ms

run 1
  repos found              100
  first name               2.6 ms
  last name (walk)         302.3 ms
  details end (git)        1531.6 ms
  scan end                 1531.6 ms
  total                    1531.6 ms
  name to details p50      609.8 ms
  name to details p95      1159.8 ms
  name to details max      1229.3 ms
  event-loop delay p99     14.1 ms
  event-loop delay max     14.6 ms
  git calls per repo       5.00
  pool size                8
run 2
  repos found              100
  first name               1.3 ms
  last name (walk)         284.6 ms
  details end (git)        1413.1 ms
  scan end                 1413.1 ms
  total                    1413.1 ms
  name to details p50      619.8 ms
  name to details p95      1084.4 ms
  name to details max      1128.6 ms
  event-loop delay p99     17.1 ms
  event-loop delay max     17.9 ms
  git calls per repo       5.00
  pool size                8
run 3
  repos found              100
  first name               0.9 ms
  last name (walk)         135.4 ms
  details end (git)        1353.1 ms
  scan end                 1353.1 ms
  total                    1353.1 ms
  name to details p50      582.6 ms
  name to details p95      1177.7 ms
  name to details max      1217.8 ms
  event-loop delay p99     4.7 ms
  event-loop delay max     7.8 ms
  git calls per repo       5.00
  pool size                8
run 4
  repos found              100
  first name               1.6 ms
  last name (walk)         237.1 ms
  details end (git)        1333.2 ms
  scan end                 1333.2 ms
  total                    1333.2 ms
  name to details p50      552.2 ms
  name to details p95      1035.1 ms
  name to details max      1096.1 ms
  event-loop delay p99     6.8 ms
  event-loop delay max     7.1 ms
  git calls per repo       5.00
  pool size                8
run 5
  repos found              100
  first name               1.1 ms
  last name (walk)         305.7 ms
  details end (git)        1344.3 ms
  scan end                 1344.3 ms
  total                    1344.3 ms
  name to details p50      591.9 ms
  name to details p95      975.0 ms
  name to details max      1038.6 ms
  event-loop delay p99     10.0 ms
  event-loop delay max     11.8 ms
  git calls per repo       5.00
  pool size                8

last name over 5 runs: median 284.6 ms, max 305.7 ms
scan end over 5 runs: median 1353.1 ms, max 1531.6 ms
```

## Pool size

ADR-0054 sets `DEFAULT_CONCURRENCY` in `src/main/scan/pool.ts` to the size from 4 to 8 with the lowest max scan end over loaded runs. Git detail, fetch, worktree status and plugin launch and Refresh jobs all share that one limit. Each row below comes from one `pnpm run bench:scan -- --load 4 --pool <n>` run of 5 scans, measured on 2026-12-06 on an Apple M2 with 8 cores. No run printed an invalid-run reason.

| n | Median scan end | Max scan end | Valid runs |
| --- | --- | --- | --- |
| 4 | 2327.9 ms | 2363.2 ms | 5 of 5 |
| 5 | 1952.6 ms | 2005.4 ms | 5 of 5 |
| 6 | 1577.7 ms | 1658.1 ms | 5 of 5 |
| 7 (chosen) | 1387.2 ms | 1430.6 ms | 5 of 5 |
| 8 | 1395.6 ms | 1448.7 ms | 5 of 5 |

Scan end falls steeply from 4 to 7 and levels off between 7 and 8. Size 7 has the lowest max, but only by 18.1 ms, which is within the spread between runs at one size.

## After

The scanner with `DEFAULT_CONCURRENCY` at 7, measured on 2026-12-06 on an Apple M2 with 8 cores. Its max scan end of 1418.5 ms meets the 2500 ms limit of ADR-0052 clause 1, and no run printed an invalid-run reason.

`pnpm run bench:scan -- --load 4`:

```text
cpu        Apple M2
cores      8
platform   darwin 23.6.0, node v22.23.4
options    --count 100 --runs 5 --load 4 --pool 7
fixture    100 repos built in 3911.3 ms

run 1
  repos found              100
  first name               3.8 ms
  last name (walk)         232.3 ms
  details end (git)        1390.9 ms
  scan end                 1390.9 ms
  total                    1390.9 ms
  name to details p50      652.5 ms
  name to details p95      1099.4 ms
  name to details max      1158.6 ms
  event-loop delay p99     8.1 ms
  event-loop delay max     10.3 ms
  git calls per repo       5.00
  pool size                7
run 2
  repos found              100
  first name               1.1 ms
  last name (walk)         194.6 ms
  details end (git)        1418.2 ms
  scan end                 1418.2 ms
  total                    1418.3 ms
  name to details p50      623.3 ms
  name to details p95      1168.6 ms
  name to details max      1223.6 ms
  event-loop delay p99     6.3 ms
  event-loop delay max     6.7 ms
  git calls per repo       5.00
  pool size                7
run 3
  repos found              100
  first name               0.8 ms
  last name (walk)         179.2 ms
  details end (git)        1418.5 ms
  scan end                 1418.5 ms
  total                    1418.5 ms
  name to details p50      596.5 ms
  name to details p95      1161.3 ms
  name to details max      1239.3 ms
  event-loop delay p99     6.9 ms
  event-loop delay max     8.0 ms
  git calls per repo       5.00
  pool size                7
run 4
  repos found              100
  first name               0.9 ms
  last name (walk)         124.7 ms
  details end (git)        1346.7 ms
  scan end                 1346.7 ms
  total                    1346.8 ms
  name to details p50      612.3 ms
  name to details p95      1155.9 ms
  name to details max      1222.0 ms
  event-loop delay p99     3.6 ms
  event-loop delay max     4.9 ms
  git calls per repo       5.00
  pool size                7
run 5
  repos found              100
  first name               1.1 ms
  last name (walk)         101.4 ms
  details end (git)        1287.5 ms
  scan end                 1287.5 ms
  total                    1287.5 ms
  name to details p50      602.5 ms
  name to details p95      1105.7 ms
  name to details max      1186.1 ms
  event-loop delay p99     3.3 ms
  event-loop delay max     4.5 ms
  git calls per repo       5.00
  pool size                7

last name over 5 runs: median 179.2 ms, max 232.3 ms
scan end over 5 runs: median 1390.9 ms, max 1418.5 ms
```
