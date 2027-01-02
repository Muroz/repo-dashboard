// The style rules of `scripts/check-renderer-boundaries.mts` (ADR-0077). Every
// case feeds in-memory source strings; nothing here spawns a process or walks
// a real tree (ADR-0077 clause 12). One case reads `tokens.css` to check the
// script's copy of its component-size token names.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkRendererAllowlist,
  checkRendererSource,
  checkRendererStyles,
  COMPONENT_SIZE_TOKENS,
  componentSizeTokens,
  findViolations,
  formatRendererViolation,
  RENDERER_STYLE_ALLOWLIST,
  repoFilePath,
  TOKENS_FILE,
  type RendererStyleAllowlist,
  type RendererViolation,
} from '../../scripts/check-renderer-boundaries.mts';

const TOKENS = `
:root {
  --space-5: 12px;
  --space-item: var(--space-4);
  --size-button-padding-default: var(--space-1) var(--space-4);
  --size-icon-glyph: 16px;
  --row-height-sm: 24px;
}
`;
const SIZES = componentSizeTokens(TOKENS);

const VIEW = 'src/renderer/views/Sample.tsx';
const CARD_SLOT = 'src/renderer/components/repoCard/CardSlotButtons.tsx';
const DOCUMENT_VIEW = 'src/renderer/plugins/DocumentView.tsx';

const check = (file: string, text: string, allowlist?: RendererStyleAllowlist): RendererViolation[] =>
  checkRendererSource(file, text, allowlist, SIZES);
const rules = (violations: RendererViolation[]): string[] => violations.map((violation) => violation.rule);

/** A file whose one style key `box` sets `property` to the value source text `value`, applied by `Box`. */
const styled = (property: string, value: string): string => `import * as stylex from '@stylexjs/stylex';
const styles = stylex.create({
  box: {
    ${property}: ${value},
  },
});
export function Box() {
  return <div {...stylex.props(styles.box)} />;
}
`;

describe('RENDERER_STYLE_ALLOWLIST', () => {
  it('holds exactly the two exempt folders and the two ADR-named controls', () => {
    expect(RENDERER_STYLE_ALLOWLIST).toEqual({
      folders: ['src/renderer/styles/', 'src/renderer/components/patterns/'],
      components: [
        { file: 'src/renderer/plugins/List.tsx', component: 'RowButton' },
        { file: 'src/renderer/components/repoCard/CardSlotButtons.tsx', component: 'SlotActionButton' },
      ],
    });
  });
});

describe('componentSizeTokens', () => {
  it('names only the --size-* custom properties tokens.css declares', () => {
    expect([...SIZES].sort()).toEqual(['--size-button-padding-default', '--size-icon-glyph']);
  });

  it('matches COMPONENT_SIZE_TOKENS on the real tokens.css', () => {
    const tokensCss = readFileSync(repoFilePath(TOKENS_FILE), 'utf8');
    expect([...COMPONENT_SIZE_TOKENS].sort()).toEqual([...componentSizeTokens(tokensCss)].sort());
  });
});

describe('repoFilePath', () => {
  it('resolves a repo-relative path from the repo root, not the working directory', () => {
    const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
    expect(repoFilePath(TOKENS_FILE)).toBe(path.join(repoRoot, TOKENS_FILE));
  });
});

