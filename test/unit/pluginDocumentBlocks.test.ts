// The restricted Markdown parser for plugin documents (ADR-0049 clause 4): one
// row per supported construct, rows showing hostile HTML stays literal text,
// and rows showing images vanish without a trace.

import { describe, expect, it } from 'vitest';
import {
  MAX_NESTING,
  parseDocumentBlocks,
  parseDocumentInlines,
  type DocumentBlock,
  type DocumentInline,
} from '../../src/renderer/plugins/documentBlocks';

const text = (value: string): DocumentInline => ({ type: 'text', text: value });
const code = (value: string): DocumentInline => ({ type: 'code', text: value });
const bold = (...content: DocumentInline[]): DocumentInline => ({ type: 'bold', content });
const italic = (...content: DocumentInline[]): DocumentInline => ({ type: 'italic', content });
const link = (href: string, ...content: DocumentInline[]): DocumentInline => ({ type: 'link', href, content });
const paragraph = (...content: DocumentInline[]): DocumentBlock => ({ type: 'paragraph', content });

/** Every link anywhere in the blocks. */
function links(blocks: readonly DocumentBlock[]): DocumentInline[] {
  const found: DocumentInline[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (typeof value === 'object' && value !== null) {
      if ((value as { type?: unknown }).type === 'link') found.push(value as DocumentInline);
      Object.values(value).forEach(visit);
    }
  };
  visit(blocks);
  return found;
}

describe('parseDocumentBlocks: supported constructs', () => {
  it.each<[string, string, DocumentBlock[]]>([
    [
      'headings keep their level from 1 to 6',
      '# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six ###',
      [1, 2, 3, 4, 5, 6].map((level) => ({
        type: 'heading',
        level: level as 1 | 2 | 3 | 4 | 5 | 6,
        content: [text(['One', 'Two', 'Three', 'Four', 'Five', 'Six'][level - 1]!)],
      })),
    ],
    ['a paragraph joins its lines', 'First line\nsecond line.\n\nNext.', [paragraph(text('First line second line.')), paragraph(text('Next.'))]],
    [
      'a bullet list',
      '- one\n- two',
      [{ type: 'list', ordered: false, items: [[paragraph(text('one'))], [paragraph(text('two'))]] }],
    ],
    [
      'a numbered list with a nested bullet list',
      '1. one\n   - inner\n2. two',
      [
        {
          type: 'list',
          ordered: true,
          items: [
            [paragraph(text('one')), { type: 'list', ordered: false, items: [[paragraph(text('inner'))]] }],
            [paragraph(text('two'))],
          ],
        },
      ],
    ],
    ['a fenced code block with its language', '```ts\nconst a = 1;\n  b();\n```', [{ type: 'code', text: 'const a = 1;\n  b();', language: 'ts' }]],
    ['a fenced code block with no language', '~~~\nplain\n~~~', [{ type: 'code', text: 'plain' }]],
    [
      'a table, with short rows padded and long rows cut to the header',
      '| Name | Count |\n| :--- | ---: |\n| a \\| b | **2** |\n| short |\n| x | y | z |',
      [
        {
          type: 'table',
          header: [[text('Name')], [text('Count')]],
          rows: [
            [[text('a | b')], [bold(text('2'))]],
            [[text('short')], []],
            [[text('x')], [text('y')]],
          ],
        },
      ],
    ],
    ['a header with no pipe is not a table', 'Title\n---', [paragraph(text('Title ---'))]],
    ['a header with no delimiter row is not a table', '| a | b |', [paragraph(text('| a | b |'))]],
    ['a delimiter row with the wrong cell count is not a table', '| a | b |\n| --- |', [paragraph(text('| a | b | | --- |'))]],
    ['a delimiter row with a cell that is not dashes is not a table', '| a | b |\n| --- | x |', [paragraph(text('| a | b | | --- | x |'))]],
    ['bold with stars and underscores', '**a** and __b__', [paragraph(bold(text('a')), text(' and '), bold(text('b')))]],
    ['italics with stars and underscores', '*a* and _b_', [paragraph(italic(text('a')), text(' and '), italic(text('b')))]],
    ['an underscore inside a word stays text', 'id_ed25519_key', [paragraph(text('id_ed25519_key'))]],
    ['bold holding italics', '**a *b* c**', [paragraph(bold(text('a '), italic(text('b')), text(' c')))]],
    ['inline code keeps its markers literal', 'Run `**x** [a](b)` now', [paragraph(text('Run '), code('**x** [a](b)'), text(' now'))]],
    [
      'a block quote holding blocks',
      '> # Note\n> said **this**\n>\n> - item',
      [
        {
          type: 'quote',
          blocks: [
            { type: 'heading', level: 1, content: [text('Note')] },
            paragraph(text('said '), bold(text('this'))),
            { type: 'list', ordered: false, items: [[paragraph(text('item'))]] },
          ],
        },
      ],
    ],
    [
      'a link carries its raw href, not a title',
      'See [the *docs*](https://example.com/a?b=1#c "Title").',
      [paragraph(text('See '), link('https://example.com/a?b=1#c', text('the '), italic(text('docs'))), text('.'))],
    ],
    ['a link keeps a non-https href for main to refuse', '[x](file:///etc/passwd) [y](javascript:alert(1))', [paragraph(link('file:///etc/passwd', text('x')), text(' '), link('javascript:alert(1', text('y')), text(')'))]],
    ['a link with no href is its label as text', '[label]() end', [paragraph(text('label end'))]],
    ['a link with no label shows nothing', 'a[](https://example.com/)b', [paragraph(text('ab'))]],
    ['a mermaid fence', '```mermaid\ngraph TD\n  A-->B\n```', [{ type: 'mermaid', source: 'graph TD\n  A-->B' }]],
    ['a Mermaid fence in another case', '```Mermaid title\nA\n```', [{ type: 'mermaid', source: 'A' }]],
    ['a construct outside the list falls back to text', '---\n\nTitle\n=====', [paragraph(text('---')), paragraph(text('Title ====='))]],
  ])('%s', (_name, markdown, expected) => {
    expect(parseDocumentBlocks(markdown)).toEqual(expected);
  });
});

