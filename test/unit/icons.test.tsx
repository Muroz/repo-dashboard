// @vitest-environment jsdom
// ADR-0034 clauses 1 and 4: every component in the icons folder renders an
// inline, hidden <svg> drawn in currentColor at the glyph size, and the folder's
// index re-exports it. The test lists the folder itself, so a new icon file is
// checked without being added here.

import { readdirSync } from 'node:fs';
import path from 'node:path';
import * as stylex from '@stylexjs/stylex';
import { cleanup, render } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import * as index from '../../src/renderer/components/icons';

afterEach(cleanup);

const ICONS_FOLDER = 'src/renderer/components/icons';

const iconFiles = readdirSync(ICONS_FOLDER)
  .filter((name) => name.endsWith('.tsx'))
  .sort();

type Module = Record<string, unknown>;

const modules = await Promise.all(
  iconFiles.map(async (file) => ({
    file,
    exports: (await import(path.resolve(ICONS_FOLDER, file))) as Module,
  })),
);

// jsdom applies no StyleX CSS, so the size check looks for the atomic classes
// StyleX names after each property and value.
const expected = stylex.create({
  glyph: { height: 'var(--size-icon-glyph)', width: 'var(--size-icon-glyph)' },
});
const glyphClasses = (stylex.props(expected.glyph).className ?? '').split(' ').filter(Boolean);

/** Renders `Icon` and throws unless its root is an icon svg (ADR-0034). */
function assertIconSvg(Icon: ComponentType): void {
  const { container } = render(<Icon />);
  try {
    const root = container.firstElementChild;
    expect(container.childElementCount).toBe(1);
    expect(root?.tagName.toLowerCase()).toBe('svg');
    expect(root?.getAttribute('stroke')).toBe('currentColor');
    expect(root?.getAttribute('fill')).toBe('none');
    expect(root?.getAttribute('aria-hidden')).toBe('true');
    expect(root?.getAttribute('focusable')).toBe('false');
    expect(glyphClasses.length).toBeGreaterThan(0);
    for (const name of glyphClasses) expect(root?.classList.contains(name), name).toBe(true);
    // An svg width or height attribute doesn't accept var(), and it would
    // compete with the CSS size.
    expect(root?.hasAttribute('width')).toBe(false);
    expect(root?.hasAttribute('height')).toBe(false);
  } finally {
    cleanup();
  }
}

describe('vendored icons', () => {
  it('finds the icons the header, cards, dropdowns and list rows use', () => {
    expect(iconFiles).toEqual(
      expect.arrayContaining([
        'CheckIcon.tsx',
        'ChevronDownIcon.tsx',
        'ChevronRightIcon.tsx',
        'FolderOpenIcon.tsx',
        'GearIcon.tsx',
        'InfoCircleIcon.tsx',
        'TerminalIcon.tsx',
        'TriangleAlertIcon.tsx',
      ]),
    );
  });

  it.each(modules)('$file renders each export as an icon svg', ({ exports }) => {
    const components = Object.values(exports);
    expect(components.length).toBeGreaterThan(0);
    for (const Icon of components) assertIconSvg(Icon as ComponentType);
  });

  it.each(modules)('index.ts re-exports every export of $file', ({ exports }) => {
    for (const [name, value] of Object.entries(exports)) {
      expect((index as Module)[name], name).toBe(value);
    }
  });

  const iconAttributes = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'aria-hidden': true,
    focusable: false,
  } as const;
  const sized = stylex.props(expected.glyph);

  it.each<[string, ComponentType]>([
    ['a root that is not an svg', () => <span aria-hidden="true" />],
    ['an svg sized by var() in its attributes', () => (
      <svg {...iconAttributes} width="var(--size-icon-glyph)" height="var(--size-icon-glyph)" />
    )],
    ['an svg with no glyph size', () => <svg {...iconAttributes} />],
    ['an svg with the glyph class and a width attribute', () => <svg {...iconAttributes} {...sized} width={16} />],
    ['an svg with the glyph class and a height attribute', () => <svg {...iconAttributes} {...sized} height={16} />],
  ])('rejects %s', (_case, NotAnIcon) => {
    expect(() => assertIconSvg(NotAnIcon)).toThrow();
  });

  it("draws Lucide's triangle-alert paths in currentColor", () => {
    const { container } = render(<index.TriangleAlertIcon />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('stroke')).toBe('currentColor');
    expect([...container.querySelectorAll('path')].map((path) => path.getAttribute('d'))).toEqual([
      'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
      'M12 9v4',
      'M12 17h.01',
    ]);
  });

  it('accepts an svg sized by the glyph class', () => {
    expect(() => assertIconSvg(() => <svg {...iconAttributes} {...sized} />)).not.toThrow();
  });
});