describe('spacing rule', () => {
  it.each([
    ['gap', "'12px'"],
    ['padding', "'var(--space-5)'"],
    ['margin', "'calc(var(--space-8) * 2)'"],
    ['rowGap', "'var(--space-item) 4px'"],
    ['columnGap', '8'],
    ['paddingInlineStart', "'var(--size-undeclared)'"],
    ['marginTop', 'someLength'],
  ])('reports %s: %s', (property, value) => {
    const violations = check(VIEW, styled(property, value));
    expect(violations).toEqual([
      { rule: 'spacing', file: VIEW, line: 4, message: expect.stringContaining(`${property}: ${value}`) },
    ]);
  });

  it('passes layout tokens, zero and declared component-size tokens', () => {
    const text = `import * as stylex from '@stylexjs/stylex';
const styles = stylex.create({
  box: {
    gap: 'var(--space-section)',
    rowGap: 'var(--space-group)',
    columnGap: 'var(--space-item)',
    padding: 'var(--space-panel)',
    margin: 0,
    marginTop: '0',
    paddingInline: 'var(--size-button-padding-default)',
    paddingBlock: '0 var(--space-item)',
    width: '12px',
  },
});
export const Box = () => <div {...stylex.props(styles.box)} />;
`;
    expect(check(VIEW, text)).toEqual([]);
  });

  it('reads each value of a pseudo-class value map', () => {
    const violations = check(VIEW, styled('padding', "{ default: 'var(--space-item)', ':hover': '3px', ':focus': null }"));
    expect(violations).toEqual([expect.objectContaining({ rule: 'spacing', message: expect.stringContaining("'3px'") })]);
  });

  it('reads the style object a dynamic style returns', () => {
    const text = `const styles = stylex.create({ box: (size: string) => ({ gap: '5px', width: size }) });`;
    expect(rules(check(VIEW, text))).toEqual(['spacing']);
  });

  it.each(['src/renderer/styles/layout.ts', 'src/renderer/components/patterns/Panel.tsx'])(
    'skips a file in the exempt folder of %s',
    (file) => {
      expect(check(file, styled('gap', "'12px'"))).toEqual([]);
    },
  );

  it('accepts the tokens.css component-size tokens with three arguments, and takes a fourth as an override', () => {
    const declared = styled('padding', "'var(--size-refresh-width)'");
    expect(checkRendererSource(VIEW, declared, RENDERER_STYLE_ALLOWLIST)).toEqual([]);
    expect(rules(checkRendererSource(VIEW, declared, RENDERER_STYLE_ALLOWLIST, SIZES))).toEqual(['spacing']);
    expect(rules(checkRendererSource(VIEW, styled('padding', "'var(--size-undeclared)'")))).toEqual(['spacing']);
  });

  it.each([
    ['a spread member', "{ box: { ...base } }", true],
    ['a shorthand spacing member', '{ box: { gap } }', true],
    ['a shorthand pseudo-class value', "{ box: { padding: { default, ':hover': 0 } } }", true],
    ['a spread in a pseudo-class map', "{ box: { margin: { default: 0, ...hover } } }", true],
    ['a shorthand member of another property', '{ box: { width } }', false],
    ['a literal spacing value', "{ box: { gap: 'var(--space-item)' } }", false],
  ])('treats %s as unreadable: %s', (_case, object, reported) => {
    const text = `const styles = stylex.create(${object});\nexport const B = () => <div {...stylex.props(styles.box)} />;\n`;
    expect(rules(check(VIEW, text))).toEqual(reported ? ['spacing'] : []);
  });
});

describe('spacing rule with an allowlisted component', () => {
  const text = `import * as stylex from '@stylexjs/stylex';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
const slot = stylex.create({
  own: { paddingInline: '3px' },
  byLook: { paddingBlock: '1px' },
  shared: { padding: '5px' },
});
export const SlotActionButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function SlotActionButton(props, ref) {
    const look = 'byLook' as const;
    return <button ref={ref} {...props} {...stylex.props(slot.own, slot[look], slot.shared)} />;
  },
);
export function JobRow() {
  return <span {...stylex.props(slot.shared)} />;
}
`;

  it('skips a key only the listed component applies and reports a key another component applies', () => {
    expect(check(CARD_SLOT, text)).toEqual([
      expect.objectContaining({ rule: 'spacing', line: 6, message: expect.stringContaining('shared') }),
    ]);
  });

  it('reports every key when the same component sits in an unlisted file', () => {
    expect(check('src/renderer/components/repoCard/Other.tsx', text).map((violation) => violation.line)).toEqual([
      4, 5, 6,
    ]);
  });

  it('reports a key no component applies', () => {
    // Without `slot[look]`, which may name any key.
    const unused = text.replace('slot[look], ', '');
    expect(check(CARD_SLOT, unused).map((violation) => violation.message)).toEqual([
      expect.stringContaining('byLook'),
      expect.stringContaining('shared'),
    ]);
  });

  it('reports a key the listed component applies that module code also applies', () => {
    const shared = `${text}export const className = () => stylex.props(slot.own).className;\n`;
    expect(check(CARD_SLOT, shared).map((violation) => violation.line)).toEqual([4, 6]);
  });

  it.each([
    ['an export', 'export const all = slot;', [4, 5, 6]],
    ['a re-export', 'export { slot };', [4, 5, 6]],
    ['a shorthand property', 'export const bag = { slot };', [4, 5, 6]],
    ['a call argument', 'register(slot);', [4, 5, 6]],
    ['a property name only', 'export const names = { slot: 1 }, other = names.slot;', [6]],
  ])('counts the whole object passed on through %s as a use of every key', (_case, extra, lines) => {
    expect(check(CARD_SLOT, `${text}${extra}\n`).map((violation) => violation.line)).toEqual(lines);
  });

  it('keeps the exemption when the listed component passes the whole object on', () => {
    const inside = text.replace('    const look', '    const copy = slot;\n    const look');
    expect(check(CARD_SLOT, inside).map((violation) => violation.line)).toEqual([6]);
  });
});

