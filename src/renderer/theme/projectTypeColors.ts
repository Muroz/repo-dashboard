// One token pair per project type (ADR-0017 clause 5). The card badges and the
// type filter toggles both read it, so a type looks the same in both places.
// tokens.css sets each pair in both themes, and
// test/unit/tokens.contrast.test.ts checks each `fg` on its `bg` reaches 4.5:1.

import * as stylex from '@stylexjs/stylex';
import type { ProjectType } from '../../shared/types';

export interface TypeColor {
  bg: string;
  fg: string;
}

export const PROJECT_TYPE_COLORS: Readonly<Record<ProjectType, TypeColor>> = {
  node: { bg: 'var(--color-badge-node-bg)', fg: 'var(--color-badge-node-fg)' },
  rust: { bg: 'var(--color-badge-rust-bg)', fg: 'var(--color-badge-rust-fg)' },
  python: { bg: 'var(--color-badge-python-bg)', fg: 'var(--color-badge-python-fg)' },
  go: { bg: 'var(--color-badge-go-bg)', fg: 'var(--color-badge-go-fg)' },
  swift: { bg: 'var(--color-badge-swift-bg)', fg: 'var(--color-badge-swift-fg)' },
  java: { bg: 'var(--color-badge-java-bg)', fg: 'var(--color-badge-java-fg)' },
  kotlin: { bg: 'var(--color-badge-kotlin-bg)', fg: 'var(--color-badge-kotlin-fg)' },
  ruby: { bg: 'var(--color-badge-ruby-bg)', fg: 'var(--color-badge-ruby-fg)' },
  php: { bg: 'var(--color-badge-php-bg)', fg: 'var(--color-badge-php-fg)' },
  dotnet: { bg: 'var(--color-badge-dotnet-bg)', fg: 'var(--color-badge-dotnet-fg)' },
  elixir: { bg: 'var(--color-badge-elixir-bg)', fg: 'var(--color-badge-elixir-fg)' },
};

const styles = stylex.create({
  colors: (bg: string, fg: string) => ({ backgroundColor: bg, color: fg }),
});

/** The StyleX style that paints an element in `type`'s colours. */
export function typeColorStyle(type: ProjectType) {
  const { bg, fg } = PROJECT_TYPE_COLORS[type];
  return styles.colors(bg, fg);
}
