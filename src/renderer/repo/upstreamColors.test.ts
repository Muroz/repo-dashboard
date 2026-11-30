import { describe, expect, it } from 'vitest';
import { UPSTREAM_COLORS } from './upstreamColors';
import type { UpstreamState } from './upstreamState';

const STATES: UpstreamState[] = ['none', 'upToDate', 'ahead', 'behind', 'diverged'];

/** WCAG 2 relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (match === null) throw new Error(`Not a #rrggbb colour: ${hex}`);
  const [r, g, b] = match.slice(1).map((part) => {
    const channel = parseInt(part, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe('upstream colours', () => {
  it.each(STATES)('%s text has a contrast of at least 4.5:1 on its background', (state) => {
    const { bg, fg } = UPSTREAM_COLORS[state];
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('gives each state its own pill colours', () => {
    const colors = STATES.map((state) => UPSTREAM_COLORS[state]);
    expect(new Set(colors.map((c) => c.bg.toLowerCase())).size).toBe(STATES.length);
    expect(new Set(colors.map((c) => c.fg.toLowerCase())).size).toBe(STATES.length);
  });

  it('sets a card edge only for behind and diverged, in two different colours', () => {
    expect(STATES.filter((state) => UPSTREAM_COLORS[state].edge !== null)).toEqual(['behind', 'diverged']);
    expect(UPSTREAM_COLORS.behind.edge).not.toBe(UPSTREAM_COLORS.diverged.edge);
  });
});
