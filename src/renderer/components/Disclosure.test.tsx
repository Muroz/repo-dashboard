// @vitest-environment jsdom

import * as stylex from '@stylexjs/stylex';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Disclosure } from './Disclosure';
import { Button } from './patterns/Button';

afterEach(cleanup);

const probe = stylex.create({
  extra: {
    order: 2,
  },
});

const classesOf = (target: { className?: string | undefined }) =>
  (target.className ?? '').split(' ').filter(Boolean);

const trigger = () => screen.getByRole('button', { name: 'Details' });
const region = () => screen.getByTestId('region');

describe('Disclosure', () => {
  it('renders the region directly after the trigger, which points at it with aria-controls', () => {
    render(
      <Disclosure label="Details" regionTestId="region">
        <p>Body</p>
      </Disclosure>,
    );
    expect(trigger().getAttribute('type')).toBe('button');
    expect(trigger().nextElementSibling).toBe(region());
    expect(region().id).not.toBe('');
    expect(trigger().getAttribute('aria-controls')).toBe(region().id);
  });

  it('switches aria-expanded between false and true on each click', () => {
    render(
      <Disclosure label="Details" regionTestId="region">
        <p>Body</p>
      </Disclosure>,
    );
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the region mounted, inert and unmarked while closed', () => {
    render(
      <Disclosure label="Details" regionTestId="region">
        <p>Body</p>
      </Disclosure>,
    );
    expect(region().textContent).toBe('Body');
    expect(region().hasAttribute('inert')).toBe(true);
    expect(region().hasAttribute('data-open')).toBe(false);

    fireEvent.click(trigger());
    expect(region().hasAttribute('inert')).toBe(false);
    expect(region().hasAttribute('data-open')).toBe(true);
    // The open style is a class change, which the height transition animates.
    const openClass = region().className;
    fireEvent.click(trigger());
    expect(region().className).not.toBe(openClass);
  });

  it('starts open with defaultOpen', () => {
    render(
      <Disclosure label="Details" regionTestId="region" defaultOpen>
        <p>Body</p>
      </Disclosure>,
    );
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(region().hasAttribute('inert')).toBe(false);
  });

  it('reports each toggle when uncontrolled', () => {
    const onToggle = vi.fn();
    render(
      <Disclosure label="Details" onToggle={onToggle}>
        <p>Body</p>
      </Disclosure>,
    );
    fireEvent.click(trigger());
    fireEvent.click(trigger());
    expect(onToggle.mock.calls).toEqual([[true], [false]]);
  });

  it('follows the open prop when controlled, and asks the parent to change it', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <Disclosure label="Details" open={false} onToggle={onToggle}>
        <p>Body</p>
      </Disclosure>,
    );
    fireEvent.click(trigger());
    expect(onToggle).toHaveBeenCalledWith(true);
    // The parent did not change `open`, so the state stays.
    expect(trigger().getAttribute('aria-expanded')).toBe('false');

    rerender(
      <Disclosure label="Details" open onToggle={onToggle}>
        <p>Body</p>
      </Disclosure>,
    );
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
  });

  it('opens and closes through a parent that holds the state', () => {
    function Parent() {
      const [open, setOpen] = useState(false);
      return (
        <Disclosure label="Details" open={open} onToggle={setOpen} regionTestId="region">
          <p>Body</p>
        </Disclosure>
      );
    }
    render(<Parent />);
    fireEvent.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it('passes the accessible name, title, disabled state and test id to the trigger', () => {
    render(
      <Disclosure label="Open" ariaLabel="Details" title="More about it" disabled triggerTestId="trigger">
        <p>Body</p>
      </Disclosure>,
    );
    expect(screen.getByTestId('trigger')).toBe(trigger());
    expect(trigger().textContent).toBe('Open');
    expect(trigger().title).toBe('More about it');
    expect((trigger() as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps its trigger a native toggle button with its own classes, not a Button', () => {
    const variants = (['primary', 'secondary', 'quiet'] as const).map((variant) => {
      const { container, unmount } = render(<Button variant={variant}>Sample</Button>);
      const name = container.querySelector('button')!.className;
      unmount();
      return name;
    });
    const extra = classesOf(stylex.props(probe.extra));
    render(
      <Disclosure label="Details" triggerStyle={probe.extra}>
        <p>Body</p>
      </Disclosure>,
    );
    expect(trigger().tagName).toBe('BUTTON');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    const own = classesOf(trigger());
    expect(own.length).toBeGreaterThan(extra.length);
    for (const name of extra) expect(own).toContain(name);
    for (const name of variants) expect(trigger().className).not.toBe(name);
  });

  it('gives each instance its own region id', () => {
    render(
      <>
        <Disclosure label="One">a</Disclosure>
        <Disclosure label="Two">b</Disclosure>
      </>,
    );
    const [one, two] = screen.getAllByRole('button');
    expect(one!.getAttribute('aria-controls')).not.toBe(two!.getAttribute('aria-controls'));
  });
});
