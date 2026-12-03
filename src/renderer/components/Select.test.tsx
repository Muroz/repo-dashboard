// @vitest-environment jsdom
// ADR-0045 clauses 4 and 5: the shared dropdown's name, keyboard use and text.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Select } from './Select';

// jsdom does no layout, so it has no `scrollIntoView`, which Radix calls on the
// option it moves focus to.
if (typeof Element.prototype.scrollIntoView !== 'function') Element.prototype.scrollIntoView = () => {};

afterEach(cleanup);

const OPTIONS = [
  { value: 'name', label: 'Name' },
  { value: 'commit', label: 'Last commit' },
  { value: 'changes', label: 'Changes' },
];

const trigger = () => screen.getByRole('combobox', { name: 'Sort' });
const option = (name: string) => screen.getByRole('option', { name });
const focused = () => document.activeElement as HTMLElement;
const press = (key: string) => fireEvent.keyDown(focused(), { key });

/** Opens the list from the focused trigger and waits for focus to reach the chosen option. */
async function open(chosen: string): Promise<void> {
  trigger().focus();
  press('Enter');
  await waitFor(() => expect(focused()).toBe(option(chosen)));
}

function renderSort(props: { disabled?: boolean } = {}) {
  const onChange = vi.fn();
  render(<Select label="Sort" value="name" options={OPTIONS} onChange={onChange} {...props} />);
  return onChange;
}

describe('Select', () => {
  it('names the trigger with its label, which is required', () => {
    renderSort();
    expect(trigger().getAttribute('aria-label')).toBe('Sort');
    // @ts-expect-error A dropdown without a label has no accessible name.
    const unnamed = <Select value="name" options={OPTIONS} onChange={vi.fn()} />;
    expect(unnamed.props).not.toHaveProperty('label');
  });

  it('shows the chosen label and one chevron in the trigger, and the check only on the chosen option', async () => {
    renderSort();
    const glyphs = (element: HTMLElement) =>
      [...element.querySelectorAll('path')].map((path) => path.getAttribute('d'));
    const button = trigger();
    expect(button.textContent).toBe('Name');
    await open('Name');
    expect(glyphs(button)).toEqual(['m6 9 6 6 6-6']);
    expect(screen.getAllByRole('option').map(glyphs)).toEqual([['M20 6 9 17l-5-5'], [], []]);
  });

  it('opens on Enter, and ArrowDown then Enter chooses the next option once', async () => {
    const onChange = renderSort();
    expect(screen.queryByRole('listbox')).toBeNull();
    await open('Name');
    press('ArrowDown');
    await waitFor(() => expect(focused()).toBe(option('Last commit')));
    press('Enter');
    expect(onChange.mock.calls).toEqual([['commit']]);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes on Escape without a change and returns focus to the trigger', async () => {
    const onChange = renderSort();
    await open('Name');
    press('Escape');
    await waitFor(() => expect(focused()).toBe(trigger()));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('moves focus to the option whose label starts with the typed letter', async () => {
    const onChange = renderSort();
    await open('Name');
    press('c');
    await waitFor(() => expect(focused()).toBe(option('Changes')));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not open while disabled', () => {
    renderSort({ disabled: true });
    expect((trigger() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(trigger(), { key: 'Enter' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('shows markup in a label as literal text', async () => {
    const label = '<b>x</b>';
    render(<Select label="Sort" value="x" options={[{ value: 'x', label }]} onChange={vi.fn()} />);
    expect(trigger().textContent).toBe(label);
    await open(label);
    expect(within(screen.getByRole('listbox')).getByText(label).textContent).toBe(label);
    expect(document.querySelector('b')).toBeNull();
  });
});
