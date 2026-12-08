// Recovers a waiting job's open decision from the `openDecisions` of a version
// 1 `status` result. After a restart the app knows a waiting job only from its
// `jobs.json` record, and the poller never calls `events` for a waiting job
// (ADR-0057 clauses 7 and 9). Launch, Refresh and page-open `status` calls are
// already allowed, so their results carry the decision instead.
//
// This module reads `jobs.json` through `listJobs` and writes nothing to it.
// It imports no runner or job pool and starts no timer (ADR-0057 clauses 2, 7 and 8). The decision stays
// in the poller's memory and is never written (ADR-0056 clause 3, ADR-0057
// clause 5).

import type { PluginDecision, PluginJobUpdate, PluginRunResult, ProtocolVersion } from '../../shared/types';
import { JOB_ID_RE, type JobKey, type JobStore } from '../persistence/jobStore';

/** Where an applied entry goes. `appIpc.ts` builds the real one. */
export interface OpenDecisionTargets {
  jobStore: Pick<JobStore, 'listJobs'>;
  /**
   * `setOpenDecision` of `JobPoller` in `jobPoller.ts`, spelled out so the scan
   * code that imports this module never reaches the job pool or the runner.
   */
  jobPoller: { setOpenDecision(key: JobKey, decision: PluginDecision): boolean };
  /** Pushes an update on `plugin:jobUpdate`. */
  pushJobUpdate(update: PluginJobUpdate): void;
}

export interface ApplyOpenDecisionsRequest extends OpenDecisionTargets {
  pluginPath: string;
  /** The version the plugin's approved `describe` declared, never the newest one (ADR-0055 clauses 6 and 11). */
  protocolVersion: ProtocolVersion;
  /** The `--repo` realpath the `status` call passed, or `null` when it passed none. */
  repoRealpath: string | null;
  result: PluginRunResult<unknown>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Applies each `openDecisions` entry of a successful version 1 `status` result
 * whose job has a `jobs.json` record with the same plugin path and job id, in
 * state `waiting`, on the same repo as the call (`null` for a call with no
 * repo). For each one it calls `setOpenDecision` and, when the poller holds
 * the decision, pushes one `decision` update. The poller refuses it when a
 * polled `decision` event is already kept for the job. It drops every other entry, and a repeat of a job id in
 * the same result, without a word. Entries are hostile plugin output that the
 * runner has checked against the version 1 schema (ADR-0057 clause 17).
 * Resolves to the number of entries applied.
 */
export async function applyOpenDecisions(request: ApplyOpenDecisionsRequest): Promise<number> {
  const { pluginPath, protocolVersion, repoRealpath, result } = request;
  // A version 0 result is never read, whatever it holds (ADR-0055 clause 7).
  if (protocolVersion !== 1 || !result.ok || !isObject(result.value)) return 0;
  const entries = result.value.openDecisions;
  if (!Array.isArray(entries) || entries.length === 0) return 0;

  // Keyed by plugin path plus job id, never job id alone (ADR-0056 clause 8).
  const waiting = new Set(
    (await request.jobStore.listJobs())
      .filter((record) => record.pluginPath === pluginPath && record.state === 'waiting' && record.repo === repoRealpath)
      .map((record) => record.jobId),
  );

  let applied = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const { jobId, decision } = entry;
    if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId) || seen.has(jobId) || !waiting.has(jobId)) continue;
    if (!isObject(decision) || decision.type !== 'decision') continue;
    seen.add(jobId);
    const key: JobKey = { pluginPath, jobId };
    const open = decision as unknown as PluginDecision;
    if (!request.jobPoller.setOpenDecision(key, open)) continue;
    request.pushJobUpdate({ type: 'decision', key, decision: open });
    applied += 1;
  }
  return applied;
}
