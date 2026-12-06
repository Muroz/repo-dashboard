import { describe, expect, it } from 'vitest';
import type { ScanEvent } from '../../../shared/types';
import { medianAndMax, summarizeScanTimings, toTimedScanEvent, type TimedScanEvent } from '../scanTimings';

const found = (realpath: string, at: number): TimedScanEvent => ({ type: 'repoFound', at, realpath });
const details = (realpath: string, at: number): TimedScanEvent => ({ type: 'repoDetails', at, realpath });
const failed = (realpath: string, at: number): TimedScanEvent => ({ type: 'repoError', at, realpath });

describe('summarizeScanTimings', () => {
  it('measures names, details and gaps from scanStarted', () => {
    const events: TimedScanEvent[] = [
      { type: 'scanStarted', at: 1000 },
      found('/r/a', 1010),
      found('/r/b', 1020),
      details('/r/b', 1030),
      // A second repoFound for the same realpath is not a new repo, and the
      // gap still runs from the first one.
      found('/r/b', 1040),
      found('/r/c', 1050),
      details('/r/a', 1100),
      details('/r/c', 1200),
      { type: 'scanFinished', at: 1250 },
    ];
    // Gaps: b 10, a 90, c 150.
    expect(summarizeScanTimings(events)).toEqual({
      repoCount: 3,
      firstNameMs: 10,
      lastNameMs: 50,
      detailsEndMs: 200,
      totalMs: 250,
      p50Ms: 90,
      p95Ms: 150,
      maxMs: 150,
    });
  });

  it('counts a repo that ends in repoError toward detailsEndMs and the gaps', () => {
    const events: TimedScanEvent[] = [
      { type: 'scanStarted', at: 0 },
      found('/r/a', 5),
      found('/r/broken', 8),
      details('/r/a', 25),
      failed('/r/broken', 400),
      { type: 'scanFinished', at: 410 },
    ];
    // Gaps: a 20, broken 392.
    expect(summarizeScanTimings(events)).toEqual({
      repoCount: 2,
      firstNameMs: 5,
      lastNameMs: 8,
      detailsEndMs: 400,
      totalMs: 410,
      p50Ms: 20,
      p95Ms: 392,
      maxMs: 392,
    });
  });

  it('gives repoCount 0 and null name, details and gap fields for an empty scan', () => {
    const events: TimedScanEvent[] = [
      { type: 'scanStarted', at: 5 },
      { type: 'scanFinished', at: 12 },
    ];
    expect(summarizeScanTimings(events)).toEqual({
      repoCount: 0,
      firstNameMs: null,
      lastNameMs: null,
      detailsEndMs: null,
      totalMs: 7,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
    });
  });

  it('uses nearest-rank percentiles, so p95 of 20 gaps is the 19th', () => {
    const events: TimedScanEvent[] = [{ type: 'scanStarted', at: 0 }];
    for (let i = 1; i <= 20; i++) {
      events.push(found(`/r/${i}`, 0), details(`/r/${i}`, i));
    }
    events.push({ type: 'scanFinished', at: 30 });
    expect(summarizeScanTimings(events)).toMatchObject({ repoCount: 20, p50Ms: 10, p95Ms: 19, maxMs: 20 });
  });

  it('leaves totalMs null when scanFinished never arrived, and gaps null for repos with no details', () => {
    const events: TimedScanEvent[] = [{ type: 'scanStarted', at: 100 }, found('/r/a', 130)];
    expect(summarizeScanTimings(events)).toEqual({
      repoCount: 1,
      firstNameMs: 30,
      lastNameMs: 30,
      detailsEndMs: null,
      totalMs: null,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
    });
  });

  it('measures from the first scanStarted', () => {
    const events: TimedScanEvent[] = [
      found('/r/early', 50),
      { type: 'scanStarted', at: 100 },
      { type: 'scanStarted', at: 150 },
      found('/r/a', 160),
      details('/r/a', 170),
      { type: 'scanFinished', at: 200 },
    ];
    expect(summarizeScanTimings(events)).toMatchObject({ firstNameMs: -50, lastNameMs: 60, totalMs: 100 });
  });

  it('throws without scanStarted', () => {
    expect(() => summarizeScanTimings([found('/r/a', 1)])).toThrow(/no scanStarted/);
  });
});

describe('toTimedScanEvent', () => {
  it('keys repo events by realpath, not by the path through the root', () => {
    const repoFound: ScanEvent = {
      type: 'repoFound',
      id: '/real/a',
      name: 'a',
      path: '/link/a',
      realpath: '/real/a',
      displayPath: '/link/a',
      maybeWorktree: false,
    };
    expect(toTimedScanEvent(repoFound, 3)).toEqual({ type: 'repoFound', at: 3, realpath: '/real/a' });
    expect(toTimedScanEvent({ type: 'repoError', id: '/real/a', message: 'x' }, 4)).toEqual({
      type: 'repoError',
      at: 4,
      realpath: '/real/a',
    });
    const repoDetails = { type: 'repoDetails', scanId: 1, id: '/real/a', details: {} } as unknown as ScanEvent;
    expect(toTimedScanEvent(repoDetails, 5)).toEqual({ type: 'repoDetails', at: 5, realpath: '/real/a' });
  });

  it('keeps scanStarted and scanFinished and drops the events the summary does not use', () => {
    expect(toTimedScanEvent({ type: 'scanStarted', roots: ['/r'] }, 1)).toEqual({ type: 'scanStarted', at: 1 });
    expect(toTimedScanEvent({ type: 'scanFinished' }, 2)).toEqual({ type: 'scanFinished', at: 2 });
    expect(toTimedScanEvent({ type: 'discoveryFinished' }, 2)).toBeNull();
    expect(toTimedScanEvent({ type: 'repoGrouped', id: '/a', mainId: '/b' }, 2)).toBeNull();
  });

  it('feeds summarizeScanTimings', () => {
    const scan: [ScanEvent, number][] = [
      [{ type: 'scanStarted', roots: ['/r'] }, 0],
      [{ type: 'repoFound', id: '/r/a', name: 'a', path: '/r/a', realpath: '/r/a', displayPath: '/r/a', maybeWorktree: false }, 2],
      [{ type: 'discoveryFinished' }, 3],
      [{ type: 'repoError', id: '/r/a', message: 'x' }, 9],
      [{ type: 'scanFinished' }, 10],
    ];
    const timed = scan.flatMap(([event, at]) => toTimedScanEvent(event, at) ?? []);
    expect(summarizeScanTimings(timed)).toMatchObject({ repoCount: 1, lastNameMs: 2, detailsEndMs: 9, maxMs: 7, totalMs: 10 });
  });
});

describe('medianAndMax', () => {
  it.each([
    [[], null, null],
    [[7], 7, 7],
    [[30, 10, 20], 20, 30],
    [[40, 10, 30, 20], 25, 40],
  ])('gives %j a median of %s and a max of %s', (values, median, max) => {
    expect(medianAndMax(values)).toEqual({ median, max });
  });
});