describe('parseDocumentBlocks: raw HTML stays literal text', () => {
  it.each([
    ['<script>', '<script>alert(1)</script>'],
    ['<img onerror>', '<img src=x onerror=alert(1)>'],
    ['<a href>', '<a href="https://evil.example/">click</a>'],
    ['<iframe>', '<iframe src="https://evil.example/"></iframe>'],
  ])('%s', (_name, html) => {
    expect(parseDocumentBlocks(html)).toEqual([paragraph(text(html))]);
    expect(parseDocumentBlocks(`Before ${html} after`)).toEqual([paragraph(text(`Before ${html} after`))]);
  });
});

describe('parseDocumentBlocks: images', () => {
  it('drops an image with no block and no link', () => {
    const blocks = parseDocumentBlocks('![alt](https://x/y.png)');
    expect(blocks).toEqual([]);
    expect(links(blocks)).toEqual([]);
  });

  it('drops an image and its alt text from a paragraph', () => {
    expect(parseDocumentBlocks('a ![alt](https://x/y.png) b')).toEqual([paragraph(text('a  b'))]);
  });

  it('never turns an image wrapped in a link into a link', () => {
    const blocks = parseDocumentBlocks('[![alt](https://x/y.png)](https://x/)');
    expect(links(blocks)).toEqual([]);
    expect(blocks).toEqual([paragraph(text('[](https://x/)'))]);
  });
});

describe('parseDocumentBlocks: nesting', () => {
  it(`keeps quote markers past ${MAX_NESTING} levels as text`, () => {
    let blocks = parseDocumentBlocks('>'.repeat(MAX_NESTING + 2) + ' deep');
    for (let level = 0; level < MAX_NESTING; level++) {
      expect(blocks).toHaveLength(1);
      expect(blocks[0]!.type).toBe('quote');
      blocks = (blocks[0] as Extract<DocumentBlock, { type: 'quote' }>).blocks;
    }
    expect(blocks).toEqual([paragraph(text('>> deep'))]);
  });

  it(`keeps list markers past ${MAX_NESTING} levels as text, and still ends the paragraph at a heading`, () => {
    let blocks = parseDocumentBlocks('>'.repeat(MAX_NESTING) + ' - item\n' + '>'.repeat(MAX_NESTING) + ' # Head');
    for (let level = 0; level < MAX_NESTING; level++) {
      blocks = (blocks[0] as Extract<DocumentBlock, { type: 'quote' }>).blocks;
    }
    expect(blocks).toEqual([paragraph(text('- item')), { type: 'heading', level: 1, content: [text('Head')] }]);
  });
});

