// The status tokens behind each plugin tone. Badges and list items use them.
// A `Record` makes a new tone in `BadgeTone` fail the type check until it has
// a pair here, and `test/unit/pluginPrimitives.test.tsx` checks that the keys
// match the badge schema and that tokens.css declares every token named.

import type { BadgeTone } from '../../shared/pluginViews';
import type { ToneColors } from '../styles/upstreamTone';

// Spelled out, not built from the tone name, so a search for a token finds
// its users.
export const PLUGIN_TONE_COLORS: Readonly<Record<BadgeTone, ToneColors>> = {
  neutral: { fg: 'var(--color-status-neutral-fg)', bg: 'var(--color-status-neutral-bg)' },
  accent: { fg: 'var(--color-status-accent-fg)', bg: 'var(--color-status-accent-bg)' },
  success: { fg: 'var(--color-status-success-fg)', bg: 'var(--color-status-success-bg)' },
  warning: { fg: 'var(--color-status-warning-fg)', bg: 'var(--color-status-warning-bg)' },
  error: { fg: 'var(--color-status-error-fg)', bg: 'var(--color-status-error-bg)' },
};

/**
 * The colours for `tone`. Plugin output reaches here unvalidated, so a tone
 * outside the five, including an inherited key such as `toString`, throws.
 * `PluginView` catches the throw and shows an error card for that primitive.
 */
export function toneColors(tone: BadgeTone): ToneColors {
  if (!Object.hasOwn(PLUGIN_TONE_COLORS, tone)) throw new Error('Unknown plugin tone');
  return PLUGIN_TONE_COLORS[tone];
}
