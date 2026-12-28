// The pill that names how a branch stands against its upstream, coloured by
// the state's status token (ADR-0017 clause 5). The card and the repo page
// both draw this one component, so their labels never differ.

import * as stylex from '@stylexjs/stylex';
import type { RepoDetails } from '../../../shared/types';
import { upstreamPillStyle, upstreamTone } from '../../repo/upstreamColors';
import { upstreamLabel, upstreamState } from '../../repo/upstreamState';
import { badgeStyles } from '../badgeStyles';

export function UpstreamPill({ details }: { details: Pick<RepoDetails, 'head' | 'upstream'> }) {
  const state = upstreamState(details);
  return (
    <span
      data-testid="upstream-pill"
      data-upstream-state={state}
      data-tone={upstreamTone(state)}
      {...stylex.props(badgeStyles.badge, upstreamPillStyle(state))}
    >
      {upstreamLabel(state, details)}
    </span>
  );
}
