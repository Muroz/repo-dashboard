// @vitest-environment jsdom

import './testDom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteLinksApi } from '../../shared/types';
import { LINK_SCHEME_MESSAGE, NoteEditor } from './NoteEditor';
import { NoteLinksProvider } from './NoteLinks';

afterEach(cleanup);

function renderEditor(initialText = '', links?: NoteLinksApi) {
  const onChange = vi.fn<(markdown: string) => void>();
  const onBlur = vi.fn();
  const ui = <NoteEditor initialText={initialText} label="app" onChange={onChange} onBlur={onBlur} />;
  render(links === undefined ? ui : <NoteLinksProvider value={links}>{ui}</NoteLinksProvider>);
  return { onChange, onBlur, last: () => onChange.mock.lastCall?.[0] };
}

const editorElement = () => screen.getByRole('textbox', { name: 'Note for app' });
const editor = () => (editorElement() as HTMLElement & { editor: Editor }).editor;
const selectAll = () => act(() => void editor().commands.selectAll());
const tool = (name: string) => screen.getByRole('button', { name });
const urlField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'URL' });
// ProseMirror binds `Mod` to Cmd on a Mac and to Ctrl elsewhere, and jsdom is not a Mac.
const mod = (key: string) => fireEvent.keyDown(editorElement(), { key, ctrlKey: true });

