// Opens the shared `Select` and chooses options in tests, by keyboard events.

import { act, fireEvent, screen } from '@testing-library/react';

// jsdom does no layout, so it has no `scrollIntoView`, which Radix calls on the
// option it moves focus to.
if (typeof Element.prototype.scrollIntoView !== 'function') Element.prototype.scrollIntoView = () => {};

/** Opens the list. Until it closes, Radix hides the rest of the page from role queries. */
export async function openSelect(trigger: HTMLElement): Promise<HTMLElement> {
  await act(async () => void fireEvent.keyDown(trigger, { key: 'Enter' }));
  return screen.getByRole('listbox');
}

/** Chooses an option of the open list, which closes it. */
export async function chooseOpenOption(name: string): Promise<void> {
  await act(async () => void fireEvent.keyDown(screen.getByRole('option', { name }), { key: 'Enter' }));
}

export async function chooseOption(trigger: HTMLElement, name: string): Promise<void> {
  await openSelect(trigger);
  await chooseOpenOption(name);
}
