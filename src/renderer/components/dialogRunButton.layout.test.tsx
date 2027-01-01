// The action dialog's Run button, measured in Chromium: its border is the same
// on all four sides and matches a page's primary action button, in both themes.

import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { emulateColorScheme } from '../../../test/layout/emulateTheme';
import { PluginActionButton } from '../plugins/PluginActionButton';
import { ACTION_BUTTON_STYLES } from '../plugins/PluginActionRow';
import { controlStyles } from './controlStyles';

afterEach(cleanup);

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const PARTS = ['width', 'style', 'color'] as const;

/** Each side's computed border width, style and colour, keyed by side. */
function border(element: HTMLElement): Record<(typeof SIDES)[number], string[]> {
  const style = getComputedStyle(element);
  return Object.fromEntries(
    SIDES.map((side) => [side, PARTS.map((part) => style.getPropertyValue(`border-${side}-${part}`))]),
  ) as Record<(typeof SIDES)[number], string[]>;
}

describe.each(['light', 'dark'] as const)('the Run button in the %s theme', (scheme) => {
  beforeAll(() => emulateColorScheme(scheme));
  afterAll(() => emulateColorScheme(''));

  it('has one border on all four sides, the same as a primary action button', async () => {
    render(
      <>
        <PluginActionButton
          pluginPath="/plugins/deploy"
          action={{ id: 'ship', label: 'Ship it', confirm: 'Ship the main branch?' }}
          repo="/repos/app"
          runAction={vi.fn()}
          onOpenJob={vi.fn()}
        />
        <button type="button" {...stylex.props(ACTION_BUTTON_STYLES.primary, controlStyles.focusRing)}>
          Reference
        </button>
      </>,
    );
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Ship it' })));
    const run = border(screen.getByRole('button', { name: 'Run' }));
    const reference = border(screen.getByRole('button', { name: 'Reference', hidden: true }));
    for (const side of SIDES) expect(run[side]).toEqual(run.top);
    expect(run).toEqual(reference);
    // A `none` style would also be equal on every side, so check the border draws.
    expect(run.top[1]).toBe('solid');
    expect(run.top[0]).not.toBe('0px');
  });
});
