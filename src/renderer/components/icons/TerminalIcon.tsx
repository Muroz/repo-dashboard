// Path data from Lucide's `square-terminal` icon (ISC, see LICENSE.txt).

import * as stylex from '@stylexjs/stylex';
import { glyphStyles } from './glyph';

export function TerminalIcon() {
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
      <path d="m7 11 2-2-2-2" />
      <path d="M11 13h4" />
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
    </svg>
  );
}
