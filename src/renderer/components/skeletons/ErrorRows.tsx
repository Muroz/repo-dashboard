// An error result in the space its skeleton reserved (ADR-0019 clause 3). The
// message wraps one line per row and is cut at the frame's last row; `title`
// holds the whole message.

import * as stylex from '@stylexjs/stylex';
import { rowsFrame } from '../rowLayout';

const styles = stylex.create({
  message: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--row-height-sm)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
});

export interface ErrorRowsProps {
  rows: number;
  message: string;
  testId?: string;
  /** Set for a result the user asked for, so a screen reader announces it. */
  alert?: boolean;
}

export function ErrorRows({ rows, message, testId, alert = false }: ErrorRowsProps) {
  return (
    <div data-testid={testId} title={message} {...stylex.props(rowsFrame(rows))}>
      <p role={alert ? 'alert' : undefined} {...stylex.props(styles.message)}>
        {message}
      </p>
    </div>
  );
}
