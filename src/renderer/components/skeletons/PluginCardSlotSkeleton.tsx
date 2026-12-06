import * as stylex from '@stylexjs/stylex';
import { SkeletonRows } from './SkeletonRows';

const styles = stylex.create({
  // The same token as the loaded slot, so loading reserves the loaded size (ADR-0019 clause 1).
  frame: {
    height: 'var(--plugin-card-slot-height)',
    overflow: 'hidden',
  },
});

/** Stands in for a card's `repo.card` plugin slot until a plugin result arrives. */
export function PluginCardSlotSkeleton() {
  return (
    <div data-testid="plugin-card-slot-skeleton" {...stylex.props(styles.frame)}>
      <SkeletonRows rows={1} label="Loading plugin" />
    </div>
  );
}
