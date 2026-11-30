// @vitest-environment jsdom

import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { getMarkdown, noteExtensions } from './extensions';

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function load(markdown: string): Editor {
  editor = new Editor({ extensions: noteExtensions(), content: markdown, injectCSS: false });
  return editor;
}

const roundTrip = (markdown: string) => getMarkdown(load(markdown));

describe('Markdown round trip', () => {
  it.each([
    { element: 'bold', markdown: 'Some **bold** text' },
    { element: 'italic', markdown: 'Some *italic* text' },
    { element: 'heading 1', markdown: '# Title' },
    { element: 'heading 2', markdown: '## Section' },
    { element: 'heading 3', markdown: '### Part' },
    { element: 'bulleted list', markdown: '- one\n- two' },
    { element: 'numbered list', markdown: '1. one\n2. two' },
    { element: 'checkboxes', markdown: '- [ ] todo\n- [x] done' },
    { element: 'link', markdown: 'See [the docs](https://example.com/docs)' },
    { element: 'autolink', markdown: 'Mail <mailto:me@example.com>' },
    { element: 'bold after a line break', markdown: 'one\n**- two**' },
    { element: 'inline code', markdown: 'Run `pnpm test` first' },
    { element: 'code block', markdown: '```ts\nconst a = 1;\n```' },
    { element: 'mixed', markdown: '# Plan\n\nFix **the** build:\n\n- [ ] lint\n- [x] test\n\nThen `ship`.' },
  ])('keeps $element unchanged', ({ markdown }) => {
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it.each(['Fix the build', 'Fix the build\nthen release', 'first\n\nsecond'])(
    'keeps the plain-text note %j unchanged',
    (text) => {
      expect(roundTrip(text)).toBe(text);
    },
  );

  it('shows each line of a plain-text note on its own line', () => {
    expect(load('one\ntwo').getHTML()).toBe('<p>one<br>two</p>');
  });

  it.each(['# not a heading', '- not a list', '+ not a list', '> not a quote', '1. not a list', '2) not a list', '===', '---'])(
    'keeps %j after a line break as text',
    (line) => {
      const first = load('');
      first.commands.setContent(
        {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: line }],
            },
          ],
        },
        { emitUpdate: false },
      );
      const markdown = getMarkdown(first);
      const before = first.getJSON();
      first.destroy();
      expect(load(markdown).getJSON()).toEqual(before);
    },
  );

  const text = (value: string) => ({ type: 'text', text: value });
  const hardBreak = { type: 'hardBreak' };

  it.each([
    { name: 'two breaks in a row', content: [text('one'), hardBreak, hardBreak, text('two')] },
    { name: 'three breaks in a row', content: [text('one'), hardBreak, hardBreak, hardBreak, text('two')] },
    { name: 'a leading break', content: [hardBreak, text('one')] },
    { name: 'two leading breaks', content: [hardBreak, hardBreak, text('# one')] },
    { name: 'a break after bold text', content: [{ ...text('one'), marks: [{ type: 'bold' }] }, hardBreak, text('two')] },
  ])('keeps $name in a paragraph after a reload', ({ content }) => {
    for (const wrap of [
      (paragraph: object) => [paragraph],
      (paragraph: object) => [{ type: 'bulletList', content: [{ type: 'listItem', content: [paragraph] }] }],
    ]) {
      const first = load('');
      first.commands.setContent({ type: 'doc', content: wrap({ type: 'paragraph', content }) }, { emitUpdate: false });
      const before = first.getJSON();
      const markdown = getMarkdown(first);
      first.destroy();
      expect(load(markdown).getJSON()).toEqual(before);
    }
  });

  it('writes a break in a heading as a space, since a heading is one line', () => {
    const first = load('');
    first.commands.setContent(
      {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 2 }, content: [text('one'), hardBreak, text('two')] },
          { type: 'paragraph', content: [text('three')] },
        ],
      },
      { emitUpdate: false },
    );
    expect(getMarkdown(first)).toBe('## one two\n\nthree');
  });

  it.each(['&lt;b&gt;', '&amp;', 'Tom & Jerry', '&#60;', '&copy; 2026', 'a < b && c > d'])(
    'keeps typed text %j as text after a reload',
    (typed) => {
      const first = load('');
      first.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [text(typed)] }] }, { emitUpdate: false });
      const markdown = getMarkdown(first);
      first.destroy();
      expect(load(markdown).getText()).toBe(typed);
    },
  );

  it.each(['<https://example.com/?a=1&b=2>', '<https://example.com/a_b*c>','`a &amp; b`', '```\n&lt; & >\n```'])(
    'keeps %j unchanged, since autolinks and code need no escaping',
    (markdown) => {
      expect(roundTrip(markdown)).toBe(markdown);
    },
  );

  it('drops a line break at the end of a paragraph, since nothing follows it', () => {
    const loaded = load('');
    loaded.commands.setContent(
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }] }] },
      { emitUpdate: false },
    );
    expect(getMarkdown(loaded)).toBe('one');
  });

  it('leaves a line break inside a list item in that item', () => {
    expect(roundTrip('- one\n  two\n- three')).toBe('- one\n  two\n- three');
  });

  it('builds each element as a real node or mark, not as text', () => {
    const html = load(
      '# H\n\n**b** *i* `c` [l](https://example.com)\n\n- a\n\n1. n\n\n- [x] t\n\n```\ncode\n```',
    ).getHTML();
    for (const tag of ['<h1>', '<strong>', '<em>', '<code>', '<a ', '<ul ', '<ol ', 'data-type="taskList"', '<pre>']) {
      expect(html).toContain(tag);
    }
  });

  it('parses raw HTML as text, so it never renders', () => {
    const loaded = load('<script>alert(1)</script> <b>bold</b>');
    expect(loaded.getHTML()).not.toMatch(/<script|<b>/);
    expect(loaded.getText()).toBe('<script>alert(1)</script> <b>bold</b>');
  });

  it('turns an image into a link and never makes an img', () => {
    const html = load('![logo](https://example.com/logo.png)').getHTML();
    expect(html).not.toContain('<img');
    expect(html).toContain('<a ');
    expect(html).toContain('href="https://example.com/logo.png"');
  });
});
