// The one map from an upstream state to the status tone that colours it
// (ADR-0017 clause 5). R-42 in docs/flow/prd.md requires each card to show its
// branch's upstream state in colour, next to the counts and a text label.
// Each tone has `--color-status-<tone>-fg` and `--color-status-<tone>-bg`
// tokens in both themes of tokens.css.

import type { UpstreamState } from '../repo/upstreamState';

export type Tone = 'success' | 'accent' | 'warning' | 'error' | 'neutral';

/**
 * `none` means the branch has no upstream to compare with, or HEAD is
 * detached. A repo with no remote at all also lands on `none`, but the card
 * shows it on its own row with a "No remote" label, read from the repo's
 * remote URL rather than the upstream. `noRemote` gives that label a tone.
 */
export type UpstreamToneKey = UpstreamState | 'noRemote';

export const UPSTREAM_TONE: Readonly<Record<UpstreamToneKey, Tone>> = {
  upToDate: 'success',
  ahead: 'accent',
  behind: 'warning',
  diverged: 'error',
  none: 'neutral',
  noRemote: 'neutral',
};

export interface ToneColors {
  fg: string;
  bg: string;
}

// Spelled out, not built from the tone name, so a search for a token finds
// its users and test/unit/tokens.references.test.ts can check each one.
export const TONE_COLORS: Readonly<Record<Tone, ToneColors>> = {
  success: { fg: 'var(--color-status-success-fg)', bg: 'var(--color-status-success-bg)' },
  accent: { fg: 'var(--color-status-accent-fg)', bg: 'var(--color-status-accent-bg)' },
  warning: { fg: 'var(--color-status-warning-fg)', bg: 'var(--color-status-warning-bg)' },
  error: { fg: 'var(--color-status-error-fg)', bg: 'var(--color-status-error-bg)' },
  neutral: { fg: 'var(--color-status-neutral-fg)', bg: 'var(--color-status-neutral-bg)' },
};
