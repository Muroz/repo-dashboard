// Each upstream state paints with the status tokens of its tone (ADR-0017
// clause 5). test/unit/tokens.contrast.test.ts checks the tokens' contrast.

import { describe, expect, it } from 'vitest';
import { UPSTREAM_COLORS, upstreamTone } from './upstreamColors';
import type { UpstreamState } from './upstreamState';

const ref = (token: string) => `var(${token})`;

describe('upstream colours', () => {
  it.each([
    ['none', 'neutral'],
    ['upToDate', 'success'],
    ['ahead', 'accent'],
    ['behind', 'warning'],
    ['diverged', 'error'],
  ] as const satisfies readonly (readonly [UpstreamState, string])[])('%s paints with the %s status tokens', (state, tone) => {
    expect(upstreamTone(state)).toBe(tone);
    expect(UPSTREAM_COLORS[state].bg).toBe(ref(`--color-status-${tone}-bg`));
    expect(UPSTREAM_COLORS[state].fg).toBe(ref(`--color-status-${tone}-fg`));
  });

  it('gives each state its own pill colours', () => {
    const colors = Object.values(UPSTREAM_COLORS);
    expect(new Set(colors.map((c) => c.bg)).size).toBe(colors.length);
    expect(new Set(colors.map((c) => c.fg)).size).toBe(colors.length);
  });

  it('sets a card edge only for behind and diverged, each in its tone', () => {
    const edged = (Object.keys(UPSTREAM_COLORS) as UpstreamState[]).filter((state) => UPSTREAM_COLORS[state].edge !== null);
    expect(edged.sort()).toEqual(['behind', 'diverged']);
    expect(UPSTREAM_COLORS.behind.edge).toBe(ref('--color-status-warning-fg'));
    expect(UPSTREAM_COLORS.diverged.edge).toBe(ref('--color-status-error-fg'));
  });
});
