// Reads src/renderer/styles/tokens.css for the token tests: splits it into
// the light (`:root`), dark and reduced-motion blocks, resolves `var()` chains
// per theme and computes WCAG 2 contrast ratios.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import postcss, { type AtRule, type Container } from 'postcss';

export const TOKENS_PATH = path.resolve('src/renderer/styles/tokens.css');

export type TokenMap = ReadonlyMap<string, string>;

export interface TokenBlocks {
  root: TokenMap;
  dark: TokenMap;
  reducedMotion: TokenMap;
}

const DARK_QUERY = '(prefers-color-scheme: dark)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function rootDecls(container: Container, into: Map<string, string>): void {
  container.each((node) => {
    if (node.type !== 'rule' || node.selector.trim() !== ':root') return;
    node.walkDecls((decl) => {
      if (decl.prop.startsWith('--')) into.set(decl.prop, decl.value.trim());
    });
  });
}

export function parseTokenBlocks(css: string): TokenBlocks {
  const tree = postcss.parse(css);
  const root = new Map<string, string>();
  const dark = new Map<string, string>();
  const reducedMotion = new Map<string, string>();
  rootDecls(tree, root);
  tree.each((node) => {
    if (node.type !== 'atrule' || node.name !== 'media') return;
    const params = (node as AtRule).params.replace(/\s+/g, ' ').trim();
    if (params === DARK_QUERY) rootDecls(node, dark);
    else if (params === REDUCED_MOTION_QUERY) rootDecls(node, reducedMotion);
  });
  return { root, dark, reducedMotion };
}

export function readTokenBlocks(): TokenBlocks {
  return parseTokenBlocks(readFileSync(TOKENS_PATH, 'utf8'));
}

export type Theme = 'light' | 'dark';

/** The tokens in effect for `theme`: the dark block layered over `:root`. */
export function themeTokens(blocks: TokenBlocks, theme: Theme): TokenMap {
  return theme === 'light' ? blocks.root : new Map([...blocks.root, ...blocks.dark]);
}

const VAR = /var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/;

/** Replaces every `var()` in token `name` until none is left. */
export function resolveToken(tokens: TokenMap, name: string): string {
  const seen: string[] = [];
  const resolve = (current: string): string => {
    if (seen.includes(current)) throw new Error(`var() cycle: ${[...seen, current].join(' -> ')}`);
    const value = tokens.get(current);
    if (value === undefined) throw new Error(`${current} is not defined`);
    seen.push(current);
    let result = value;
    for (let match = VAR.exec(result); match !== null; match = VAR.exec(result)) {
      const [whole, inner = '', fallback] = match;
      const replacement = tokens.has(inner) || fallback === undefined ? resolve(inner) : fallback.trim();
      result = result.replace(whole, replacement);
    }
    seen.pop();
    return result;
  };
  return resolve(name);
}

/** `#rgb` or `#rrggbb` to 0 to 255 channels. Other colour forms throw. */
export function parseHex(color: string): [number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (hex === undefined) throw new Error(`not a hex colour: ${color}`);
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

export function relativeLuminance(color: string): number {
  const [r, g, b] = parseHex(color).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}
