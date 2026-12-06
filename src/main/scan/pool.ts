// Runs async jobs with a fixed number in flight. ADR-0003 clause 6 caps git
// detail jobs at about 8, so a scan of many repos never starts hundreds of git
// processes at once.

// ADR-0054 clauses 2 and 3: an integer from 4 to 8, set to the size with the
// lowest max scan end in the loaded pool-size runs in `docs/perf/scan-100.md`.
// Git detail, fetch, worktree status and plugin launch and Refresh jobs all
// share this one limit.
export const DEFAULT_CONCURRENCY = 7;

export interface Pool {
  /**
   * Queues `job` and resolves or rejects with its own outcome. A rejection
   * frees the slot like a success does, so one failing job never stalls the
   * queue.
   */
  run<T>(job: () => Promise<T>): Promise<T>;
}

export function createPool(concurrency: number = DEFAULT_CONCURRENCY): Pool {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }
  let active = 0;
  const queue: (() => void)[] = [];

  const next = (): void => {
    if (active >= concurrency) return;
    const start = queue.shift();
    if (start === undefined) return;
    active++;
    start();
  };

  return {
    run(job) {
      return new Promise((resolve, reject) => {
        queue.push(() => {
          // `Promise.resolve().then` also catches a job that throws before it
          // returns a promise.
          Promise.resolve()
            .then(job)
            .then(resolve, reject)
            .finally(() => {
              active--;
              next();
            });
        });
        next();
      });
    },
  };
}