describe('parseDocumentInlines', () => {
  it('returns nothing for empty text', () => {
    expect(parseDocumentInlines('')).toEqual([]);
  });
});

describe('parseDocumentInlines: underscore emphasis rules', () => {
  it.each([
    'see src/main/__tests__/ now',
    'snake_case_name',
    'snake__case__name',
    'src/renderer/__tests__/',
    'a__b__c',
    // An opener or a closer inside a word.
    'x__y__ z',
    'x __y__z',
    'x _y_z',
    'x_y_ z',
    // Before or after a character outside the opener and closer sets.
    'a-__b__-c',
    'a /_b_/ c',
    // Whitespace just inside a run, even behind more underscores.
    '__ a __',
    '__a __',
    '__ a__',
    '_ a _',
    '_a _',
    '_ a_',
    '___ a ___',
  ])('keeps %j as one text inline', (input) => {
    expect(parseDocumentInlines(input)).toEqual([text(input)]);
  });

  it.each<[string, DocumentInline[]]>([
    ['a __bold__ b', [text('a '), bold(text('bold')), text(' b')]],
    ['(__bold__)', [text('('), bold(text('bold')), text(')')]],
    ['__bold__.', [bold(text('bold')), text('.')]],
    ['[__bold__]', [text('['), bold(text('bold')), text(']')]],
    ["'__bold__', __bold__; __bold__: __bold__! __bold__?", [
      text("'"), bold(text('bold')), text("', "), bold(text('bold')), text('; '), bold(text('bold')),
      text(': '), bold(text('bold')), text('! '), bold(text('bold')), text('?'),
    ]],
    ['a _it_ b', [text('a '), italic(text('it')), text(' b')]],
    ['"_it_"', [text('"'), italic(text('it')), text('"')]],
    ['_it_', [italic(text('it'))]],
    ['__a src/__tests__/ b__', [bold(text('a src/__tests__/ b'))]],
    ['___it___', [bold(italic(text('it')))]],
    ['_a_b_', [italic(text('a_b'))]],
  ])('reads %j with its emphasis', (input, expected) => {
    expect(parseDocumentInlines(input)).toEqual(expected);
  });

  it.each<[string, DocumentInline[]]>([
    ['a **bold** b', [text('a '), bold(text('bold')), text(' b')]],
    ['a *it* b', [text('a '), italic(text('it')), text(' b')]],
    ['a `x__y__z` b', [text('a '), code('x__y__z'), text(' b')]],
    ['a**b**c', [text('a'), bold(text('b')), text('c')]],
  ])('reads %j as before', (input, expected) => {
    expect(parseDocumentInlines(input)).toEqual(expected);
  });
});

describe('parseDocumentInlines code spans', () => {
  it.each<[string, DocumentInline[]]>([
    ['(` ``` `)', [text('('), code('```'), text(')')]],
    ['``a`b``', [code('a`b')]],
    ['x `` ` `` y', [text('x '), code('`'), text(' y')]],
    ['``a``b`', [code('a'), text('b`')]],
    ['`a``b`', [code('a``b')]],
    ['`  a  `', [code(' a ')]],
    ['` `', [code(' ')]],
    ['` a`', [code(' a')]],
    ['`a\nb`', [code('a b')]],
  ])('reads %j', (input, expected) => {
    expect(parseDocumentInlines(input)).toEqual(expected);
  });

  it.each(['a `b c', 'a ``b` c', '``', '```a``'])('keeps the unclosed run in %j as text', (input) => {
    expect(parseDocumentInlines(input)).toEqual([text(input)]);
  });

  it('parses emphasis after an unclosed run', () => {
    expect(parseDocumentInlines('a ` **b**')).toEqual([text('a ` '), bold(text('b'))]);
  });
});
