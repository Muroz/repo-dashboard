import { describe, expect, it } from 'vitest';
import { isAllowedExternalUrl, toPlainFirstLine } from './markdown';

describe('toPlainFirstLine', () => {
  it.each([
    { markdown: 'Plain text', plain: 'Plain text' },
    { markdown: '\n  \n  first  \nsecond', plain: 'first' },
    { markdown: '# Heading', plain: 'Heading' },
    { markdown: '### Small heading', plain: 'Small heading' },
    { markdown: '**bold** and __strong__', plain: 'bold and strong' },
    { markdown: '*italic* and _em_', plain: 'italic and em' },
    { markdown: 'keep snake_case_names and 2 * 3 * 4', plain: 'keep snake_case_names and 2 * 3 * 4' },
    { markdown: '~~gone~~ text', plain: 'gone text' },
    { markdown: 'Run `pnpm test`', plain: 'Run pnpm test' },
    { markdown: 'See [the docs](https://example.com)', plain: 'See the docs' },
    { markdown: '![logo](https://example.com/logo.png)', plain: 'logo' },
    { markdown: 'Mail <mailto:me@example.com>', plain: 'Mail mailto:me@example.com' },
    { markdown: '- item', plain: 'item' },
    { markdown: '* item', plain: 'item' },
    { markdown: '12. item', plain: 'item' },
    { markdown: '- [ ] todo', plain: 'todo' },
    { markdown: '- [x] done', plain: 'done' },
    { markdown: '> quoted', plain: 'quoted' },
    { markdown: '```ts\nconst a = 1;\n```', plain: 'const a = 1;' },
    { markdown: '---\nafter the rule', plain: 'after the rule' },
    { markdown: '#\n\nreal text', plain: 'real text' },
    { markdown: '\\*not emphasis\\* and \\# sign', plain: '*not emphasis* and # sign' },
    { markdown: '&lt;script&gt; &amp; more', plain: '<script> & more' },
    { markdown: '', plain: '' },
    { markdown: '   \n\t\n', plain: '' },
  ])('turns $markdown into $plain', ({ markdown, plain }) => {
    expect(toPlainFirstLine(markdown)).toBe(plain);
  });
});

describe('isAllowedExternalUrl', () => {
  it.each(['https://example.com', 'http://localhost:3000/x', 'mailto:me@example.com', 'HTTPS://EXAMPLE.COM'])(
    'allows %s',
    (url) => {
      expect(isAllowedExternalUrl(url)).toBe(true);
    },
  );

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'ftp://example.com',
    'tel:123',
    'app://bundle/index.html',
    'vscode://file/x',
    'data:text/html,hi',
    '/relative',
    '#top',
    'example.com',
    '',
    null,
    undefined,
    42,
  ])('refuses %s', (url) => {
    expect(isAllowedExternalUrl(url)).toBe(false);
  });
});
