import { describe, expect, it } from 'vitest';
import {
  findHeaderChanges,
  findLayoutShifts,
  findToggleChanges,
  type Box,
  type LayoutSample,
  type ToggleSample,
} from '../e2e/layoutShift';

const box = (y: number, height = 100, x = 0, width = 500): Box => ({ x, y, width, height });
const REFRESH = box(10, 30, 900, 96);
const HEADER = box(0, 48, 0, 960);

function sample(entries: [string, Box][], over: Partial<LayoutSample> = {}): LayoutSample {
  return {
    phase: 'scan',
    busy: true,
    loading: 0,
    typeToggles: 0,
    refresh: REFRESH,
    header: HEADER,
    jobsNav: true,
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

describe('findHeaderChanges', () => {
  it('finds nothing while the header keeps its height and its Jobs entry, even when it moves sideways', () => {
    expect(findHeaderChanges([still, sample([], { header: box(0, 48.5, 4, 900) })])).toEqual([]);
  });

  it('reports a header height change past the tolerance', () => {
    expect(findHeaderChanges([still, still, sample([], { header: box(0, 80, 0, 960) })])).toEqual([
      'sample 2: header height changed from 48 to 80',
    ]);
  });

  it('reports a sample with no Jobs entry, or with no header yet', () => {
    expect(findHeaderChanges([still, sample([], { jobsNav: false })])).toEqual(['sample 1: no header with a Jobs entry']);
    expect(findHeaderChanges([sample([], { header: null }), still])).toEqual(['sample 0: no header with a Jobs entry']);
  });

  it('finds nothing to compare when no sample has a header, and reports that', () => {
    expect(findHeaderChanges([sample([], { header: null })])).toEqual(['sample 0: no header with a Jobs entry']);
  });
});

describe('findToggleChanges', () => {
  const toggles = (...types: string[]): ToggleSample => ({
    busy: true,
    toggles: types.map((type, i) => ({ type, box: box(10, 24, i * 60, 50) })),
  });
  const before = { ...toggles('node', 'rust'), busy: false };

  it('passes when every sample during the scan matches the toggles before it', () => {
    expect(findToggleChanges(before, [toggles('node', 'rust'), toggles('node', 'rust')])).toEqual([]);
    expect(findToggleChanges(before, [])).toEqual([]);
  });

  it.each([
    ['a toggle added', toggles('node', 'rust', 'python'), 'toggles changed from [node,rust] to [node,rust,python]'],
    ['a toggle removed', toggles('node'), 'toggles changed from [node,rust] to [node]'],
    ['toggles reordered', toggles('rust', 'node'), 'toggles changed from [node,rust] to [rust,node]'],
  ])('reports %s', (_name, changed, message) => {
    expect(findToggleChanges(before, [toggles('node', 'rust'), changed])).toEqual([`sample 1: ${message}`]);
  });

  it.each([
    ['moved', { x: 1, y: 10, width: 50, height: 24 }],
    ['resized', { x: 0, y: 10, width: 50, height: 25 }],
  ])('reports a toggle box that %s by more than the tolerance', (_name, moved) => {
    const shifted: ToggleSample = { busy: true, toggles: [{ type: 'node', box: moved }, before.toggles[1]!] };
    expect(findToggleChanges(before, [shifted])).toEqual([`sample 0: node moved to ${JSON.stringify(moved)}`]);
  });

  it('allows a move within the tolerance', () => {
    const nudged: ToggleSample = {
      busy: true,
      toggles: [{ type: 'node', box: { x: 0.4, y: 10, width: 50, height: 24 } }, before.toggles[1]!],
    };
    expect(findToggleChanges(before, [nudged])).toEqual([]);
  });
});
