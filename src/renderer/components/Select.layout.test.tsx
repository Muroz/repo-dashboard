// The shared dropdown, measured in Chromium: the trigger matches the app's
// buttons, and the open list is themed, stays in the window and scrolls.

import * as stylex from '@stylexjs/stylex';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { emulateColorScheme } from '../../../test/layout/emulateTheme';
import { controlStyles } from './controlStyles';
import { Select } from './Select';

afterEach(cleanup);

const OPTIONS = ['Alpha', 'Bravo', 'Charlie'].map((label) => ({ value: label, label }));
const LONG = 'x'.repeat(200);

const trigger = () => screen.getByRole('combobox');
const option = (name: string) => screen.getByRole('option', { name });

/** What a CSS declaration computes to on an element in the page's current theme. */
function computed(property: 'background-color' | 'outline-color', value: string): string {
  const probe = document.createElement('div');
  probe.style.setProperty(property, value);
  document.body.append(probe);
  const result = getComputedStyle(probe).getPropertyValue(property);
  probe.remove();
  return result;
}

function renderSelect(options = OPTIONS, value = options[0]!.value, top = 0) {
  render(
    <div style={{ fontFamily: 'var(--font-family-sans)', position: 'absolute', top, width: 200 }}>
      <Select label="Sort" value={value} options={options} onChange={vi.fn()} />
    </div>,
  );
}

/** Opens the list by keyboard. Radix focuses the chosen option once it has placed the list. */
async function open(chosen: string): Promise<HTMLElement> {
  trigger().focus();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(document.activeElement).toBe(option(chosen)));
  return screen.getByRole('listbox');
}

describe('the trigger', () => {
  it('has the height, border, radius and background of a plain shared button', () => {
    renderSelect();
    render(
      <div style={{ fontFamily: 'var(--font-family-sans)' }}>
        <button type="button" {...stylex.props(controlStyles.button)}>
          Alpha
        </button>
      </div>,
    );
    const look = (element: HTMLElement) => {
      const { height, border, borderRadius, backgroundColor } = getComputedStyle(element);
      return { height, border, borderRadius, backgroundColor };
    };
    const button = look(screen.getByRole('button', { name: 'Alpha' }));
    expect(button.border).toMatch(/^1px solid/);
    expect(look(trigger())).toEqual(button);
  });

  it('fills its container and cuts a 200-character label on one line', () => {
    renderSelect([{ value: 'short', label: 'Alpha' }]);
    const { width, height } = trigger().getBoundingClientRect();
    expect(width).toBe(200);
    cleanup();

    renderSelect([{ value: 'long', label: LONG }]);
    const box = trigger().getBoundingClientRect();
    expect([box.width, box.height]).toEqual([width, height]);
    const text = trigger().querySelector<HTMLElement>('span')!;
    expect(text.textContent).toBe(LONG);
    expect(text.title).toBe(LONG);
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth);
    const { textOverflow, whiteSpace, overflowX } = getComputedStyle(text);
    expect({ textOverflow, whiteSpace, overflowX }).toEqual({
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      overflowX: 'hidden',
    });
  });
});

describe('the open list', () => {
  describe.each(['light', 'dark'] as const)('in the %s theme', (scheme) => {
    beforeAll(() => emulateColorScheme(scheme));
    afterAll(() => emulateColorScheme(''));

    it('is a raised surface with a shadow and rounded corners, outside the trigger’s container', async () => {
      renderSelect();
      const container = trigger().parentElement!;
      const list = await open('Alpha');
      expect(container.contains(list)).toBe(false);
      const style = getComputedStyle(list);
      expect(style.backgroundColor).toBe(computed('background-color', 'var(--color-surface-raised)'));
      expect(style.boxShadow).not.toBe('none');
      expect(style.borderRadius).not.toBe('0px');
    });
  });

  it('highlights the option under the pointer, then the one ArrowDown moves to, with the focus ring', async () => {
    renderSelect();
    await open('Alpha');
    const hover = computed('background-color', 'var(--color-control-bg-hover)');
    const highlighted = () =>
      OPTIONS.map(({ label }) => label).filter((label) => getComputedStyle(option(label)).backgroundColor === hover);
    expect(highlighted()).toEqual(['Alpha']);

    await userEvent.hover(option('Bravo'));
    await waitFor(() => expect(highlighted()).toEqual(['Bravo']));

    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(highlighted()).toEqual(['Charlie']));
    const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(option('Charlie'));
    expect({ outlineStyle, outlineWidth, outlineColor }).toEqual({
      outlineStyle: 'solid',
      outlineWidth: getComputedStyle(document.documentElement).getPropertyValue('--focus-ring-width'),
      outlineColor: computed('outline-color', 'var(--focus-ring-color)'),
    });
  });

  describe('in an 800 by 600 window', () => {
    beforeAll(() => page.viewport(800, 600));
    afterAll(() => page.viewport(960, 800));

    const many = Array.from({ length: 60 }, (_, i) => ({ value: `${i}`, label: i === 30 ? LONG : `Option ${i}` }));

    it.each([0, 560])('keeps 60 options inside the window with the trigger at %ipx, and End shows the last', async (top) => {
      renderSelect(many, '0', top);
      const list = await open('Option 0');
      const box = list.getBoundingClientRect();
      expect([box.width, box.height]).toEqual([320, 240]);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
      expect(box.right).toBeLessThanOrEqual(window.innerWidth);
      expect([window.innerWidth, window.innerHeight]).toEqual([800, 600]);

      const long = screen.getByTitle(LONG);
      expect(long.scrollWidth).toBeGreaterThan(long.clientWidth);
      expect(getComputedStyle(long).textOverflow).toBe('ellipsis');
      expect(long.getBoundingClientRect().right).toBeLessThan(box.right);

      const last = option('Option 59');
      expect(last.getBoundingClientRect().top).toBeGreaterThan(box.bottom);
      await userEvent.keyboard('{End}');
      await waitFor(() => expect(document.activeElement).toBe(last));
      const lastBox = last.getBoundingClientRect();
      expect(lastBox.top).toBeGreaterThanOrEqual(box.top);
      expect(lastBox.bottom).toBeLessThanOrEqual(box.bottom);
    });
  });
});
