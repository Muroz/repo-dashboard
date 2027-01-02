// The shared Button, measured in Chromium. Each size has the box and font of
// the buttons it replaces, each variant has their colours and hover colour,
// a disabled variant shows no hover colour, and every variant's text, enabled
// and disabled, reaches 4.5:1 by the e2e contrast check in both themes.

import * as stylex from '@stylexjs/stylex';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { MIN_TEXT_CONTRAST, findLowContrast } from '../../../../e2e/fixtures/contrast';
import { emulateColorScheme } from '../../../../test/layout/emulateTheme';
import type { OpenersApi } from '../../../shared/types';
import { controlStyles } from '../controlStyles';
import { OpenActions, OpenersProvider } from '../OpenActions';
import { Button, type ButtonProps } from './Button';

afterEach(cleanup);

const VARIANTS = ['primary', 'secondary', 'quiet'] as const satisfies readonly ButtonProps['variant'][];

const BOX = [
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'height',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'border-top-width',
  'border-radius',
] as const;
const COLOURS = ['background-color', 'border-top-color', 'color'] as const;

const pick = (element: Element, properties: readonly string[]) => {
  const style = getComputedStyle(element);
  return Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
};

/** What a colour declaration computes to in the page's current theme. */
function computed(value: string): string {
  const probe = document.createElement('div');
  probe.style.setProperty('background-color', value);
  document.body.append(probe);
  const result = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return result;
}

/** A surface like the app's, so a quiet button's inherited colour is the page text. */
function Surface({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        // So no button stretches to the height of the row.
        alignItems: 'flex-start',
        backgroundColor: 'var(--color-surface)',
        color: 'var(--color-text)',
        display: 'flex',
        fontFamily: 'var(--font-family-sans)',
        gap: 'var(--space-item)',
      }}
    >
      {children}
    </div>
  );
}

const openers = {
  openInVSCode: vi.fn(async () => ({ ok: true }) as const),
  revealInFinder: vi.fn(async () => ({ ok: true }) as const),
  openTerminal: vi.fn(async () => ({ ok: true }) as const),
} satisfies OpenersApi;

describe('the default size', () => {
  it('has the padding, height and font of a toolbar button', () => {
    render(
      <Surface>
        <button type="button" {...stylex.props(controlStyles.button, controlStyles.focusRing)}>
          Today
        </button>
        <Button variant="secondary">Today</Button>
      </Surface>,
    );
    const [today, button] = screen.getAllByRole('button', { name: 'Today' });
    expect(pick(button!, BOX)).toEqual(pick(today!, BOX));
    expect(pick(button!, ['padding-top', 'padding-left'])).toEqual({ 'padding-top': '2px', 'padding-left': '8px' });
  });
});

describe('the small size', () => {
  it("has the padding, height and font of a worktree row's Open button", () => {
    // A worktree row renders exactly this `OpenActions`.
    render(
      <OpenersProvider value={openers}>
        <Surface>
          <OpenActions target={{ repoId: '/repos/app', index: 1 }} label="worktree app" size="sm" />
          <Button variant="primary" size="small">
            Open
          </Button>
        </Surface>
      </OpenersProvider>,
    );
    const today = screen.getByRole('button', { name: 'Open worktree app in VS Code' });
    const button = screen.getByRole('button', { name: 'Open' });
    expect(pick(button, BOX)).toEqual(pick(today, BOX));
    expect(pick(button, [...COLOURS])).toEqual(pick(today, [...COLOURS]));
  });
});

