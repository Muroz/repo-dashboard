import { describe, expect, it } from 'vitest';
import { pageTitle } from '../../src/renderer/plugins/pageTitle';
import { exampleTaskStatus } from './helpers/exampleTaskPage';

const input = { branch: 'main', env: 'prod' };
const doc = (markdown: string) => ({ type: 'document', markdown });

describe('pageTitle', () => {
  it("takes a first document's heading", () => {
    expect(pageTitle([doc('# Build report\n\nAll green.')], input)).toBe('Build report');
  });

  it('takes the first heading when the document opens with a paragraph', () => {
    expect(pageTitle([doc('Intro.\n\n## Summary\n\n# Later')], input)).toBe('Summary');
  });

  it("takes a first badge's label", () => {
    expect(pageTitle([{ type: 'badge', label: 'Passing', tone: 'success' }], input)).toBe('Passing');
  });

  it('ignores a heading in a second primitive', () => {
    const primitives = [{ type: 'list', groups: [] }, doc('# Second')];
    expect(pageTitle(primitives, input)).toBe('main · prod');
  });

  it.each([
    ['a document with only paragraphs', [doc('One.\n\nTwo.')]],
    ['a document whose heading holds only an image', [doc('# ![logo](x.png)')]],
    ['a list', [{ type: 'list', groups: [{ items: [{ title: 'a' }] }] }]],
    ['a table', [{ type: 'table', columns: ['a'], rows: [['1']] }]],
    ['no primitive', []],
    ['a badge with an empty label', [{ type: 'badge', label: '', tone: 'neutral' }]],
    ['a document without markdown text', [{ type: 'document', markdown: 7 }]],
    ['a badge without a string label', [{ type: 'badge', label: 7 }]],
    ['a primitive that is not an object', [null]],
  ])('joins the input values for %s', (_, primitives) => {
    expect(pageTitle(primitives, input)).toBe('main · prod');
  });

  it("keeps the input's key order", () => {
    const ordered: Record<string, string> = {};
    ordered.b = 'second-key-first';
    ordered.a = 'first-key-second';
    expect(pageTitle([], ordered)).toBe('second-key-first · first-key-second');
  });

  it('returns HTML in a heading as plain text', () => {
    const result = pageTitle([doc('# <b>x</b>')], input);
    expect(typeof result).toBe('string');
    expect(result).toBe('<b>x</b>');
  });

  it.each([
    ['# **y**', '**y**'],
    ['# __y__', '__y__'],
    ['# *y*', '*y*'],
    ['# _y_', '_y_'],
    ['# \\*', '\\*'],
    ['# a *b* `c` [d](https://example.com)', 'a *b* `c` [d](https://example.com)'],
    ['# ![logo](x.png) Report', '![logo](x.png) Report'],
    ['# &amp; &lt;b&gt;', '&amp; &lt;b&gt;'],
    ['#   Padded   ', 'Padded'],
    ['# Plain words', 'Plain words'],
  ])('returns the heading %j verbatim', (markdown, expected) => {
    const result = pageTitle([doc(markdown)], input);
    expect(typeof result).toBe('string');
    expect(result).toBe(expected);
  });

  it.each([
    ['a code block', '```\n# Not this\n```\n\n# Report'],
    ['a block quote', '> # Not this\n\n# Report'],
    ['a list item', '- # Not this\n\n# Report'],
  ])('skips a # line inside %s', (_, markdown) => {
    expect(pageTitle([doc(markdown)], input)).toBe('Report');
  });

  // The heading's raw text is found again by line number, so these rows split
  // lines and expand tabs the way the parser does.
  it.each([
    ['CRLF line ends', 'Intro.\r\n\r\n# Report\r\n'],
    ['CRLF line ends around a code block', '```\r\n# Not this\r\n```\r\n\r\n# Report'],
    ['a tab after the # marker', '#\tReport'],
    ['a tab-indented line before the heading', '\tcode\n\n# Report'],
  ])('maps the heading back to its line with %s', (_, markdown) => {
    expect(pageTitle([doc(markdown)], input)).toBe('Report');
  });

  it('falls back to the input values for a heading with no text', () => {
    expect(pageTitle([doc('# \n\n# Later')], input)).toBe('main · prod');
  });

  it.each(['t-1', 't-2', 't-3'])("takes the heading of the example plugin's walkthrough for task %s", (id) => {
    expect(pageTitle(exampleTaskStatus({ task: id }).primitives, { task: id })).toBe(`Task ${id}`);
  });
});
