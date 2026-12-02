// Each type paints with its own badge token pair (ADR-0017 clause 5).
// test/unit/tokens.contrast.test.ts checks the pairs' contrast in both themes.

import { describe, expect, it } from 'vitest';
import { ALL_PROJECT_TYPES } from '../../shared/types';
import { PROJECT_TYPE_COLORS } from './projectTypeColors';

const ref = (token: string) => `var(${token})`;

describe('project type colours', () => {
  it.each(ALL_PROJECT_TYPES)('%s uses its own badge tokens', (type) => {
    expect(PROJECT_TYPE_COLORS[type]).toEqual({
      bg: ref(`--color-badge-${type}-bg`),
      fg: ref(`--color-badge-${type}-fg`),
    });
  });

  // Spelled out, so a slip in the shared list can't hide a wrong token name.
  it.each([
    ['swift', 'var(--color-badge-swift-fg)', 'var(--color-badge-swift-bg)'],
    ['java', 'var(--color-badge-java-fg)', 'var(--color-badge-java-bg)'],
    ['kotlin', 'var(--color-badge-kotlin-fg)', 'var(--color-badge-kotlin-bg)'],
    ['ruby', 'var(--color-badge-ruby-fg)', 'var(--color-badge-ruby-bg)'],
    ['php', 'var(--color-badge-php-fg)', 'var(--color-badge-php-bg)'],
    ['dotnet', 'var(--color-badge-dotnet-fg)', 'var(--color-badge-dotnet-bg)'],
    ['elixir', 'var(--color-badge-elixir-fg)', 'var(--color-badge-elixir-bg)'],
  ] as const)('%s reads %s on %s', (type, fg, bg) => {
    expect(PROJECT_TYPE_COLORS[type]).toEqual({ fg, bg });
  });

  it('maps every type and nothing else', () => {
    expect(Object.keys(PROJECT_TYPE_COLORS).sort()).toEqual([...ALL_PROJECT_TYPES].sort());
  });
});
