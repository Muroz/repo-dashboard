// ADR-0017 clause 3 for `.tsx` files: no `style` prop or `stylex.create`
// object sets a listed property to a literal value. Files in
// stylelint.pending.json are skipped until the task that moves them to tokens.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findStyleLiterals } from './helpers/inlineStyleLiterals';
import { readPendingList } from './helpers/pendingList';
import { rendererFiles } from './helpers/rendererFiles';

const literalsIn = (source: string) =>
  findStyleLiterals('fixture.tsx', source).map(({ property, literal }) => `${property}: ${literal}`);

describe('no literal style values in .tsx files', () => {
  const pending = new Set(readPendingList());
  const files = rendererFiles(['.tsx']).filter((file) => !pending.has(file));

  it.each(files)('%s uses tokens only', (file) => {
    expect(findStyleLiterals(file, readFileSync(file, 'utf8'))).toEqual([]);
  });
});

describe('findStyleLiterals', () => {
  it('flags literals in a style prop', () => {
    const source = `<div style={{ color: '#fff', marginTop: 8, display: 'flex' }} />`;
    expect(literalsIn(source)).toEqual(['color: #fff', 'margin-top: 8']);
  });

  it('flags literals in stylex.create namespaces, including functions', () => {
    const source = `
      const styles = stylex.create({
        card: { gap: 6, borderRadius: '4px', gridTemplateColumns: '1fr 2fr' },
        dyn: (bg: string) => ({ backgroundColor: bg, fontSize: 13 }),
        block: function () { const n = () => ({ padding: 3 }); return { lineHeight: 1.4 }; },
      });`;
    expect(literalsIn(source)).toEqual(['gap: 6', 'border-radius: 4px', 'font-size: 13', 'line-height: 1.4']);
  });

  it('checks every branch of a StyleX condition object and a ternary', () => {
    const source = `
      stylex.create({
        link: { color: { default: 'var(--color-link)', ':hover': 'red' } },
      });
      <p style={{ paddingInline: wide ? 'var(--space-4)' : '2px' }} />;`;
    expect(literalsIn(source)).toEqual(['color: red', 'padding-inline: 2px']);
  });

  it('allows tokens, the allowed keywords and zero', () => {
    const source = `<div style={{
      color: 'currentColor', margin: 0, marginInline: 'auto', padding: 'var(--space-2) var(--space-4)',
      fontFamily: 'inherit', boxShadow: 'none', width: '100%', gap: \`var(--space-\${size})\`,
      transition: 'opacity var(--motion-duration-fast) var(--motion-easing-standard)',
      backgroundColor: colorFor(type),
    }} />`;
    expect(literalsIn(source)).toEqual([]);
  });

  it('flags the colour in a border or outline shorthand but not its width', () => {
    const source = `<div style={{ border: '1px solid #ccc', outline: '2px solid var(--focus-ring-color)', caretColor: 'red' }} />`;
    expect(literalsIn(source)).toEqual(['border: #ccc', 'caret-color: red']);
  });

  it('flags a literal inside a template string and a negative number', () => {
    const source = `<div style={{ marginTop: \`\${n}px\`, marginLeft: -4 }} />`;
    expect(literalsIn(source)).toEqual(['margin-top: 0px', 'margin-left: -4']);
  });

  it('ignores calls other than stylex.create and props other than style', () => {
    const source = `
      other.create({ a: { color: '#fff' } });
      <Box sx={{ color: '#fff' }} />;`;
    expect(literalsIn(source)).toEqual([]);
  });

  it('reports the line of each literal', () => {
    const source = `const a = 1;\n<div style={{\n  color: '#000',\n}} />`;
    expect(findStyleLiterals('fixture.tsx', source)).toEqual([{ line: 3, property: 'color', literal: '#000' }]);
  });
});