describe('heading rule', () => {
  const heading = (size: string, weight: string, tag = '<h2 {...stylex.props(styles.title)}>Title</h2>'): string => `
import * as stylex from '@stylexjs/stylex';
const styles = stylex.create({
  title: {
    fontSize: ${size},
    fontWeight: ${weight},
  },
});
export const Title = () => ${tag};
`;

  it('reports a heading style outside the ramp', () => {
    const violations = check(VIEW, heading("'var(--font-size-xl)'", "'var(--font-weight-semibold)'"));
    expect(violations).toEqual([
      expect.objectContaining({ rule: 'heading', line: 5, message: expect.stringContaining('fontSize') }),
      expect.objectContaining({ rule: 'heading', line: 6, message: expect.stringContaining('fontWeight') }),
    ]);
  });

  it.each(['page-title', 'section-heading', 'group-label'])('passes the %s ramp pair', (level) => {
    expect(check(VIEW, heading(`'var(--font-size-${level})'`, `'var(--font-weight-${level})'`))).toEqual([]);
  });

  it('reports a size token used as a weight', () => {
    expect(rules(check(VIEW, heading("'var(--font-size-page-title)'", "'var(--font-size-page-title)'")))).toEqual([
      'heading',
    ]);
  });

  it('checks an element with role="heading" and each pseudo-class value', () => {
    const tag = '<div role="heading" aria-level={3} {...stylex.props(styles.title)}>Group</div>';
    const text = heading("'var(--font-size-group-label)'", "{ default: 'var(--font-weight-group-label)', ':hover': 700 }", tag);
    expect(check(VIEW, text)).toEqual([expect.objectContaining({ rule: 'heading', line: 6 })]);
  });

  it("checks an element with role={'heading'}", () => {
    const tag = "<div role={'heading'} {...stylex.props(styles.title)}>Group</div>";
    expect(check(VIEW, heading("'20px'", "'var(--font-weight-group-label)'", tag))).toEqual([
      expect.objectContaining({ rule: 'heading', line: 5 }),
    ]);
  });

  it.each([
    // A spread may hide spacing too, so both rules report it.
    ['a spread member', '{ title: { ...base } }', ['spacing', 'heading']],
    ['a shorthand fontSize', '{ title: { fontSize } }', ['heading']],
    ['a shorthand pseudo-class value', "{ title: { fontWeight: { default, ':hover': 'var(--font-weight-page-title)' } } }", ['heading']],
    ['a shorthand member of another property', '{ title: { color } }', []],
  ])('treats %s in a heading style as unreadable', (_case, object, expected) => {
    const text = `const styles = stylex.create(${object});\nexport const T = () => <h2 {...stylex.props(styles.title)}>T</h2>;\n`;
    expect(rules(check(VIEW, text))).toEqual(expected);
  });

  it('follows named and aliased imports of create and props', () => {
    const text = `import { create, props as sxProps } from '@stylexjs/stylex';
const styles = create({
  box: { gap: '12px' },
  title: { fontSize: '20px', fontWeight: 'var(--font-weight-page-title)' },
});
export const T = () => <h2 {...sxProps(styles.title)}>T</h2>;
`;
    expect(check(VIEW, text).map(({ rule, line }) => [rule, line])).toEqual([
      ['spacing', 3],
      ['heading', 4],
    ]);
  });

  it('leaves a non-heading element alone', () => {
    const tag = '<p {...stylex.props(styles.title)}>Text</p>';
    expect(check(VIEW, heading("'13px'", '700', tag))).toEqual([]);
  });

  it.each([
    ['another object', '<h3 {...stylex.props(other.title)}>T</h3>'],
    ['an identifier', '<h3 {...stylex.props(titleStyle)}>T</h3>'],
    ['a missing key', '<h3 {...stylex.props(styles.missing)}>T</h3>'],
    ['a className', '<h3 className="title">T</h3>'],
    ['an inline style', "<h3 style={{ fontSize: '40px' }}>T</h3>"],
  ])('reports a heading style from %s', (_case, tag) => {
    const text = heading("'var(--font-size-page-title)'", "'var(--font-weight-page-title)'", tag);
    expect(rules(check(VIEW, text))).toEqual(['heading']);
  });

  it('follows conditional, logical and array arguments to their keys', () => {
    const text = `
const styles = stylex.create({
  ok: { fontSize: 'var(--font-size-section-heading)' },
  bad: { fontWeight: 700 },
  worse: { fontSize: '20px' },
});
export const T = ({ a, b }: { a: boolean; b: boolean }) => (
  <h4 {...stylex.props(styles.ok, a && styles.bad, b ? [styles.worse] : null, undefined, false)}>T</h4>
);
`;
    expect(check(VIEW, text).map((violation) => violation.line)).toEqual([4, 5]);
  });

  describe('document heading tokens', () => {
    const text = heading("'var(--font-size-doc-h2)'", "'var(--font-weight-doc-h2)'");

    it(`passes in ${DOCUMENT_VIEW}`, () => {
      expect(check(DOCUMENT_VIEW, text)).toEqual([]);
    });

    it('reports either token family in any other file', () => {
      const violations = check('src/renderer/plugins/Other.tsx', text);
      expect(violations).toEqual([
        expect.objectContaining({ rule: 'heading', line: 5, message: expect.stringContaining(DOCUMENT_VIEW) }),
        expect.objectContaining({ rule: 'heading', line: 6, message: expect.stringContaining(DOCUMENT_VIEW) }),
      ]);
    });

    it('still refuses a doc-h5 token in the document view', () => {
      expect(rules(check(DOCUMENT_VIEW, heading("'var(--font-size-doc-h5)'", "'var(--font-weight-doc-h4)'")))).toEqual([
        'heading',
      ]);
    });
  });
});

