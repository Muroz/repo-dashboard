// The Refresh control keeps one size in both states (ADR-0019 clause 4): its
// width comes from `--size-refresh-width`, its label stays "Refresh", and the
// spinner takes the icon's box.

import * as stylex from '@stylexjs/stylex';
import { controlStyles } from './controlStyles';

const spin = stylex.keyframes({
  from: { transform: 'rotate(0deg)' },
  to: { transform: 'rotate(360deg)' },
});

const styles = stylex.create({
  button: {
    alignItems: 'center',
    boxSizing: 'border-box',
    display: 'inline-flex',
    flexShrink: 0,
    gap: 'var(--space-4)',
    justifyContent: 'center',
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-5)',
    whiteSpace: 'nowrap',
    width: 'var(--size-refresh-width)',
  },
  icon: {
    display: 'inline-flex',
    flexShrink: 0,
    height: 'var(--size-icon-sm)',
    width: 'var(--size-icon-sm)',
  },
  spinner: {
    animationDuration: 'calc(var(--motion-duration-slow) * 3)',
    animationIterationCount: 'infinite',
    animationName: spin,
    animationTimingFunction: 'linear',
  },
});

export interface RefreshButtonProps {
  scanning: boolean;
  onRefresh(): void;
  /** The spinner's accessible name while `scanning` is true. */
  busyLabel?: string;
}

export function RefreshButton({ scanning, onRefresh, busyLabel = 'Scanning' }: RefreshButtonProps) {
  return (
    <button
      type="button"
      {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.button)}
      disabled={scanning}
      aria-busy={scanning}
      onClick={() => {
        // A disabled button can still get a click queued before the render
        // that disabled it, so check again here.
        if (!scanning) onRefresh();
      }}
    >
      {scanning ? (
        <span role="progressbar" aria-label={busyLabel} data-testid="refresh-icon" {...stylex.props(styles.icon)}>
          <svg viewBox="0 0 12 12" width="100%" height="100%" fill="none" stroke="currentColor" strokeWidth="2" {...stylex.props(styles.spinner)}>
            <path d="M6 1a5 5 0 1 1-5 5" />
          </svg>
        </span>
      ) : (
        <span aria-hidden="true" data-testid="refresh-icon" {...stylex.props(styles.icon)}>
          <svg viewBox="0 0 12 12" width="100%" height="100%" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M10.5 6a4.5 4.5 0 1 1-1.3-3.2M10.5 1v2.5H8" />
          </svg>
        </span>
      )}
      Refresh
    </button>
  );
}
