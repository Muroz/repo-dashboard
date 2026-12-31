// ADR-0017 clauses 1 and 7 and ADR-0018 clause 4: tokens.css holds every
// token group, and the renderer entry loads it once.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readTokenBlocks, resolveToken } from './helpers/parseTokens';
import { TOKENS_FILE, rendererFiles } from './helpers/rendererFiles';

const { root } = readTokenBlocks();
const names = [...root.keys()];

describe('tokens.css groups', () => {
  it.each([
    '--color-',
    '--font-family-',
    '--font-size-',
    '--font-weight-',
    '--line-height-',
    '--radius-',
    '--shadow-',
    '--motion-duration-',
    '--motion-easing-',
    '--space-',
    '--row-height-',
    '--theme-preview-',
  ])('defines %s tokens', (prefix) => {
    expect(names.some((name) => name.startsWith(prefix))).toBe(true);
  });

  it('uses only the weights 400, 500 and 600', () => {
    const weights = names.filter((name) => name.startsWith('--font-weight-')).map((name) => resolveToken(root, name));
    expect(new Set(weights)).toEqual(new Set(['400', '500', '600']));
  });

  it('puts Inter first in the sans family, then the system stack', () => {
    expect(root.get('--font-family-sans')).toBe('Inter, -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif');
  });

  it.each(['--color-surface-hover', '--color-surface-raised-hover', '--color-control-bg-hover', '--color-accent-hover'])(
    'defines the hover token %s',
    (name) => {
      expect(root.has(name)).toBe(true);
    },
  );

  it.each(['--focus-ring-color', '--focus-ring-width', '--focus-ring-offset'])('defines %s', (name) => {
    expect(root.has(name)).toBe(true);
  });

  it.each([
    ['--size-icon-button-md', '32px'],
    ['--size-icon-button-sm', '28px'],
    ['--size-icon-glyph', '16px'],
  ])('sets the icon size %s to %s', (name, value) => {
    expect(root.get(name)).toBe(value);
  });
});

describe('loading tokens.css', () => {
  it('is imported by the renderer entry', () => {
    expect(readFileSync('src/renderer/renderer.ts', 'utf8')).toMatch(/^import '\.\/styles\/tokens\.css';$/m);
  });

  it('is imported by no other renderer file', () => {
    const importers = rendererFiles(['.ts', '.tsx', '.css']).filter(
      (file) => file !== TOKENS_FILE && /import\s*(?:url\()?['"][^'"]*tokens\.css['"]/.test(readFileSync(file, 'utf8')),
    );
    expect(importers).toEqual(['src/renderer/renderer.ts']);
  });

  it('reaches the page through the bundled stylesheet that index.html links', () => {
    const html = readFileSync('src/renderer/index.html', 'utf8');
    expect(html).toContain('<link rel="stylesheet" href="./renderer.css" />');
  });
});