describe('button rule', () => {
  const button = (inner: string, attributes = ''): string =>
    `export const B = ({ busy, label }: { busy: boolean; label: string }) => <button type="button"${attributes}>${inner}</button>;\n`;

  it.each([
    ['JSX text', 'Save'],
    ['a string literal', "{'Save'}"],
    ['a template literal', '{`${label} more`}'],
    ['a conditional', "{busy ? 'Saving' : label}"],
    ['a logical expression', "{busy && 'Saving'}"],
    ['a fallback', "{label || 'Save'}"],
    ['a nullish fallback', "{label ?? 'Save'}"],
    ['a fragment', '<>Save</>'],
  ])('reports a <button> with %s', (_case, inner) => {
    expect(check(VIEW, button(inner))).toEqual([
      { rule: 'button', file: VIEW, line: 1, message: expect.stringContaining('Button') },
    ]);
  });

  it.each([
    ['a whitespace string', "{' '}"],
    ['an identifier', '{label}'],
    ['a property access', '{props.label}'],
    ['an element child', '<span />'],
    ['no text', ''],
  ])('passes a <button> with %s', (_case, inner) => {
    expect(check(VIEW, button(inner))).toEqual([]);
  });

  it.each(['aria-expanded={true}', 'aria-pressed="false"'])('passes a text toggle with %s', (attribute) => {
    expect(check(VIEW, button('Filter', ` ${attribute}`))).toEqual([]);
  });

  it('passes a text button in the patterns folder', () => {
    expect(check('src/renderer/components/patterns/Button.tsx', button('Save'))).toEqual([]);
  });

  it.each(['DropdownMenu.Trigger', 'AlertDialog.Trigger', 'AlertDialog.Cancel'])(
    'reports a %s with a text child and no asChild, and passes one with asChild and a Button',
    (tag) => {
      expect(rules(check(VIEW, `export const M = () => <${tag}>Open</${tag}>;\n`))).toEqual(['button']);
      const wrapped = `export const M = () => <${tag} asChild><Button variant="secondary">Open</Button></${tag}>;\n`;
      expect(check(VIEW, wrapped)).toEqual([]);
    },
  );

  describe('with an allowlisted component', () => {
    const text = `
export const SlotActionButton = forwardRef(function SlotActionButton(props, ref) {
  return <button ref={ref} {...props}>Go</button>;
});
export function JobRow() {
  return <button type="button">Open</button>;
}
`;

    it('skips only the listed component in the listed file', () => {
      expect(check(CARD_SLOT, text)).toEqual([expect.objectContaining({ rule: 'button', line: 6 })]);
    });

    it('reports the same component in an unlisted file', () => {
      expect(check('src/renderer/components/repoCard/Copy.tsx', text).map((violation) => violation.line)).toEqual([3, 6]);
    });
  });
});

