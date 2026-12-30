// @vitest-environment jsdom
// ADR-0034 clauses 5 to 7: an icon button is named by its required `label`,
// shows that label in the shared tooltip on hover and keyboard focus, never
// sets `title`, and takes its size from the icon-button tokens. jsdom applies
// no StyleX CSS, so the size, colour and ring checks look for the atomic
// classes StyleX names after each property and value.

import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { controlStyles } from '../../src/renderer/components/controlStyles';
import { IconButton, type IconButtonProps } from '../../src/renderer/components/IconButton';
import { FolderOpenIcon, GearIcon, InfoCircleIcon, TerminalIcon } from '../../src/renderer/components/icons';

afterEach(cleanup);

const classesOf = (props: { className?: string | undefined }) => (props.className ?? '').split(' ').filter(Boolean);

const expected = stylex.create({
  md: { height: 'var(--size-icon-button-md)', width: 'var(--size-icon-button-md)' },
  sm: { height: 'var(--size-icon-button-sm)', width: 'var(--size-icon-button-sm)' },
  colour: { color: 'var(--color-text-muted)' },
  hidden: { clipPath: 'inset(50%)', height: 1, overflow: 'hidden', position: 'absolute', width: 1 },
});

const hasClasses = (element: Element, classes: string[]) => classes.every((name) => element.classList.contains(name));

const LABEL = 'Open Settings';

function renderButton(onClick = vi.fn()) {
  render(<IconButton label={LABEL} icon={GearIcon} size="md" onClick={onClick} />);
  return screen.getByRole('button');
}

