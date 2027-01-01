// The action dialog's Run button, measured in Chromium: its border matches a
// button styled only as a primary control, in both themes.

import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { emulateColorScheme } from '../../../test/layout/emulateTheme';
import { PluginActionButton } from '../plugins/PluginActionButton';
import { controlStyles } from './controlStyles';

afterEach(cleanup);

const BORDER = ['border-top-width', 'border-top-style', 'border-top-color', 'border-radius'] as const;

function border(element: HTMLElement): Record<string, string> {
  const style = getComputedStyle(element);
  return Object.fromEntries(BORDER.map((property) => [property, style.getPropertyValue(property)]));
}

describe.each(['light', 'dark'] as const)('the Run button in the %s theme', (scheme) => {
  beforeAll(() => emulateColorScheme(scheme));
  afterAll(() => emulateColorScheme(''));

  it('has the border of a plain primary button', async () => {
    render(
      <>
        <PluginActionButton
          pluginPath="/plugins/deploy"
          action={{ id: 'ship', label: 'Ship it', confirm: 'Ship the main branch?' }}
          repo="/repos/app"
          runAction={vi.fn()}
          onOpenJob={vi.fn()}
        />
        <button type="button" {...stylex.props(controlStyles.primary, controlStyles.focusRing)}>
          Reference
        </button>
      </>,
    );
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Ship it' })));
    const run = screen.getByRole('button', { name: 'Run' });
    const reference = screen.getByRole('button', { name: 'Reference', hidden: true });
    expect(border(run)).toEqual(border(reference));
  });
});
