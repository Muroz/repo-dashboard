// The action dialog's Run button, measured in Chromium in both themes: its
// border is the same on all four sides and matches a page's primary action
// button, and while disabled its text reaches 4.5:1 by the e2e contrast
// check's own formula.

import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { MIN_TEXT_CONTRAST, findLowContrast } from '../../../e2e/fixtures/contrast';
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

  it('keeps its text readable while disabled, and still looks disabled', async () => {
    render(
      <>
        <PluginActionButton
          pluginPath="/plugins/deploy"
          action={{ id: 'ship', label: 'Ship it', inputs: [{ id: 'branch', label: 'Branch', type: 'text' }] }}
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
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Branch' }).value).toBe('');
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run' });
    expect(run.disabled).toBe(true);

    // `Infinity` makes the e2e check return the ratio of every text it measures.
    const measured = findLowContrast(Infinity).find((entry) => entry.text === 'Run');
    expect(measured).toBeDefined();
    expect(measured!.ratio).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);

    const style = getComputedStyle(run);
    expect(style.cursor).toBe('not-allowed');
    expect(style.opacity).toBe('1');
    const enabled = getComputedStyle(screen.getByRole('button', { name: 'Reference', hidden: true }));
    expect(style.backgroundColor).not.toBe(enabled.backgroundColor);
    expect(style.color).not.toBe(enabled.color);

    // A hover on the disabled button leaves its colours as they were.
    const before = [style.backgroundColor, style.borderTopColor, style.color];
    await userEvent.hover(run);
    expect(run.matches(':hover')).toBe(true);
    const hovered = getComputedStyle(run);
    expect([hovered.backgroundColor, hovered.borderTopColor, hovered.color]).toEqual(before);
  });
});
