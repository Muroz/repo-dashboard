// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FETCH_HELP_TITLE } from '../fetchHelpSection';
import { FetchHelpProvider } from './FetchHelpDialog';
import { FetchHelpLink } from './FetchHelpLink';
import { Button, type ButtonProps } from './patterns/Button';

afterEach(cleanup);

/** The class list a lone `Button` of `variant` and `size` renders with. */
function buttonClasses(variant: ButtonProps['variant'], size: ButtonProps['size'] = 'default'): string {
  const { container, unmount } = render(
    <Button variant={variant} size={size}>
      Sample
    </Button>,
  );
  const name = container.querySelector('button')!.className;
  unmount();
  return name;
}

function renderTwoLinks() {
  render(
    <FetchHelpProvider>
      <section aria-label="first">
        <FetchHelpLink />
      </section>
      <section aria-label="second">
        <FetchHelpLink />
      </section>
    </FetchHelpProvider>,
  );
  const [first, second] = screen.getAllByTestId('fetch-help-link') as [HTMLElement, HTMLElement];
  return { first, second };
}

function open(link: HTMLElement) {
  fireEvent.click(link);
  return screen.getByRole('dialog');
}

describe('FetchHelpDialog', () => {
  it('opens the same single dialog from two different links', () => {
    const { first, second } = renderTwoLinks();
    expect(first.tagName).toBe('BUTTON');
    expect(first.textContent).toBe('How to set up git access');
    expect(screen.queryByRole('dialog')).toBeNull();

    const fromFirst = open(first);
    fireEvent.click(within(fromFirst).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    const fromSecond = open(second);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(fromSecond.textContent).toBe(fromFirst.textContent);
  });

  it('renders Close and the link as Button elements, and Close shuts the dialog', () => {
    const secondary = buttonClasses('secondary');
    const quiet = buttonClasses('quiet', 'small');
    const { first } = renderTwoLinks();
    expect(first.className).toBe(quiet);
    const dialog = open(first);
    const close = within(dialog).getByRole('button', { name: 'Close' });
    // The Dialog.Close rendered its Button child, not a button of its own.
    expect(close.tagName).toBe('BUTTON');
    expect(close.className).toBe(secondary);
    expect(within(close).queryAllByRole('button')).toEqual([]);
    fireEvent.click(close);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the help title', () => {
    const { first } = renderTwoLinks();
    const dialog = open(first);
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe(FETCH_HELP_TITLE);
    expect(screen.getByRole('dialog', { name: FETCH_HELP_TITLE })).toBe(dialog);
  });

  it('contains no img and no a element', () => {
    const { first } = renderTwoLinks();
    const dialog = open(first);
    expect(within(dialog).getByTestId('fetch-help-body').childElementCount).toBeGreaterThan(0);
    expect(dialog.querySelectorAll('img, a')).toHaveLength(0);
  });

  it('returns focus to the link that opened it, after Close and after Escape', async () => {
    const { first, second } = renderTwoLinks();
    act(() => first.focus());
    // Focus moves elsewhere before the click, so only the provider can send it back.
    fireEvent.click(second);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(second));

    act(() => second.focus());
    fireEvent.click(first);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(first));
  });
});

describe('FetchHelpLink', () => {
  it('throws, naming FetchHelpProvider, when rendered outside it', () => {
    // React logs the error it rethrows; keep the test output clean.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => render(<FetchHelpLink />)).toThrow(/FetchHelpProvider/);
    } finally {
      consoleError.mockRestore();
    }
  });
});
