// @vitest-environment jsdom

import './testDom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteLinksApi, OpenLinkResult } from '../../shared/types';
import { NoteLinksProvider } from './NoteLinks';
import { NoteView } from './NoteView';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderView(text: string, links?: NoteLinksApi) {
  const ui = <NoteView text={text} label="Note" data-testid="view" />;
  const result = render(links === undefined ? ui : <NoteLinksProvider value={links}>{ui}</NoteLinksProvider>);
  return { view: () => screen.getByTestId('view'), rerender: result.rerender };
}

function linksApi(result: Promise<OpenLinkResult> = Promise.resolve({ ok: true })) {
  return { openNoteLink: vi.fn(() => result) };
}

describe('NoteView', () => {
  it('renders the Markdown read-only', () => {
    const { view } = renderView('# Plan\n\n**bold** *it* `code`\n\n1. one\n\n- [x] done');
    const content = screen.getByLabelText('Note');
    expect(content.getAttribute('contenteditable')).toBe('false');
    expect(view().querySelector('h1')?.textContent).toBe('Plan');
    for (const selector of ['strong', 'em', 'code', 'ol', 'input[type="checkbox"]']) {
      expect(view().querySelector(selector)).not.toBeNull();
    }
  });

  it('shows the new text when the note changes', () => {
    const { view, rerender } = renderView('one');
    rerender(<NoteView text="## two" data-testid="view" />);
    expect(view().querySelector('h2')?.textContent).toBe('two');
  });

  it('renders raw HTML as text, never as elements', () => {
    const { view } = renderView('<script>alert(1)</script>\n\n<img src="https://example.com/x.png" onerror="alert(1)"> <b>b</b>');
    expect(view().querySelector('script, img, b')).toBeNull();
    expect(view().textContent).toContain('<script>alert(1)</script>');
    expect(view().textContent).toContain('<img src="https://example.com/x.png" onerror="alert(1)">');
  });

  it('shows an image link as a link and loads no image', () => {
    const { view } = renderView('![logo](https://example.com/logo.png)');
    expect(view().querySelector('img')).toBeNull();
    const anchor = view().querySelector('a')!;
    expect(anchor.getAttribute('href')).toBe('https://example.com/logo.png');
    expect(anchor.textContent).toBe('logo');
  });
});

describe('NoteView links', () => {
  it.each(['https://example.com/a?b=1', 'http://example.com/', 'mailto:me@example.com'])(
    'opens %s through the bridge and never navigates',
    (url) => {
      const links = linksApi();
      const { view } = renderView(`[link](${url})`, links);
      expect(fireEvent.click(view().querySelector('a')!)).toBe(false);
      expect(links.openNoteLink).toHaveBeenCalledWith(url);
    },
  );

  // Tiptap's Link keeps some other schemes, so the click handler is what stops them.
  it.each(['ftp://example.com/f', 'tel:123', 'app://bundle/index.html', '/relative', '#top'])(
    'does nothing for %s, and still never navigates',
    (url) => {
      const links = linksApi();
      const { view } = renderView(`[link](${url})`, links);
      for (const anchor of view().querySelectorAll('a')) expect(fireEvent.click(anchor)).toBe(false);
      expect(links.openNoteLink).not.toHaveBeenCalled();
    },
  );

  it('ignores clicks that are not on a link', () => {
    const links = linksApi();
    const { view } = renderView('plain', links);
    expect(fireEvent.click(view().querySelector('p')!)).toBe(true);
    expect(links.openNoteLink).not.toHaveBeenCalled();
  });

  it('opens nothing without a NoteLinksProvider', () => {
    const { view } = renderView('[link](https://example.com)');
    expect(fireEvent.click(view().querySelector('a')!)).toBe(false);
  });

  it.each([
    { outcome: 'refuses', result: () => Promise.resolve<OpenLinkResult>({ ok: false, code: 'REFUSED' }) },
    { outcome: 'rejects', result: () => Promise.reject(new Error('ipc down')) },
  ])('logs when main $outcome', async ({ result }) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { view } = renderView('[link](https://example.com)', { openNoteLink: vi.fn(result) });
    fireEvent.click(view().querySelector('a')!);
    await act(async () => {});
    expect(error).toHaveBeenCalledWith('Could not open a link from a note', expect.anything());
  });
});
