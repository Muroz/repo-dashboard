import { describe, expect, it } from 'vitest';
import { findLayoutShifts, type Box, type LayoutSample } from '../e2e/layoutShift';

const box = (y: number, height = 100, x = 0, width = 500): Box => ({ x, y, width, height });
const REFRESH = box(10, 30, 900, 96);

function sample(entries: [string, Box][], over: Partial<LayoutSample> = {}): LayoutSample {
  return {
    phase: 'scan',
    busy: true,
    loading: 0,
    refresh: REFRESH,
    entries: entries.map(([name, b]) => ({ name, box: b })),
    ...over,
  };
}

const still = sample([
  ['a', box(0)],
  ['b', box(110)],
]);

describe('findLayoutShifts', () => {
  it('finds nothing when every box stays put', () => {
    expect(findLayoutShifts([still, still, { ...still, phase: 'refresh' }, { ...still, phase: 'refresh' }])).toEqual([]);
  });

  it('ignores a change of at most the tolerance', () => {
    const nudged = sample([
      ['a', box(0.5, 100.5, 0.5, 500.5)],
      ['b', box(110.5)],
    ]);
    expect(findLayoutShifts([still, nudged])).toEqual([]);
  });

  it('takes an entry first seen later as its own reference', () => {
    const appended = sample([
      ['a', box(0)],
      ['b', box(110)],
      ['c', box(220)],
    ]);
    expect(findLayoutShifts([still, appended, appended])).toEqual([]);
  });

  it.each<[string, Box]>([
    ['moves', box(11, 30, 900, 96)],
    ['changes width', box(10, 30, 900, 120)],
    ['moves sideways', box(10, 30, 880, 96)],
    ['changes height', box(10, 40, 900, 96)],
  ])('flags the Refresh control when it %s', (_name, refresh) => {
    expect(findLayoutShifts([still, { ...still, refresh }])).toEqual([
      expect.stringContaining('sample 1 (scan): Refresh moved'),
    ]);
  });

  it.each<[string, [string, Box][], string[]]>([
    ['moves down', [['a', box(0)], ['b', box(130)]], ['b']],
    ['moves sideways', [['a', box(0)], ['b', box(110, 100, 8)]], ['b']],
    ['changes width', [['a', box(0)], ['b', box(110, 100, 0, 480)]], ['b']],
    ['changes height', [['a', box(0, 140)], ['b', box(150)]], ['a', 'b']],
    ['swaps places in a sort', [['b', box(0)], ['a', box(110)]], ['b', 'a']],
    ['is pushed down by a new entry', [['c', box(0)], ['a', box(110)], ['b', box(220)]], ['a', 'b']],
    ['moves up when an entry above goes', [['b', box(0)]], ['b']],
  ])('flags an entry that %s', (_name, entries, moved) => {
    expect(findLayoutShifts([still, sample(entries)])).toEqual(
      moved.map((name) => expect.stringContaining(`sample 1 (scan): ${name} moved`)),
    );
  });

  it.each(['scan', 'refresh'] as const)('flags a move during the %s phase', (phase) => {
    const after = sample([['a', box(0)], ['b', box(130)]], { phase });
    expect(findLayoutShifts([{ ...still, phase }, after])).toEqual([expect.stringContaining(`sample 1 (${phase}): b moved`)]);
  });

  it('flags a move between the scan and the Refresh', () => {
    const after = sample([['a', box(0)], ['b', box(130)]], { phase: 'refresh' });
    expect(findLayoutShifts([still, after])).toEqual([expect.stringContaining('sample 1 (refresh): b moved')]);
  });

  describe('against the first box, not only the previous sample', () => {
    const steps = [0, 0.4, 0.8, 1.2];

    it('flags the Refresh control drifting in steps of at most the tolerance', () => {
      const drift = steps.map((dy) => ({ ...still, refresh: box(10 + dy, 30, 900, 96) }));
      expect(findLayoutShifts(drift)).toEqual([expect.stringContaining('sample 2 (scan): Refresh moved')]);
    });

    it('flags an entry drifting in steps of at most the tolerance', () => {
      const drift = steps.map((dy) =>
        sample([
          ['a', box(0)],
          ['b', box(110 + dy)],
        ]),
      );
      expect(findLayoutShifts(drift)).toEqual([expect.stringContaining('sample 2 (scan): b moved from {"x":0,"y":110,')]);
    });

    it('reports a lasting shift once, not on every later sample', () => {
      const shifted = { ...still, refresh: box(20, 30, 900, 96) };
      expect(findLayoutShifts([still, shifted, shifted, shifted])).toHaveLength(1);
    });
  });
});