describe('NoteEditor toolbar', () => {
  it.each([
    { name: 'Bold', markdown: '**word**' },
    { name: 'Italic', markdown: '*word*' },
    { name: 'Heading 1', markdown: '# word' },
    { name: 'Heading 2', markdown: '## word' },
    { name: 'Heading 3', markdown: '### word' },
    { name: 'Bulleted list', markdown: '- word' },
    { name: 'Numbered list', markdown: '1. word' },
    { name: 'Checklist', markdown: '- [ ] word' },
    { name: 'Inline code', markdown: '`word`' },
    { name: 'Code block', markdown: '```\nword\n```' },
  ])('$name writes $markdown and shows as pressed', ({ name, markdown }) => {
    const { last } = renderEditor('word');
    selectAll();
    expect(tool(name).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(tool(name));
    expect(last()).toBe(markdown);
    expect(tool(name).getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps the selection when a tool is pressed', () => {
    renderEditor('word');
    expect(fireEvent.mouseDown(tool('Bold'))).toBe(false);
  });

  // Toolbar toggles stay native buttons with their own style, not the shared
  // Button pattern the link field's Apply and Cancel use (ADR-0076 clause 8).
  it('keeps every toggle, Link included, a native button with aria-pressed, its mouse-down guard and its own style', () => {
    renderEditor('word');
    const toggles = [...screen.getByRole('toolbar', { name: 'Formatting for app' }).querySelectorAll('button')];
    expect(toggles.map((button) => button.getAttribute('aria-label'))).toContain('Link');
    const link = tool('Link');
    fireEvent.click(link);
    const applyClass = screen.getByRole('button', { name: 'Apply' }).className;
    for (const button of toggles) {
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('aria-pressed')).toBe('false');
      expect(fireEvent.mouseDown(button)).toBe(false);
      expect(button.className).not.toBe(applyClass);
    }
    // Inactive toggles share one class list, so none moved onto a different style.
    expect(new Set(toggles.map((button) => button.className)).size).toBe(1);
  });
});

describe('NoteEditor shortcuts', () => {
  it('Mod-B makes bold and Mod-I italic', () => {
    const { last } = renderEditor('word');
    selectAll();
    mod('b');
    expect(last()).toBe('**word**');
    mod('i');
    expect(last()).toBe('***word***');
  });

  it('Mod-K opens the link field with the current link', () => {
    renderEditor('[docs](https://example.com/docs)');
    act(() => void editor().commands.setTextSelection(2));
    mod('k');
    expect(urlField().value).toBe('https://example.com/docs');
  });
});

describe('NoteEditor links', () => {
  it('turns the selection into a link on Enter', () => {
    const { last } = renderEditor('docs');
    selectAll();
    fireEvent.click(tool('Link'));
    expect(urlField().value).toBe('');
    fireEvent.change(urlField(), { target: { value: ' https://example.com ' } });
    fireEvent.keyDown(urlField(), { key: 'Enter' });
    expect(last()).toBe('[docs](https://example.com)');
    expect(screen.queryByRole('textbox', { name: 'URL' })).toBeNull();
  });

  it('inserts the URL as the link text when nothing is selected', () => {
    const { last } = renderEditor('');
    mod('k');
    fireEvent.change(urlField(), { target: { value: 'mailto:me@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    // A link whose text is its URL is written as a Markdown autolink.
    expect(last()).toBe('<mailto:me@example.com>');
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com', 'example.com'])(
    'refuses %s and keeps the field open',
    (url) => {
      const { onChange } = renderEditor('docs');
      selectAll();
      mod('k');
      fireEvent.change(urlField(), { target: { value: url } });
      fireEvent.keyDown(urlField(), { key: 'Enter' });
      expect(screen.getByRole('alert').textContent).toBe(LINK_SCHEME_MESSAGE);
      expect(urlField().getAttribute('aria-invalid')).toBe('true');
      expect(onChange).not.toHaveBeenCalled();

      // Typing again clears the message.
      fireEvent.change(urlField(), { target: { value: 'https://example.com' } });
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('removes the link when the URL is emptied', () => {
    const { last } = renderEditor('[docs](https://example.com)');
    act(() => void editor().commands.setTextSelection(2));
    mod('k');
    fireEvent.change(urlField(), { target: { value: '' } });
    fireEvent.keyDown(urlField(), { key: 'Enter' });
    expect(last()).toBe('docs');
  });

  it('closes the field on Escape or Cancel without changing the note', () => {
    const { onChange } = renderEditor('docs');
    mod('k');
    const escape = fireEvent.keyDown(urlField(), { key: 'Escape' });
    expect(escape).toBe(false);
    expect(screen.queryByRole('textbox', { name: 'URL' })).toBeNull();

    mod('k');
    fireEvent.keyDown(urlField(), { key: 'a' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox', { name: 'URL' })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('changes the URL of the link at the cursor', () => {
    const { last } = renderEditor('[docs](https://a.example)');
    act(() => void editor().commands.setTextSelection(2));
    mod('k');
    fireEvent.change(urlField(), { target: { value: 'https://b.example' } });
    fireEvent.keyDown(urlField(), { key: 'Enter' });
    expect(last()).toBe('[docs](https://b.example)');
  });

  it.each([
    { click: 'Cmd-click', modifiers: { metaKey: true } },
    { click: 'Ctrl-click', modifiers: { ctrlKey: true } },
  ])('opens an allowed link through the bridge on $click, and never navigates', ({ modifiers }) => {
    const links = { openNoteLink: vi.fn(async () => ({ ok: true as const })) };
    renderEditor('[docs](https://example.com/docs)', links);
    const anchor = editorElement().querySelector('a')!;
    expect(fireEvent.click(anchor, modifiers)).toBe(false);
    expect(links.openNoteLink).toHaveBeenCalledWith('https://example.com/docs');
  });

  it('places the cursor on a plain click on a link, without opening it or navigating', () => {
    const links = { openNoteLink: vi.fn(async () => ({ ok: true as const })) };
    renderEditor('[docs](https://example.com/docs)', links);
    const anchor = editorElement().querySelector('a')!;
    expect(fireEvent.click(anchor)).toBe(false);
    expect(links.openNoteLink).not.toHaveBeenCalled();
  });
});

describe('NoteEditor events', () => {
  it('reports no change for a note the user only opened', () => {
    const { onChange } = renderEditor('Plain  text\n\n\nwith *odd* spacing');
    act(() => void editor().commands.focus('end'));
    act(() => void editor().commands.setTextSelection(1));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports a blur', () => {
    const { onBlur } = renderEditor('x');
    fireEvent.blur(editorElement());
    expect(onBlur).toHaveBeenCalled();
  });
});
