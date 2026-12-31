import type { ReactNode } from 'react';
import './SectionHeading.css';

export interface SectionHeadingProps {
  children: ReactNode;
  /** Lets a section name itself with `aria-labelledby`. */
  id?: string;
}

/** A section title inside a page (ADR-0071 clause 4). */
export function SectionHeading({ children, id }: SectionHeadingProps) {
  return (
    <h2 id={id} className="section-heading">
      {children}
    </h2>
  );
}
