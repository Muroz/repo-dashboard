// ADR-0019 clause 7: reduced motion zeroes every duration token in tokens.css.

import { describe, expect, it } from 'vitest';
import { readTokenBlocks } from './helpers/parseTokens';

describe('tokens.css reduced motion', () => {
  const { root, reducedMotion } = readTokenBlocks();
  const durations = [...root.keys()].filter((name) => name.startsWith('--motion-duration-'));

  it('defines duration tokens', () => {
    expect(durations.length).toBeGreaterThan(0);
  });

  it.each(durations)('sets %s to 0ms under prefers-reduced-motion: reduce', (name) => {
    expect(reducedMotion.get(name)).toBe('0ms');
  });

  it('sets nothing else in the reduced-motion block', () => {
    expect([...reducedMotion.keys()].sort()).toEqual([...durations].sort());
  });
});