describe('IconButton', () => {
  it('takes its accessible name from label', () => {
    const button = renderButton();
    expect(screen.getByRole('button', { name: LABEL })).toBe(button);
    expect(button.getAttribute('aria-label')).toBe(LABEL);
    expect(button.getAttribute('type')).toBe('button');
  });

  it('shows the label in the tooltip on mouseenter and hides it on mouseleave', () => {
    const button = renderButton();
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(button);
    expect(screen.getByRole('tooltip').textContent).toBe(LABEL);
    fireEvent.mouseLeave(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows the label in the tooltip on focus and hides it on blur', () => {
    const button = renderButton();
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('tooltip').textContent).toBe(LABEL);
    act(() => button.blur());
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('hides the tooltip on Escape', () => {
    const button = renderButton();
    act(() => button.focus());
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  const openBy = {
    hover: (button: HTMLElement) => fireEvent.mouseEnter(button),
    focus: (button: HTMLElement) => act(() => button.focus()),
    'hover and focus': (button: HTMLElement) => {
      fireEvent.mouseEnter(button);
      act(() => button.focus());
    },
  };

  it.each(Object.entries(openBy))(
    'closes a tooltip opened by %s when the button becomes disabled, and keeps it closed after',
    (_how, open) => {
      const props = { label: LABEL, icon: GearIcon, size: 'md', onClick: vi.fn() } as const;
      const { rerender } = render(<IconButton {...props} />);
      open(screen.getByRole('button'));
      expect(screen.getByRole('tooltip').textContent).toBe(LABEL);
      rerender(<IconButton {...props} disabled />);
      expect(screen.queryByRole('tooltip')).toBeNull();
      rerender(<IconButton {...props} />);
      expect(screen.queryByRole('tooltip')).toBeNull();
    },
  );

  it.each(Object.entries(openBy))('opens the tooltip by %s again once the button is enabled again', (_how, open) => {
    const props = { label: LABEL, icon: GearIcon, size: 'md', onClick: vi.fn() } as const;
    const { rerender } = render(<IconButton {...props} disabled />);
    rerender(<IconButton {...props} />);
    const button = screen.getByRole('button');
    act(() => button.blur());
    fireEvent.mouseLeave(button);
    open(button);
    expect(screen.getByRole('tooltip').textContent).toBe(LABEL);
  });

  it('marks the button current only when asked, with the current-view look', () => {
    const current = stylex.create({ look: { backgroundColor: 'var(--color-accent-subtle)', color: 'var(--color-text)' } });
    const { rerender } = render(<IconButton label={LABEL} icon={GearIcon} size="md" onClick={vi.fn()} />);
    const button = screen.getByRole('button');
    expect(button.hasAttribute('aria-current')).toBe(false);
    expect(hasClasses(button, classesOf(stylex.props(current.look)))).toBe(false);

    rerender(<IconButton label={LABEL} icon={GearIcon} size="md" onClick={vi.fn()} current />);
    expect(button.getAttribute('aria-current')).toBe('page');
    expect(hasClasses(button, classesOf(stylex.props(current.look)))).toBe(true);
    expect(hasClasses(button, classesOf(stylex.props(expected.colour)))).toBe(false);
  });

  it('passes ref to the button element', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<IconButton ref={ref} label={LABEL} icon={GearIcon} size="md" onClick={vi.fn()} />);
    expect(ref.current).toBe(screen.getByRole('button'));
  });

  it('shows no tooltip on hover while disabled', () => {
    render(<IconButton label={LABEL} icon={GearIcon} size="md" onClick={vi.fn()} disabled />);
    fireEvent.mouseEnter(screen.getByRole('button'));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('does not link the tooltip as a description, since it repeats the name', () => {
    const button = renderButton();
    fireEvent.mouseEnter(button);
    expect(button.hasAttribute('aria-describedby')).toBe(false);
  });

  it('links a description as hidden text, keeping the name and the tooltip to the label', () => {
    render(<IconButton label={LABEL} icon={GearIcon} size="md" onClick={vi.fn()} description="app" />);
    const button = screen.getByRole('button', { name: LABEL });
    fireEvent.mouseEnter(button);

    const description = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toBe('app');
    expect(description).not.toBe(screen.getByRole('tooltip'));
    expect(hasClasses(description!, classesOf(stylex.props(expected.hidden)))).toBe(true);
    expect(screen.getByRole('tooltip').textContent).toBe(LABEL);
    expect(button.textContent).toBe('');
  });

  it('sets no title attribute', () => {
    const button = renderButton();
    fireEvent.mouseEnter(button);
    expect(button.hasAttribute('title')).toBe(false);
    expect(document.body.querySelector('[title]')).toBeNull();
  });

  it.each([
    ['FolderOpenIcon', FolderOpenIcon],
    ['GearIcon', GearIcon],
    ['InfoCircleIcon', InfoCircleIcon],
    ['TerminalIcon', TerminalIcon],
  ])(
    'paints the svg of %s only with currentColor or none',
    (_name, icon) => {
      render(<IconButton label={LABEL} icon={icon} size="sm" onClick={vi.fn()} />);
      const svg = screen.getByRole('button').querySelector('svg');
      expect(svg).not.toBeNull();
      const painted = [svg!, ...svg!.querySelectorAll('*')].flatMap((element) =>
        ['fill', 'stroke'].map((name) => element.getAttribute(name)).filter((value) => value !== null),
      );
      expect(painted.length).toBeGreaterThan(0);
      expect(painted.filter((value) => value !== 'currentColor' && value !== 'none')).toEqual([]);
    },
  );

  it.each(['md', 'sm'] as const)('takes its %s size from the icon-button tokens', (size) => {
    render(<IconButton label={LABEL} icon={GearIcon} size={size} onClick={vi.fn()} />);
    const button = screen.getByRole('button');
    const other = size === 'md' ? 'sm' : 'md';
    expect(hasClasses(button, classesOf(stylex.props(expected[size])))).toBe(true);
    expect(hasClasses(button, classesOf(stylex.props(expected[other])))).toBe(false);
  });

  it('colours the icon from a semantic token and keeps the focus ring', () => {
    const button = renderButton();
    expect(hasClasses(button, classesOf(stylex.props(expected.colour)))).toBe(true);
    expect(hasClasses(button, classesOf(stylex.props(controlStyles.focusRing)))).toBe(true);
  });

  it('calls onClick when pressed, and not while disabled', () => {
    const onClick = vi.fn();
    renderButton(onClick);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
    cleanup();

    render(<IconButton label={LABEL} icon={GearIcon} size="md" onClick={onClick} disabled />);
    const button = screen.getByRole('button');
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('rejects a button without a label, a title, an aria-label or children at type level', () => {
    const props = { icon: GearIcon, size: 'md' as const, onClick: () => {} };
    const typeOnly = () => [
      // @ts-expect-error `label` is required, so every icon button has a name.
      <IconButton icon={GearIcon} size="md" onClick={() => {}} />,
      // @ts-expect-error A native `title` tooltip would duplicate the shared one.
      <IconButton {...props} label={LABEL} title={LABEL} />,
      // @ts-expect-error The icon comes only from `icon`.
      <IconButton {...props} label={LABEL} children="text" />,
    ];
    // TypeScript never checks a JSX attribute whose name has a dash, so the
    // `aria-label` check uses an object literal instead.
    // @ts-expect-error The name comes only from `label`.
    const named: IconButtonProps = { ...props, label: LABEL, 'aria-label': LABEL };
    expect(typeof typeOnly).toBe('function');
    expect(named.label).toBe(LABEL);
  });

  it('ignores an aria-label, title or children passed around the types', () => {
    const smuggled = { 'aria-label': 'Other', title: 'Other', children: 'Other' } as object;
    render(<IconButton label={LABEL} icon={GearIcon} size="md" onClick={vi.fn()} {...smuggled} />);
    const button = screen.getByRole('button');
    expect(button.getAttribute('aria-label')).toBe(LABEL);
    expect(button.hasAttribute('title')).toBe(false);
    expect(button.textContent).toBe('');
  });

  it.each([
    { prop: 'title', value: 'x', check: (button: HTMLElement) => button.hasAttribute('title') },
    { prop: 'children', value: 'z', check: (button: HTMLElement) => button.textContent !== '' },
    { prop: 'className', value: 'y', check: (button: HTMLElement) => button.classList.contains('y') },
    { prop: 'style', value: { color: 'red' }, check: (button: HTMLElement) => button.hasAttribute('style') },
    { prop: 'aria-labelledby', value: 'q', check: (button: HTMLElement) => button.hasAttribute('aria-labelledby') },
    { prop: 'aria-describedby', value: 'q', check: (button: HTMLElement) => button.hasAttribute('aria-describedby') },
    { prop: 'aria-label', value: 'Other', check: (button: HTMLElement) => button.getAttribute('aria-label') !== LABEL },
  ])('drops $prop when an untyped spread carries it', ({ prop, value, check }) => {
    render(<IconButton label={LABEL} icon={GearIcon} size="md" {...({ [prop]: value } as object)} />);
    expect(check(screen.getByRole('button'))).toBe(false);
  });

  it('still passes an ordinary attribute next to the dropped ones', () => {
    const spread = { title: 'x', className: 'y', children: 'z', style: { color: 'red' }, 'aria-labelledby': 'q', 'data-state': 'open' };
    render(<IconButton label={LABEL} icon={GearIcon} size="md" {...(spread as object)} />);
    expect(screen.getByRole('button').getAttribute('data-state')).toBe('open');
  });

  it("passes a wrapper's attributes to the button and runs its handlers beside the tooltip's", () => {
    const wrapper = { onKeyDown: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn(), onMouseEnter: vi.fn(), onMouseLeave: vi.fn(), onPointerDown: vi.fn() };
    render(<IconButton label={LABEL} icon={GearIcon} size="md" aria-haspopup="menu" aria-expanded={false} {...wrapper} />);
    const button = screen.getByRole('button');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.mouseEnter(button);
    expect(screen.getByRole('tooltip').textContent).toBe(LABEL);
    fireEvent.mouseLeave(button);
    fireEvent.focus(button);
    expect(screen.getByRole('tooltip').textContent).toBe(LABEL);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.blur(button);
    fireEvent.pointerDown(button);
    for (const handler of Object.values(wrapper)) expect(handler).toHaveBeenCalledTimes(1);
  });
});
