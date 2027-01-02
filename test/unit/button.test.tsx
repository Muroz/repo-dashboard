// @vitest-environment jsdom
// ADR-0076 clauses 2, 4 and 5 for the shared Button: its prop types, its
// native `<button>`, the props it passes through and the focus ring and hover
// colour every variant carries. jsdom applies no StyleX CSS, so the style
// checks look for the atomic classes StyleX names after each property, value
// and pseudo-class. `src/renderer/components/patterns/Button.layout.test.tsx`
// measures the same button in Chromium.

import { readFileSync } from 'node:fs';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as stylex from '@stylexjs/stylex';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { controlStyles } from '../../src/renderer/components/controlStyles';
import { Button, type ButtonProps } from '../../src/renderer/components/patterns/Button';

afterEach(cleanup);

const BUTTON_FILE = 'src/renderer/components/patterns/Button.tsx';
const VARIANTS = ['primary', 'secondary', 'quiet'] as const satisfies readonly ButtonProps['variant'][];

const classesOf = (props: { className?: string | undefined }) => (props.className ?? '').split(' ').filter(Boolean);

const RING = classesOf(stylex.props(controlStyles.focusRing));

// Each variant's `:hover` background, from a `--color-*-hover` token. StyleX
// gives a `:hover` value the same class whatever the default beside it.
const hovers = stylex.create({
  primary: { backgroundColor: { default: null, ':hover': 'var(--color-accent-hover)' } },
  secondary: { backgroundColor: { default: null, ':hover': 'var(--color-control-bg-hover)' } },
  quiet: { backgroundColor: { default: null, ':hover': 'var(--color-surface-hover)' } },
});

describe('Button props', () => {
  it('accepts only the declared variants and sizes, and needs a variant', () => {
    const fine = [
      <Button key="a" variant="primary">
        Go
      </Button>,
      <Button key="b" variant="quiet" size="small">
        Go
      </Button>,
      <Button key="c" variant="secondary" size="default">
        Go
      </Button>,
    ];
    const refused = [
      // @ts-expect-error `danger` is not a variant.
      <Button key="d" variant="danger">
        Go
      </Button>,
      // @ts-expect-error `large` is not a size.
      <Button key="e" variant="primary" size="large">
        Go
      </Button>,
      // @ts-expect-error `variant` is required.
      <Button key="f">Go</Button>,
    ];
    expect(fine).toHaveLength(3);
    expect(refused).toHaveLength(3);
  });
});

describe('Button', () => {
  it('renders a native button of type button when no type is given', () => {
    render(<Button variant="secondary">Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
  });

  it('passes type="submit" through', () => {
    render(
      <Button variant="primary" type="submit">
        Save
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('type')).toBe('submit');
  });

  it('points its ref at the rendered button element', () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <Button variant="secondary" ref={ref}>
        Save
      </Button>,
    );
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Save' }));
  });

  it('passes aria-label, data-state and onKeyDown through', () => {
    const onKeyDown = vi.fn();
    render(
      <Button variant="quiet" aria-label="Open the menu" data-state="open" onKeyDown={onKeyDown}>
        Menu
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Open the menu' });
    expect(button.getAttribute('aria-label')).toBe('Open the menu');
    expect(button.getAttribute('data-state')).toBe('open');
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('is disabled when disabled is set, and calls onClick once per click when enabled', () => {
    const onDisabledClick = vi.fn();
    render(
      <Button variant="primary" disabled onClick={onDisabledClick}>
        Off
      </Button>,
    );
    const off = screen.getByRole<HTMLButtonElement>('button', { name: 'Off' });
    expect(off.disabled).toBe(true);
    fireEvent.click(off);
    expect(onDisabledClick).not.toHaveBeenCalled();

    const onClick = vi.fn();
    render(
      <Button variant="primary" onClick={onClick}>
        On
      </Button>,
    );
    const on = screen.getByRole<HTMLButtonElement>('button', { name: 'On' });
    expect(on.disabled).toBe(false);
    fireEvent.click(on);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('sets no tabIndex of its own, and passes a given one through', () => {
    render(<Button variant="secondary">Plain</Button>);
    expect(screen.getByRole('button', { name: 'Plain' }).hasAttribute('tabindex')).toBe(false);
    render(
      <Button variant="secondary" tabIndex={-1}>
        Skipped
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Skipped' }).getAttribute('tabindex')).toBe('-1');
  });

  it('adds no key handler of its own in Button.tsx', () => {
    const source = ts.createSourceFile(BUTTON_FILE, readFileSync(BUTTON_FILE, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const names: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
        names.push(node.name.getText(source));
      }
      if (ts.isBindingElement(node)) names.push((node.propertyName ?? node.name).getText(source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    // A non-empty list shows the walk reached the JSX attributes.
    expect(names).toContain('ref');
    expect(names.filter((name) => /^onKey/i.test(name) || /^tabIndex$/i.test(name))).toEqual([]);
  });

  it('keeps a passed className and style beside its own classes', () => {
    render(
      <Button variant="secondary" className="extra" style={{ order: 2 }}>
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button.classList.contains('extra')).toBe(true);
    expect(RING.every((name) => button.classList.contains(name))).toBe(true);
    expect(button.style.order).toBe('2');
  });

  it('works as the child of a Radix asChild trigger', () => {
    render(
      <AlertDialog.Root>
        <AlertDialog.Trigger asChild>
          <Button variant="secondary">Delete</Button>
        </AlertDialog.Trigger>
        <AlertDialog.Portal>
          <AlertDialog.Content>
            <AlertDialog.Title>Delete it?</AlertDialog.Title>
            <AlertDialog.Description>It can't be undone.</AlertDialog.Description>
            <AlertDialog.Cancel asChild>
              <Button variant="secondary">Cancel</Button>
            </AlertDialog.Cancel>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>,
    );
    const trigger = screen.getByRole('button', { name: 'Delete' });
    expect(trigger.getAttribute('data-state')).toBe('closed');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(trigger);
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(trigger.getAttribute('data-state')).toBe('open');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  describe.each(VARIANTS)('the %s variant', (variant) => {
    for (const size of ['default', 'small'] as const) {
      it(`in the ${size} size carries the focus ring and a hover colour from a --color-*-hover token`, () => {
        render(
          <Button variant={variant} size={size}>
            Go
          </Button>,
        );
        const button = screen.getByRole('button', { name: 'Go' });
        expect(RING.length).toBeGreaterThan(0);
        expect(RING.filter((name) => !button.classList.contains(name))).toEqual([]);
        const hover = classesOf(stylex.props(hovers[variant]));
        expect(hover).toHaveLength(1);
        expect(button.classList.contains(hover[0]!)).toBe(true);
      });
    }
  });
});
