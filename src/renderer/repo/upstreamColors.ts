// The colours of each upstream state, taken from the status tone that
// `styles/upstreamTone.ts` picks for it (ADR-0017 clause 5). tokens.css sets
// every tone in both themes, and test/unit/tokens.contrast.test.ts checks each
// `fg` on its `bg`. Every pill also shows its state as text, so no state relies
// on colour alone.

import * as stylex from '@stylexjs/stylex';
import { TONE_COLORS, UPSTREAM_TONE, type Tone } from '../styles/upstreamTone';
import type { UpstreamState } from './upstreamState';

export interface UpstreamColor {
  bg: string;
  fg: string;
  /** The card's left edge. Set only for states that need the user's attention. */
  edge: string | null;
}

/** States that draw the card's edge in their tone. The others keep no edge. */
const EDGED: ReadonlySet<UpstreamState> = new Set(['behind', 'diverged']);

function colorFor(state: UpstreamState): UpstreamColor {
  const { bg, fg } = TONE_COLORS[UPSTREAM_TONE[state]];
  return { bg, fg, edge: EDGED.has(state) ? fg : null };
}

export const UPSTREAM_COLORS: Readonly<Record<UpstreamState, UpstreamColor>> = {
  none: colorFor('none'),
  upToDate: colorFor('upToDate'),
  ahead: colorFor('ahead'),
  behind: colorFor('behind'),
  diverged: colorFor('diverged'),
};

/** The tone name for `state`, for a `data-tone` attribute. */
export function upstreamTone(state: UpstreamState): Tone {
  return UPSTREAM_TONE[state];
}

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
