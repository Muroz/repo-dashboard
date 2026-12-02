// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemePicker } from './ThemePicker';

afterEach(cleanup);

const radios = () => within(screen.getByRole('radiogroup', { name: 'Theme' })).getAllByRole<HTMLInputElement>('radio');

describe('ThemePicker', () => {
  it('is a radio group named Theme holding native Light, Dark and System radios that share one name', () => {
    render(<ThemePicker value="system" onChange={vi.fn()} />);
    const inputs = radios();
    expect(inputs.map((input) => input.labels?.[0]?.textContent)).toEqual(['Light', 'Dark', 'System']);
    expect(inputs.map((input) => [input.tagName, input.type, input.name])).toEqual([
      ['INPUT', 'radio', 'theme'],
      ['INPUT', 'radio', 'theme'],
      ['INPUT', 'radio', 'theme'],
    ]);
  });

  it.each(['light', 'dark', 'system'] as const)('checks only the %s card when that is the value', (value) => {
    render(<ThemePicker value={value} onChange={vi.fn()} />);
    expect(radios().filter((input) => input.checked).map((input) => input.value)).toEqual([value]);
  });

  it('reports a click with the card’s theme and leaves the checked card to the value', () => {
    const onChange = vi.fn();
    render(<ThemePicker value="light" onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(onChange.mock.calls).toEqual([['dark']]);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Light' }).checked).toBe(true);
  });

  it('gives Light and Dark one swatch of their own theme and System a light half then a dark half', () => {
    render(<ThemePicker value="system" onChange={vi.fn()} />);
    const parts = (name: string) =>
      [...screen.getByRole('radio', { name }).closest('label')!.querySelectorAll('[data-swatch]')].map((swatch) =>
        swatch.getAttribute('data-swatch'),
      );
    expect(parts('Light')).toEqual(['light']);
    expect(parts('Dark')).toEqual(['dark']);
    expect(parts('System')).toEqual(['light', 'dark']);
  });

  it('hides the swatches from screen readers, so each radio is named by its label alone', () => {
    render(<ThemePicker value="system" onChange={vi.fn()} />);
    for (const input of radios()) {
      expect(input.closest('label')!.querySelector('[data-swatch]')!.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });
});
