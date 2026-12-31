import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

// Sized by the heading ramp (ADR-0070 clause 3).
const styles = stylex.create({
  heading: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-section-heading)',
    fontWeight: 'var(--font-weight-section-heading)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    // A plugin may send a long title with no spaces.
    overflowWrap: 'anywhere',
  },
});

export interface SectionHeadingProps {
  children: ReactNode;
  /** Lets a section name itself with `aria-labelledby`. */
  id?: string;
}

/** A section title inside a page (ADR-0071 clause 4). */
export function SectionHeading({ children, id }: SectionHeadingProps) {
  return (
    <h2 id={id} data-testid="section-heading" {...stylex.props(styles.heading)}>
      {children}
    </h2>
  );
}
