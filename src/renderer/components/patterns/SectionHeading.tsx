import type { ReactNode } from 'react';
import './SectionHeading.css';

export interface SectionHeadingProps {
  children: ReactNode;
}

/** A section title inside a page (ADR-0071 clause 4). */
export function SectionHeading({ children }: SectionHeadingProps) {
  return <h2 className="section-heading">{children}</h2>;
}
