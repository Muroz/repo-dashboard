// Each type paints with its own badge token pair (ADR-0017 clause 5).
// test/unit/tokens.contrast.test.ts checks the pairs' contrast in both themes.

import { describe, expect, it } from 'vitest';
import { PROJECT_TYPES } from '../../shared/types';
import { PROJECT_TYPE_COLORS } from './projectTypeColors';

const ref = (token: string) => `var(${token})`;

describe('project type colours', () => {
  it.each(PROJECT_TYPES)('%s uses its own badge tokens', (type) => {
    expect(PROJECT_TYPE_COLORS[type]).toEqual({
      bg: ref(`--color-badge-${type}-bg`),
      fg: ref(`--color-badge-${type}-fg`),
    });
  });
});