describe('card slot rule', () => {
  const text = `import { controlStyles } from '../controlStyles';
export const C = () => <span {...stylex.props(controlStyles.quiet)} />;
`;

  it(`reports a controlStyles import and controlStyles.quiet in ${CARD_SLOT}`, () => {
    expect(check(CARD_SLOT, text)).toEqual([
      expect.objectContaining({ rule: 'card-slot-control-styles', line: 1 }),
      expect.objectContaining({ rule: 'card-slot-control-styles', line: 2 }),
    ]);
  });

  it("reports controlStyles['quiet'] and an aliased import", () => {
    const aliased = `import { controlStyles as shared } from '../controlStyles';\nconst x = controlStyles['quiet'];\n`;
    expect(rules(check(CARD_SLOT, aliased))).toEqual(['card-slot-control-styles', 'card-slot-control-styles']);
  });

  it.each([
    ['a named re-export', "export { controlStyles } from '../controlStyles';", true],
    ['a star re-export', "export * from '../controlStyles';", true],
    ['a dynamic import', "const m = import('../controlStyles');", true],
    ['a require call', "const m = require('../controlStyles');", true],
    ['an import type', "type T = typeof import('../controlStyles');", true],
    ['an index module', "import shared from '../controlStyles/index.ts';", true],
    ['a .js module', "import * as shared from '../controlStyles.mjs';", true],
    ['another module', "import { forwardRef } from 'react';", false],
    ['a longer module name', "import shared from '../controlStylesExtra';", false],
    ['another re-export', "export { Button } from '../patterns/Button';", false],
    ['another require', "const m = require('../buttonStyles');", false],
  ])(`checks %s in ${CARD_SLOT}`, (_case, statement, reported) => {
    expect(rules(check(CARD_SLOT, `${statement}\n`))).toEqual(reported ? ['card-slot-control-styles'] : []);
  });

  it('passes the same source under another path', () => {
    expect(check('src/renderer/components/repoCard/RepoCard.tsx', text)).toEqual([]);
  });
});

describe('every rule', () => {
  it.each(['// eslint-disable-next-line', '// @ts-ignore', '// lint-renderer-ignore', '/* lint-renderer-ignore */'])(
    'still reports a violation under %s',
    (comment) => {
      const text = `const styles = stylex.create({
  box: {
    ${comment}
    gap: '12px',
  },
});
${comment}
export const B = () => <button>Save</button>;
${comment}
const q = controlStyles.quiet;
`;
      expect(rules(check(CARD_SLOT, text))).toEqual(['spacing', 'button', 'card-slot-control-styles']);
    },
  );

  it('reports nothing for violating text in comments and plain strings', () => {
    const text = `// gap: '12px'
/* <button>Save</button> controlStyles.quiet */
const a = "gap: '12px'";
const b = '<button>Save</button>';
const c = 'controlStyles.quiet';
`;
    expect(check(CARD_SLOT, text)).toEqual([]);
  });

  it('checks a test file', () => {
    const file = 'src/renderer/components/repoCard/pluginSlot.layout.test.tsx';
    const text = `${styled('gap', "'12px'")}export const B = () => <button>Save</button>;\n`;
    expect(rules(check(file, text))).toEqual(['spacing', 'button']);
  });
});

