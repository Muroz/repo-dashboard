// Path data from Lucide's `chevron-right` icon (ISC, see LICENSE.txt).

import * as stylex from '@stylexjs/stylex';
import { glyphStyles } from './glyph';

export function ChevronRightIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      {...stylex.props(glyphStyles.glyph)}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
