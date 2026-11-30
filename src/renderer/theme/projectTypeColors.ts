// One colour pair per project type. The card badges and the type filter
// toggles both read it, so a type looks the same in both places. Each `fg` on
// its `bg` has a contrast ratio of at least 4.5:1 (WCAG AA for normal text);
// `projectTypeColors.test.ts` checks this.

import * as stylex from '@stylexjs/stylex';
import type { ProjectType } from '../../shared/types';

export interface TypeColor {
  bg: string;
  fg: string;
}

export const PROJECT_TYPE_COLORS: Readonly<Record<ProjectType, TypeColor>> = {
  node: { bg: '#e3f4e8', fg: '#1d6331' },
  rust: { bg: '#fbe8df', fg: '#8f3510' },
  python: { bg: '#e2ecfa', fg: '#1d4b8a' },
  go: { bg: '#ddf3f6', fg: '#0b5a68' },
};

export const PROJECT_TYPE_LABELS: Readonly<Record<ProjectType, string>> = {
  node: 'Node',
  rust: 'Rust',
  python: 'Python',
  go: 'Go',
};

const styles = stylex.create({
  colors: (bg: string, fg: string) => ({ backgroundColor: bg, color: fg }),
});

/** The StyleX style that paints an element in `type`'s colours. */
export function typeColorStyle(type: ProjectType) {
  const { bg, fg } = PROJECT_TYPE_COLORS[type];
  return styles.colors(bg, fg);
}
