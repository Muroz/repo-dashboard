// The placeholder every skeleton draws: `rows` small rows, each holding one
// pulsing bar. Its height is the frame's, `rows` times `--row-height-sm`.

import * as stylex from '@stylexjs/stylex';
import { rowStyles, rowsFrame } from '../rowLayout';

const pulse = stylex.keyframes({
  '0%': { opacity: 0.4 },
  '50%': { opacity: 1 },
  '100%': { opacity: 0.4 },
});

const styles = stylex.create({
  bar: {
    animationDuration: 'calc(var(--motion-duration-slow) * 4)',
    animationIterationCount: 'infinite',
    animationName: pulse,
    backgroundColor: 'var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    height: 'var(--space-5)',
    width: '60%',
  },
  short: {
    width: '40%',
  },
});

export interface SkeletonRowsProps {
  rows: number;
  /** The accessible name of the loading status. */
  label: string;
  testId?: string;
}

export function SkeletonRows({ rows, label, testId }: SkeletonRowsProps) {
  return (
    <div role="status" aria-label={label} data-testid={testId} {...stylex.props(rowStyles.stack, rowsFrame(rows))}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} {...stylex.props(rowStyles.row)}>
          <span {...stylex.props(styles.bar, index % 2 === 1 && styles.short)} />
        </div>
      ))}
    </div>
  );
}
