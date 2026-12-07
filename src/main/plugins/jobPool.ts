// The only route from the app to the runner's job calls (ADR-0057 clause 2).
// Job calls queue here under their own limit, apart from the git pool in
// `src/main/scan/pool.ts`. A job call never takes a git pool slot, and git or
// plugin launch and Refresh jobs never take a slot here (ADR-0057 clause 3).

import type { PluginRecord } from '../../shared/types';
import { type JobCall, type JobCallContext, type JobCallResult, runJobCall } from './runner';

export type { JobCall, JobCallContext, JobCallResult };

/** The most job calls running at once (ADR-0057 clause 2 allows 2 to 4). */
export const JOB_CALL_LIMIT = 3;

type RunJobCall = (record: PluginRecord, call: JobCall, context: JobCallContext) => Promise<JobCallResult>;

export interface JobPool {
  /**
   * Queues `call` and resolves with its result once it has run. Calls start
   * in the order they were submitted, at most `JOB_CALL_LIMIT` at a time. A
   * call that throws frees its slot like one that returns.
   */
  submitJobCall<C extends JobCall>(record: PluginRecord, call: C, context: JobCallContext): Promise<JobCallResult<C['verb']>>;
}

/**
 * Builds a job pool with its own queue. `run` is `runJobCall` in the app; tests
 * pass a stand-in to watch the queue. The app uses the one pool that
 * `submitJobCall` below shares, so the limit holds across all its callers.
 */
export function createJobPool(run: RunJobCall = runJobCall): JobPool {
  let active = 0;
  const queue: (() => void)[] = [];

  const next = (): void => {
    if (active >= JOB_CALL_LIMIT) return;
    const start = queue.shift();
    if (start === undefined) return;
    active++;
    start();
  };

  return {
    submitJobCall<C extends JobCall>(record: PluginRecord, call: C, context: JobCallContext) {
      // `runJobCall` returns the result type of `call`'s own verb.
      return new Promise<JobCallResult<C['verb']>>((resolve, reject) => {
        queue.push(() => {
          // `Promise.resolve().then` also catches a `run` that throws before it
          // returns a promise.
          Promise.resolve()
            .then(() => run(record, call, context) as Promise<JobCallResult<C['verb']>>)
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

const shared = createJobPool();

/** Queues one job call in the app's job pool. See `JobPool.submitJobCall`. */
export const submitJobCall: JobPool['submitJobCall'] = (record, call, context) => shared.submitJobCall(record, call, context);