describe.each(['light', 'dark'] as const)('in the %s theme', (scheme) => {
  beforeAll(() => emulateColorScheme(scheme));
  afterAll(() => emulateColorScheme(''));

  const today = {
    primary: [controlStyles.button, controlStyles.primary, controlStyles.focusRing],
    secondary: [controlStyles.button, controlStyles.focusRing],
    quiet: [controlStyles.quiet, controlStyles.focusRing],
  } as const;
  const hover = {
    primary: 'var(--color-accent-hover)',
    secondary: 'var(--color-control-bg-hover)',
    quiet: 'var(--color-surface-hover)',
  } as const;

  it.each(VARIANTS)('the %s variant has the colours of the button style it replaces', (variant) => {
    render(
      <Surface>
        <button type="button" {...stylex.props(...today[variant])}>
          Today
        </button>
        <Button variant={variant}>Now</Button>
      </Surface>,
    );
    const button = screen.getByRole('button', { name: 'Now' });
    expect(pick(button, [...COLOURS])).toEqual(pick(screen.getByRole('button', { name: 'Today' }), [...COLOURS]));
  });

  it.each(VARIANTS)('the %s variant takes its hover background from its --color-*-hover token', async (variant) => {
    render(
      <Surface>
        <Button variant={variant}>Hover me</Button>
      </Surface>,
    );
    const button = screen.getByRole('button', { name: 'Hover me' });
    const expected = computed(hover[variant]);
    await userEvent.hover(button);
    await waitFor(() => expect(getComputedStyle(button).backgroundColor).toBe(expected));
    // Moving off shows the colour came from `:hover`, and leaves no later test hovered.
    await userEvent.unhover(button);
    await waitFor(() => expect(getComputedStyle(button).backgroundColor).not.toBe(expected));
  });

  // Disabled, the primary turns grey through its own tokens, and the others
  // keep their resting colours and fade through `opacity`.
  const disabled = {
    primary: {
      background: 'var(--color-button-primary-disabled-bg)',
      border: 'var(--color-button-primary-disabled-bg)',
      text: 'var(--color-button-primary-disabled-fg)',
      opacity: '1',
    },
    secondary: { background: 'var(--color-control-bg)', border: 'var(--color-control-border)', text: 'var(--color-control-text)', opacity: '0.6' },
    quiet: { background: 'var(--color-transparent)', border: 'var(--color-transparent)', text: 'var(--color-text)', opacity: '0.6' },
  } as const;

  it.each(VARIANTS)('the %s variant keeps its disabled colours, hovered or not', async (variant) => {
    render(
      <Surface>
        <Button variant={variant} disabled>
          Off
        </Button>
      </Surface>,
    );
    const button = screen.getByRole('button', { name: 'Off' });
    const resting = pick(button, [...COLOURS, 'opacity']);
    expect(resting).toEqual({
      'background-color': computed(disabled[variant].background),
      'border-top-color': computed(disabled[variant].border),
      color: computed(disabled[variant].text),
      opacity: disabled[variant].opacity,
    });
    await userEvent.hover(button);
    await waitFor(() => expect(button.matches(':hover')).toBe(true));
    // A hover colour would start a transition or, with no duration, show at once.
    expect(button.getAnimations()).toEqual([]);
    expect(pick(button, [...COLOURS, 'opacity'])).toEqual(resting);
    await userEvent.unhover(button);
  });

  it('keeps every variant and size readable, enabled and disabled', () => {
    const cases = VARIANTS.flatMap((variant) =>
      (['default', 'small'] as const).flatMap((size) => [
        { variant, size, disabled: false, text: `${variant} ${size}` },
        { variant, size, disabled: true, text: `${variant} ${size} disabled` },
      ]),
    );
    render(
      <Surface>
        {cases.map(({ variant, size, disabled: off, text }) => (
          <Button key={text} variant={variant} size={size} disabled={off}>
            {text}
          </Button>
        ))}
      </Surface>,
    );
    // `Infinity` makes the e2e check return the ratio of every text it measures.
    const measured = findLowContrast(Infinity);
    expect(measured.map((entry) => entry.text).sort()).toEqual(cases.map((entry) => entry.text).sort());
    expect(measured.filter((entry) => entry.ratio < MIN_TEXT_CONTRAST)).toEqual([]);
  });
});
