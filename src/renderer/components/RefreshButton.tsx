import * as stylex from '@stylexjs/stylex';

const spin = stylex.keyframes({
  from: { transform: 'rotate(0deg)' },
  to: { transform: 'rotate(360deg)' },
});

const styles = stylex.create({
  button: {
    alignItems: 'center',
    display: 'inline-flex',
    font: 'inherit',
    gap: 8,
    paddingBlock: 6,
    paddingInline: 12,
  },
  spinner: {
    animationDuration: '0.8s',
    animationIterationCount: 'infinite',
    animationName: spin,
    animationTimingFunction: 'linear',
    borderColor: 'currentColor',
    borderRadius: '50%',
    borderStyle: 'solid',
    borderTopColor: 'transparent',
    borderWidth: 2,
    display: 'inline-block',
    height: 12,
    width: 12,
  },
});

export interface RefreshButtonProps {
  scanning: boolean;
  onRefresh(): void;
}

export function RefreshButton({ scanning, onRefresh }: RefreshButtonProps) {
  return (
    <button
      type="button"
      {...stylex.props(styles.button)}
      disabled={scanning}
      aria-busy={scanning}
      onClick={() => {
        // A disabled button can still get a click queued before the render
        // that disabled it, so check again here.
        if (!scanning) onRefresh();
      }}
    >
      {scanning && <span role="progressbar" aria-label="Scanning" {...stylex.props(styles.spinner)} />}
      Refresh
    </button>
  );
}
