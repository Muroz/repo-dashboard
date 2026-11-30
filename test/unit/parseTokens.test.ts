import { describe, expect, it } from 'vitest';
import {
  contrastRatio,
  parseHex,
  parseTokenBlocks,
  relativeLuminance,
  resolveToken,
  themeTokens,
} from './helpers/parseTokens';

const CSS = `
:root { --a: #fff; --b: var(--a); --space: 4px; }
.other { --a: #123456; }
@media (prefers-color-scheme: dark) { :root { --a: #000; } }
@media (prefers-reduced-motion: reduce) { :root { --motion-duration-fast: 0ms; } }
@media (min-width: 1px) { :root { --a: #abcdef; } }
`;

describe('parseTokenBlocks', () => {
  const blocks = parseTokenBlocks(CSS);

  it('reads the root, dark and reduced-motion blocks and nothing else', () => {
    expect(Object.fromEntries(blocks.root)).toEqual({ '--a': '#fff', '--b': 'var(--a)', '--space': '4px' });
    expect(Object.fromEntries(blocks.dark)).toEqual({ '--a': '#000' });
    expect(Object.fromEntries(blocks.reducedMotion)).toEqual({ '--motion-duration-fast': '0ms' });
  });

  it('layers the dark block over root for the dark theme', () => {
    expect(resolveToken(themeTokens(blocks, 'light'), '--b')).toBe('#fff');
    expect(resolveToken(themeTokens(blocks, 'dark'), '--b')).toBe('#000');
    expect(resolveToken(themeTokens(blocks, 'dark'), '--space')).toBe('4px');
  });
});

describe('resolveToken', () => {
  it('resolves a chain of var() references', () => {
    const tokens = new Map([
      ['--a', 'var(--b)'],
      ['--b', 'var(--c)'],
      ['--c', '#abc'],
    ]);
    expect(resolveToken(tokens, '--a')).toBe('#abc');
  });

  it('resolves every var() in a value', () => {
    const tokens = new Map([
      ['--shadow', '0 1px var(--c) var(--c)'],
      ['--c', '#abc'],
    ]);
    expect(resolveToken(tokens, '--shadow')).toBe('0 1px #abc #abc');
  });

  it('uses the fallback only when the token is undefined', () => {
    const tokens = new Map([
      ['--a', 'var(--missing, #111)'],
      ['--b', 'var(--c, #222)'],
      ['--c', '#333'],
    ]);
    expect(resolveToken(tokens, '--a')).toBe('#111');
    expect(resolveToken(tokens, '--b')).toBe('#333');
  });

  it('throws on an undefined token with no fallback', () => {
    expect(() => resolveToken(new Map([['--a', 'var(--b)']]), '--a')).toThrow('--b is not defined');
  });

  it('throws on a cycle', () => {
    const tokens = new Map([
      ['--a', 'var(--b)'],
      ['--b', 'var(--a)'],
    ]);
    expect(() => resolveToken(tokens, '--a')).toThrow('var() cycle: --a -> --b -> --a');
  });
});

describe('colour maths', () => {
  it('parses short and long hex', () => {
    expect(parseHex('#fa0')).toEqual([255, 170, 0]);
    expect(parseHex('#FFAA00')).toEqual([255, 170, 0]);
  });

  it('rejects colours that are not hex', () => {
    expect(() => parseHex('rgb(0 0 0)')).toThrow('not a hex colour');
  });

  it('computes WCAG luminance at both ends of the curve', () => {
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5);
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#0a0a0a')).toBeCloseTo(0.003035, 5);
  });

  it('gives 21:1 for black on white in either order', () => {
    expect(contrastRatio('#000', '#fff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#fff', '#000')).toBeCloseTo(21, 5);
  });

  it('matches a known mid-grey ratio', () => {
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });
});
