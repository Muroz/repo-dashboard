// The only place the upstream-state colours live. Each `fg` on its `bg` has a
// contrast ratio of at least 4.5:1 (WCAG AA for normal text);
// `upstreamColors.test.ts` checks this. Every pill also shows its state as
// text, so no state relies on colour alone.

import * as stylex from '@stylexjs/stylex';
import type { UpstreamState } from './upstreamState';

export interface UpstreamColor {
  bg: string;
  fg: string;
  /** The card's left edge. Set only for states that need the user's attention. */
  edge: string | null;
}

export const UPSTREAM_COLORS: Readonly<Record<UpstreamState, UpstreamColor>> = {
  none: { bg: '#ececec', fg: '#4a4a4a', edge: null },
  upToDate: { bg: '#e3f4e8', fg: '#1d6331', edge: null },
  ahead: { bg: '#e2ecfa', fg: '#1d4b8a', edge: null },
  behind: { bg: '#fdf0d5', fg: '#7a4b00', edge: '#d98e04' },
  diverged: { bg: '#fbe1e1', fg: '#9b1c1c', edge: '#d43c3c' },
};

const styles = stylex.create({
  pill: (bg: string, fg: string) => ({ backgroundColor: bg, color: fg }),
  edge: (color: string) => ({ borderInlineStartColor: color }),
});

export function upstreamPillStyle(state: UpstreamState) {
  const { bg, fg } = UPSTREAM_COLORS[state];
  return styles.pill(bg, fg);
}

/** The edge colour style for `state`, or `null` when the card keeps no edge. */
export function upstreamEdgeStyle(state: UpstreamState) {
  const { edge } = UPSTREAM_COLORS[state];
  return edge === null ? null : styles.edge(edge);
}