describe('checkRendererAllowlist', () => {
  const files: Record<string, string> = {
    'src/renderer/plugins/PluginCardSlot.tsx': 'export function PluginCardSlot() { return null; }\n',
    'src/renderer/plugins/List.tsx': 'function RowButton() { return null; }\n',
  };
  const readFile = (file: string): string | undefined => files[file];

  it('names each entry whose file is missing or does not declare the component', () => {
    const allowlist: RendererStyleAllowlist = {
      folders: [],
      components: [
        { file: 'src/renderer/plugins/PluginCardSlot.tsx', component: 'SlotRow' },
        { file: 'src/renderer/plugins/Gone.tsx', component: 'RowButton' },
        { file: 'src/renderer/plugins/List.tsx', component: 'RowButton' },
      ],
    };
    expect(checkRendererAllowlist(allowlist, readFile)).toEqual([
      {
        rule: 'stale-allowlist',
        file: 'src/renderer/plugins/PluginCardSlot.tsx',
        line: 1,
        message: expect.stringContaining('src/renderer/plugins/PluginCardSlot.tsx SlotRow'),
      },
      {
        rule: 'stale-allowlist',
        file: 'src/renderer/plugins/Gone.tsx',
        line: 1,
        message: expect.stringContaining('src/renderer/plugins/Gone.tsx RowButton'),
      },
    ]);
  });
});

describe('checkRendererStyles', () => {
  const slotRow = `function SlotRow() {
  return <button>Open</button>;
}
`;
  const allowlist: RendererStyleAllowlist = {
    folders: [],
    components: [{ file: 'src/renderer/plugins/PluginCardSlot.tsx', component: 'SlotRow' }],
  };
  const sources = [
    { file: 'fixture/plugins/PluginCardSlot.tsx', text: slotRow },
    { file: 'fixture/styles/extra.css', text: 'a { gap: 12px; }' },
  ];

  it('reports a stale entry and lets it exempt nothing', () => {
    const readFile = (file: string): string | undefined =>
      file === 'src/renderer/plugins/PluginCardSlot.tsx' ? 'export function PluginCardSlot() {}\n' : undefined;
    expect(rules(checkRendererStyles(sources, 'fixture', readFile, allowlist))).toEqual(['stale-allowlist', 'button']);
  });

  it('lets a live entry exempt its component, judging scanned files as if under src/renderer', () => {
    const readFile = (file: string): string | undefined =>
      file === 'src/renderer/plugins/PluginCardSlot.tsx' ? slotRow : undefined;
    expect(checkRendererStyles(sources, 'fixture', readFile, allowlist)).toEqual([]);
  });

  it('checks a test file, while the older rules still skip it', () => {
    const file = 'fixture/components/repoCard/pluginSlot.layout.test.tsx';
    const text = `${styled('gap', "'12px'")}export const B = () => <button>Save</button>;\nwindow.open('x');\n`;
    const noFiles = (): undefined => undefined;
    expect(rules(checkRendererStyles([{ file, text }], 'fixture', noFiles, { folders: [], components: [] }))).toEqual([
      'spacing',
      'button',
    ]);
    expect(findViolations([{ file, text }], 'fixture')).toEqual([]);
    // The same text outside a test breaks the window.open rule.
    expect(findViolations([{ file: 'fixture/components/repoCard/Slot.tsx', text }], 'fixture')).toEqual([
      expect.objectContaining({ message: expect.stringContaining('window.open') }),
    ]);
  });

  it(`takes the component-size tokens from ${TOKENS_FILE} and keeps each source's own path`, () => {
    const text = `${styled('padding', "'var(--size-icon-glyph)'")}${styled('gap', "'var(--size-other)'").replace(/styles|Box/g, 'x$&')}`;
    const readFile = (file: string): string | undefined => (file === TOKENS_FILE ? TOKENS : undefined);
    expect(checkRendererStyles([{ file: 'fixture/views/V.tsx', text }], 'fixture', readFile, { folders: [], components: [] })).toEqual([
      expect.objectContaining({ rule: 'spacing', file: 'fixture/views/V.tsx', message: expect.stringContaining('--size-other') }),
    ]);
  });
});

describe('formatRendererViolation', () => {
  it.each([
    ['spacing', 'warning'],
    ['heading', 'warning'],
    ['button', 'warning'],
    ['stale-allowlist', 'error'],
    ['card-slot-control-styles', 'error'],
  ] as const)('prints a %s violation as %s with the file, line and rule', (rule, level) => {
    expect(formatRendererViolation({ rule, file: 'src/renderer/A.tsx', line: 7, message: 'm' })).toBe(
      `${level} src/renderer/A.tsx:7 ${rule}: m`,
    );
  });
});
