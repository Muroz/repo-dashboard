// Every `var(--name)` in the renderer must name a token that tokens.css
// defines (ADR-0017 clause 1). A renamed token whose users were not moved
// resolves to nothing in the browser, and no other check notices.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rendererFiles, TOKENS_FILE } from './helpers/rendererFiles';
import { readTokenBlocks } from './helpers/parseTokens';

const VAR_NAME = /var\(\s*(--[\w-]+)/g;

const { root } = readTokenBlocks();
const files = rendererFiles(['.ts', '.tsx', '.css']).filter((file) => file !== TOKENS_FILE);

/** `file: --name` for every var() in `source` that tokens.css does not define. */
function undefinedReferences(file: string, source: string, defined: ReadonlyMap<string, string>): string[] {
  return [...source.matchAll(VAR_NAME)].map((match) => match[1]!).filter((name) => !defined.has(name)).map((name) => `${file}: ${name}`);
}

describe('token references', () => {
  it.each([
    ['a defined token', 'a { transition-duration: var(--motion-duration-medium); }', []],
    ['a removed token', 'a { transition-duration: var(--motion-duration-normal); }', ['x.css: --motion-duration-normal']],
    ['a removed token in StyleX', "const s = { gap: 'var(--space-nope)' };", ['x.css: --space-nope']],
  ])('flags %s correctly', (_label, source, expected) => {
    expect(undefinedReferences('x.css', source, root)).toEqual(expected);
  });

  it('finds renderer files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('every var() in the renderer names a token in tokens.css', () => {
    const missing = files.flatMap((file) => undefinedReferences(file, readFileSync(file, 'utf8'), root));
    expect(missing).toEqual([]);
  });
});
