import { describe, expect, it } from 'vitest';
import { toFetchHelpBlocks, type FetchHelpBlock } from './fetchHelpBlocks';

const text = (value: string) => ({ kind: 'text', text: value }) as const;
const code = (value: string) => ({ kind: 'code', text: value }) as const;
const paragraph = (...content: ReturnType<typeof text | typeof code>[]): FetchHelpBlock => ({
  kind: 'paragraph',
  content,
});

describe('toFetchHelpBlocks', () => {
  it('reads headings at levels 3 to 6, moving a higher heading down to 3', () => {
    expect(toFetchHelpBlocks('# Top\n\n### Three ###\n\n#### Four\n\n##### Five\n\n###### Six')).toEqual([
      { kind: 'heading', level: 3, content: [text('Top')] },
      { kind: 'heading', level: 3, content: [text('Three')] },
      { kind: 'heading', level: 4, content: [text('Four')] },
      { kind: 'heading', level: 5, content: [text('Five')] },
      { kind: 'heading', level: 6, content: [text('Six')] },
    ]);
  });

  it('joins the lines of a paragraph and keeps inline code as code', () => {
    expect(toFetchHelpBlocks('Run `ssh-add`\nonce.\n\nThen **check** it.')).toEqual([
      paragraph(text('Run '), code('ssh-add'), text(' once.')),
      paragraph(text('Then check it.')),
    ]);
  });

  it('reads a bullet list whose items hold paragraphs and code', () => {
    const markdown = [
      '- **SSH** first:',
      '',
      '  ```sh',
      '  ssh-add key',
      '  ```',
      '',
      '  Then more.',
      '',
      '- Second',
      'continued',
      '',
      'After.',
    ].join('\n');
    expect(toFetchHelpBlocks(markdown)).toEqual([
      {
        kind: 'bulletList',
        items: [
          [paragraph(text('SSH first:')), { kind: 'code', text: 'ssh-add key' }, paragraph(text('Then more.'))],
          [paragraph(text('Second continued'))],
        ],
      },
      paragraph(text('After.')),
    ]);
  });

  it('reads a numbered list apart from a bullet list that follows it', () => {
    expect(toFetchHelpBlocks('1. One\n2) Two `x`\n- Bullet')).toEqual([
      { kind: 'numberedList', items: [[paragraph(text('One'))], [paragraph(text('Two '), code('x'))]] },
      { kind: 'bulletList', items: [[paragraph(text('Bullet'))]] },
    ]);
  });

  it('keeps a fenced code block as written, with any # line inside it', () => {
    expect(toFetchHelpBlocks('~~~\nHost example\n  # not a heading\n\n  [a](b)\n~~~\nText')).toEqual([
      { kind: 'code', text: 'Host example\n  # not a heading\n\n  [a](b)' },
      paragraph(text('Text')),
    ]);
  });

  it('removes an image and leaves no text', () => {
    expect(toFetchHelpBlocks('Before ![a diagram](img/x.png)after')).toEqual([paragraph(text('Before after'))]);
    expect(toFetchHelpBlocks('![only](x.png)\n\nText')).toEqual([paragraph(text('Text'))]);
  });

  it('turns a link into its label and its URL as plain text', () => {
    expect(toFetchHelpBlocks('See [Fetch troubleshooting](#fetch-troubleshooting) and [`docs`](./docs "t").')).toEqual([
      paragraph(text('See Fetch troubleshooting (#fetch-troubleshooting) and '), code('docs'), text(' (./docs).')),
    ]);
  });

  it('leaves link and image syntax inside inline code alone', () => {
    expect(toFetchHelpBlocks('`[a](b) ![c](d)`')).toEqual([paragraph(code('[a](b) ![c](d)'))]);
  });
});
