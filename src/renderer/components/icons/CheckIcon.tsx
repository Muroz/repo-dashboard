// Path data from Lucide's `check` icon (ISC, see LICENSE.txt).

import * as stylex from '@stylexjs/stylex';
import { glyphStyles } from './glyph';

export function CheckIcon() {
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
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
