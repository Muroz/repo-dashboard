// Turns a scan's timed events into the phase breakdown that
// `scripts/bench-scan.mts` prints (ADR-0051 clause 1): when names streamed,
// when git details ended and how long each repo waited for its details.

import type { ScanEvent } from '../../shared/types';

export type TimedScanEventType = 'scanStarted' | 'repoFound' | 'repoDetails' | 'repoError' | 'scanFinished';

export interface TimedScanEvent {
  type: TimedScanEventType;
  /** When the event arrived, in ms from any fixed origin such as `performance.now()`. */
  at: number;
  /** The repo's realpath, for `repoFound`, `repoDetails` and `repoError`. */
  realpath?: string;
}

/** Every time is in ms from the first `scanStarted`. */
export interface ScanTimings {
  /** Distinct realpaths among `repoFound` events. */
  repoCount: number;
  /** The first `repoFound`, or null with no repos. */
  firstNameMs: number | null;
  /** The last `repoFound`: the walk and name-streaming phase. Null with no repos. */
  lastNameMs: number | null;
  /** The last `repoDetails` or `repoError`, or null when there is none. */
  detailsEndMs: number | null;
  /** `scanFinished`, or null when it never arrived. */
  totalMs: number | null;
  /**
   * Nearest-rank percentiles and max of each repo's wait from its `repoFound`
   * to its first `repoDetails` or `repoError`. Null when no repo has both.
   */
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

/**
 * Stamps a scan event with `at` for `summarizeScanTimings`, or returns null
 * for an event type the summary doesn't use. A repo's `id` is its realpath.
 */
export function toTimedScanEvent(event: ScanEvent, at: number): TimedScanEvent | null {
  switch (event.type) {
    case 'scanStarted':
    case 'scanFinished':
      return { type: event.type, at };
    case 'repoFound':
      return { type: event.type, at, realpath: event.realpath };
    case 'repoDetails':
    case 'repoError':
      return { type: event.type, at, realpath: event.id };
    default:
      return null;
  }
}

/** The median and max of `values`, or nulls for an empty list. The median of an even count is the mean of the middle two. */
export function medianAndMax(values: readonly number[]): { median: number | null; max: number | null } {
  if (values.length === 0) return { median: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { median, max: sorted[sorted.length - 1]! };
}

function nearestRank(sorted: readonly number[], percent: number): number {
  const rank = Math.max(1, Math.ceil((percent / 100) * sorted.length));
  return sorted[rank - 1]!;
}

/**
 * Summarizes one scan's events. Throws when no `scanStarted` arrived, since
 * every time is measured from it.
 */
export function summarizeScanTimings(events: readonly TimedScanEvent[]): ScanTimings {
  const start = events.find((e) => e.type === 'scanStarted');
  if (start === undefined) throw new Error('summarizeScanTimings: no scanStarted event');
  const since = (at: number): number => at - start.at;

  const foundAt = new Map<string, number>();
  const endedAt = new Map<string, number>();
  let firstNameMs: number | null = null;
  let lastNameMs: number | null = null;
  let detailsEndMs: number | null = null;
  let totalMs: number | null = null;

  for (const event of events) {
    const ms = since(event.at);
    if (event.type === 'repoFound') {
      if (firstNameMs === null || ms < firstNameMs) firstNameMs = ms;
      if (lastNameMs === null || ms > lastNameMs) lastNameMs = ms;
      if (event.realpath !== undefined && !foundAt.has(event.realpath)) foundAt.set(event.realpath, ms);
    } else if (event.type === 'repoDetails' || event.type === 'repoError') {
      if (detailsEndMs === null || ms > detailsEndMs) detailsEndMs = ms;
      if (event.realpath !== undefined && !endedAt.has(event.realpath)) endedAt.set(event.realpath, ms);
    } else if (event.type === 'scanFinished' && totalMs === null) {
      totalMs = ms;
    }
  }

  const gaps: number[] = [];
  for (const [realpath, found] of foundAt) {
    const ended = endedAt.get(realpath);
    if (ended !== undefined) gaps.push(ended - found);
  }
  gaps.sort((a, b) => a - b);
  const hasGaps = gaps.length > 0;

  return {
    repoCount: foundAt.size,
    firstNameMs,
    lastNameMs,
    detailsEndMs,
    totalMs,
    p50Ms: hasGaps ? nearestRank(gaps, 50) : null,
    p95Ms: hasGaps ? nearestRank(gaps, 95) : null,
    maxMs: hasGaps ? gaps[gaps.length - 1]! : null,
  };
}
