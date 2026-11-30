import { describe, expect, it } from 'vitest';
import { PROJECT_TYPES } from '../../shared/types';
import { PROJECT_TYPE_COLORS } from './projectTypeColors';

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

describe('project type colours', () => {
  it('computes the known WCAG contrast for black on white and for equal colours', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#777777')).toBe(1);
  });

  it.each(PROJECT_TYPES)('%s text has a contrast of at least 4.5:1 on its background', (type) => {
    const { bg, fg } = PROJECT_TYPE_COLORS[type];
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('gives each type its own background and text colour', () => {
    const colors = PROJECT_TYPES.map((type) => PROJECT_TYPE_COLORS[type]);
    expect(new Set(colors.map((c) => c.bg.toLowerCase())).size).toBe(PROJECT_TYPES.length);
    expect(new Set(colors.map((c) => c.fg.toLowerCase())).size).toBe(PROJECT_TYPES.length);
  });
});
