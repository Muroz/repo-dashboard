// @vitest-environment jsdom
// DocumentView draws a plugin document with the app's own elements, renders
// plugin strings only as text, and sends a link click to main's openLink
// instead of navigating (ADR-0049 clauses 3, 4 and 6).

import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginsApi } from '../../src/shared/types';
import { DocumentView } from '../../src/renderer/plugins/DocumentView';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const opened = () => vi.fn<PluginsApi['openLink']>().mockResolvedValue({ ok: true });

describe('DocumentView', () => {
  it('sends the raw href to openLink and prevents the default navigation', () => {
    const openLink = opened();
    // Not normalised: the href keeps its escapes, its case and its odd characters.
    const href = 'HTTPS://Example.com/a%20b?q=<x>#Frag';
    render(<DocumentView markdown={`See [the docs](${href}).`} openLink={openLink} />);
    const anchor = screen.getByRole('link', { name: 'the docs' });
    expect(anchor.getAttribute('href')).toBe(href);

    const click = createEvent.click(anchor);
    fireEvent(anchor, click);

    expect(click.defaultPrevented).toBe(true);
    expect(openLink).toHaveBeenCalledTimes(1);
    expect(openLink).toHaveBeenCalledWith(href);
  });

  it('passes a non-https href through unchanged for main to refuse', () => {
    const openLink = vi.fn<PluginsApi['openLink']>().mockResolvedValue({ ok: false, reason: 'REFUSED' });
    render(<DocumentView markdown="[x](file:///etc/passwd)" openLink={openLink} />);
    const anchor = screen.getByRole('link', { name: 'x' });
    const click = createEvent.click(anchor);
    fireEvent(anchor, click);
    expect(click.defaultPrevented).toBe(true);
    expect(openLink).toHaveBeenCalledWith('file:///etc/passwd');
  });

  it('swallows a rejected openLink call', async () => {
    const openLink = vi.fn<PluginsApi['openLink']>().mockRejectedValue(new Error('ipc closed'));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      render(<DocumentView markdown="[x](https://example.com/)" openLink={openLink} />);
      fireEvent.click(screen.getByRole('link', { name: 'x' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(openLink).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('draws each block type with its own element', () => {
    const markdown = [
      '# Title',
      '###### Small',
      '',
      'Some **bold**, *italic* and `code`.',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '',
      '> quoted',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | [x](https://example.com/) |',
      '',
      '```sh',
      'echo hi',
      '```',
      '',
      '```mermaid',
      'graph TD',
      '```',
    ].join('\n');
    const { container } = render(<DocumentView markdown={markdown} openLink={opened()} />);

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Title');
    expect(screen.getByRole('heading', { level: 6 }).textContent).toBe('Small');
    expect(container.querySelector('strong')!.textContent).toBe('bold');
    expect(container.querySelector('em')!.textContent).toBe('italic');
    expect(container.querySelector('p code')!.textContent).toBe('code');
    expect([...container.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['one', 'two']);
    expect(container.querySelector('ol > li')!.textContent).toBe('first');
    expect(container.querySelector('blockquote')!.textContent).toBe('quoted');
    expect([...container.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['A', 'B']);
    expect(container.querySelector('td a')!.getAttribute('href')).toBe('https://example.com/');
    const codes = [...container.querySelectorAll('pre code')].map((element) => element.textContent);
    // Until the app draws diagrams, a mermaid fence shows its source as code.
    expect(codes).toEqual(['echo hi', 'graph TD']);
    expect(screen.getByText('sh')).toBeTruthy();
    expect(screen.getByText('mermaid')).toBeTruthy();
  });

  it('renders raw HTML as text and loads no image', () => {
    const html = '<img src=x onerror=alert(1)><script>alert(2)</script><iframe src="https://x/"></iframe>';
    const { container } = render(
      <DocumentView markdown={`${html}\n\n![alt](https://x/y.png)`} openLink={opened()} />,
    );
    expect(container.querySelector('img, script, iframe')).toBeNull();
    expect(container.querySelector('p')!.textContent).toBe(html);
    expect(container.textContent).not.toContain('alt');
  });
});
