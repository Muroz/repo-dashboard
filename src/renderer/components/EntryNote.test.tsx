// @vitest-environment jsdom

import '../notes/testDom';
import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_NOTE_LENGTH, type NoteSaveResult } from '../../shared/types';
import type { NotesState } from '../hooks/useNotes';
import { noteDialogStyles } from '../notes/NoteDialog';
import { EntryNote, NotesProvider, PREVIEW_LENGTH, notePreview } from './EntryNote';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderNote(texts: Record<string, string> = {}, overrides: Partial<NotesState> = {}) {
  const save = vi.fn<NotesState['save']>(async () => ({ ok: true, note: null }));
  const notes: NotesState = { status: 'ready', texts: new Map(Object.entries(texts)), save, ...overrides };
  render(
    <NotesProvider value={notes}>
      <EntryNote realpath="/code/app" label="app" />
    </NotesProvider>,
  );
  return { save: (overrides.save ?? save) as typeof save };
}

const toggle = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(Add|Edit|Close) note for app$/ });
const viewButton = () => screen.queryByRole('button', { name: 'View note for app' });
const editorElement = () => screen.getByRole('textbox', { name: 'Note for app' });
// Tiptap puts its editor on the element it edits. Its commands run real
// transactions, as typing does.
const editor = () => (editorElement() as HTMLElement & { editor: Editor }).editor;
const type = (text: string) => act(() => void editor().commands.insertContent(text));
const replaceAll = (text: string) => act(() => void editor().commands.setContent(text, { emitUpdate: true }));
const settle = () => act(async () => {});

describe('notePreview', () => {
  it('returns the first non-blank line, trimmed', () => {
    expect(notePreview('\n  \n  first line  \nsecond')).toBe('first line');
  });

  it('drops Markdown syntax', () => {
    expect(notePreview('# **Fix** the `build` in [CI](https://ci.example.com)')).toBe('Fix the build in CI');
  });

  it('cuts a long line with an ellipsis', () => {
    const preview = notePreview('x'.repeat(200));
    expect(preview).toHaveLength(PREVIEW_LENGTH);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('is empty for a blank note', () => {
    expect(notePreview('  \n\t\n')).toBe('');
  });
});

describe('EntryNote', () => {
  it('shows no preview, no View button and an Add button when the entry has no note', () => {
    renderNote();
    expect(screen.queryByTestId('note-preview')).toBeNull();
    expect(viewButton()).toBeNull();
    expect(toggle().textContent).toBe('Add note');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the first line and an icon when the entry has a note, and no editor', () => {
    renderNote({ '/code/app': 'Fix the build\nthen release' });
    expect(screen.getByTestId('note-preview').textContent).toBe('Fix the build');
    expect(screen.getByTestId('note-icon')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows the first line of a Markdown note as plain text, without Markdown symbols', () => {
    renderNote({ '/code/app': '## **Release** `v2` [notes](https://example.com)\n\n- [ ] tag it' });
    const preview = screen.getByTestId('note-preview');
    expect(preview.textContent).toBe('Release v2 notes');
    expect(preview.querySelector('strong, code, a, h2')).toBeNull();
  });

  it('shows no preview and no View button for a note that is only whitespace', () => {
    renderNote({ '/code/app': '   \n' });
    expect(screen.queryByTestId('note-preview')).toBeNull();
    expect(viewButton()).toBeNull();
  });

  it('expands into a rich text editor holding the rendered note, and collapses back to the preview', () => {
    renderNote({ '/code/app': '# Fix the build' });
    const region = screen.getByTestId('note-editor-region');
    expect(toggle().getAttribute('aria-controls')).toBe(region.id);
    expect(toggle().nextElementSibling).toBe(region);
    expect(region.hasAttribute('inert')).toBe(true);

    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(region.hasAttribute('inert')).toBe(false);
    expect(region.contains(editorElement())).toBe(true);
    expect(editorElement().querySelector('h1')?.textContent).toBe('Fix the build');
    expect(screen.getByRole('toolbar', { name: 'Formatting for app' })).toBeTruthy();
    expect(screen.queryByTestId('note-preview')).toBeNull();
    expect(viewButton()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    // The editor stays in the closed, inert region, so the region collapses with it.
    expect(region.hasAttribute('inert')).toBe(true);
    expect(screen.getByTestId('note-preview').textContent).toBe('Fix the build');
  });

  it('opens the editor on the saved text each time, not on what it held when it closed', () => {
    renderNote({ '/code/app': 'first' });
    fireEvent.click(toggle());
    act(() => void editor().commands.focus('end'));
    type(' draft');
    fireEvent.click(toggle());
    expect(editor().getText()).toBe('first draft');

    // This provider never updates its texts, so the stored note is still the old one.
    fireEvent.click(toggle());
    expect(editor().getText()).toBe('first');
  });

  it('shows no editor before the first open', () => {
    renderNote({ '/code/app': 'first' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('never saves a note the user opened and closed without editing', () => {
    vi.useFakeTimers();
    const text = 'Plain *text*  with odd   spacing\n\n\n\n- and a list\n* mixed markers';
    const { save } = renderNote({ '/code/app': text });
    fireEvent.click(toggle());
    act(() => void editor().commands.focus('start'));
    fireEvent.blur(editorElement());
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    fireEvent.click(toggle());
    expect(save).not.toHaveBeenCalled();
  });

  it('saves Markdown after typing stops, not on each keystroke', () => {
    vi.useFakeTimers();
    const { save } = renderNote();
    fireEvent.click(toggle());
    for (const text of ['a', 'b', 'c']) {
      type(text);
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }
    act(() => void editor().chain().selectAll().toggleBold().run());
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(save).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('/code/app', '**abc**');
  });

  it('saves at once on blur', () => {
    const { save } = renderNote();
    fireEvent.click(toggle());
    type('quick');
    fireEvent.blur(editorElement());
    expect(save).toHaveBeenCalledWith('/code/app', 'quick');
  });

  it('saves at once when the note closes', () => {
    const { save } = renderNote({ '/code/app': 'one' });
    fireEvent.click(toggle());
    act(() => void editor().commands.focus('end'));
    type(' two');
    fireEvent.click(toggle());
    expect(save).toHaveBeenCalledWith('/code/app', 'one two');
  });

  it('counts MAX_NOTE_LENGTH on the Markdown, and saves nothing longer', () => {
    vi.useFakeTimers();
    const { save } = renderNote();
    fireEvent.click(toggle());
    // The text fits, but its Markdown is four characters longer.
    const text = 'x'.repeat(MAX_NOTE_LENGTH - 2);
    replaceAll(text);
    act(() => void editor().chain().selectAll().toggleBold().run());
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole('alert').textContent).toMatch(/too long/);
    expect(save.mock.calls).toEqual([['/code/app', text]]);

    // At exactly the limit it saves, and the message goes away.
    replaceAll(`**${'x'.repeat(MAX_NOTE_LENGTH - 4)}**`);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![1]).toHaveLength(MAX_NOTE_LENGTH);
  });

  it('clears the too-long message when the note closes', () => {
    renderNote();
    fireEvent.click(toggle());
    replaceAll('x'.repeat(MAX_NOTE_LENGTH + 1));
    expect(screen.getByRole('alert').textContent).toMatch(/too long/);
    fireEvent.click(toggle());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    { result: { ok: false, code: 'UNKNOWN_REPO' } as const, message: /not in the current scan/ },
    // The limit is at most `MAX_NOTE_LENGTH` (20,000) characters, a note of
    // that length included, so the message says "or fewer".
    {
      result: { ok: false, code: 'TOO_LONG' } as const,
      message: new RegExp(`too long.*Keep it to ${MAX_NOTE_LENGTH} characters or fewer\\.`),
    },
    { result: { ok: false, code: 'FAILED' } as const, message: /Could not save/ },
  ])('shows why a save failed: $result.code', async ({ result, message }) => {
    renderNote({}, { save: vi.fn(async () => result) });
    fireEvent.click(toggle());
    type('x');
    fireEvent.blur(editorElement());
    await settle();
    expect(screen.getByRole('alert').textContent).toMatch(message);
  });

  it('shows a failure message when the save call rejects, and clears it after a good save', async () => {
    const save = vi
      .fn<NotesState['save']>()
      .mockRejectedValueOnce(new Error('ipc down'))
      .mockResolvedValueOnce({ ok: true, note: null });
    renderNote({}, { save });
    fireEvent.click(toggle());
    type('x');
    fireEvent.blur(editorElement());
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('Could not save the note.');

    type('y');
    fireEvent.blur(editorElement());
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the message from the newest save when an older one finishes last', async () => {
    let finishFirst!: (result: NoteSaveResult) => void;
    const save = vi
      .fn<NotesState['save']>()
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce({ ok: true, note: null });
    renderNote({}, { save });
    fireEvent.click(toggle());
    type('one');
    fireEvent.blur(editorElement());
    type('two');
    fireEvent.blur(editorElement());
    await settle();
    await act(async () => finishFirst({ ok: false, code: 'FAILED' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['loading', 'error'] as const)('disables the toggle while notes are %s', (status) => {
    renderNote({}, { status });
    expect(toggle().disabled).toBe(true);
  });

  it('throws without a NotesProvider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<EntryNote realpath="/code/app" label="app" />)).toThrow('NotesProvider');
  });
});

describe('the View note dialog', () => {
  const longNote = `# Release plan\n\n${Array.from({ length: 60 }, (_, i) => `- [ ] step ${i + 1}`).join('\n')}\n\nLast line.`;

  const dialog = () => screen.getByRole('dialog', { name: 'Note for app' });

  it('shows the whole note rendered, in a scrollable body', () => {
    renderNote({ '/code/app': longNote });
    fireEvent.click(viewButton()!);
    const body = within(dialog()).getByTestId('note-dialog-body');
    expect(body.querySelector('h1')?.textContent).toBe('Release plan');
    expect(body.querySelectorAll('li input[type="checkbox"]')).toHaveLength(60);
    expect(body.textContent).toContain('Last line.');
    // jsdom applies no StyleX CSS, so check that the body carries the scrolling style.
    expect(body.className).toBe(stylex.props(noteDialogStyles.body).className);
  });

  it('closes on Escape and leaves the card collapsed', () => {
    renderNote({ '/code/app': longNote });
    fireEvent.click(viewButton()!);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Close', () => {
    renderNote({ '/code/app': longNote });
    fireEvent.click(viewButton()!);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Edit closes the dialog and opens the card in edit mode', () => {
    renderNote({ '/code/app': longNote });
    fireEvent.click(viewButton()!);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    const region = screen.getByTestId('note-editor-region');
    expect(region.hasAttribute('inert')).toBe(false);
    expect(region.contains(editorElement())).toBe(true);
    expect(editorElement().querySelector('h1')?.textContent).toBe('Release plan');
  });

  it('Edit reopens the editor on the saved note, not on an earlier unsaved draft', () => {
    renderNote({ '/code/app': 'first' });
    fireEvent.click(toggle());
    act(() => void editor().commands.focus('end'));
    type(' draft');
    fireEvent.click(toggle());

    // This provider never updates its texts, so the stored note is still the old one.
    fireEvent.click(viewButton()!);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('note-editor-region').hasAttribute('inert')).toBe(false);
    expect(editor().getText()).toBe('first');
  });
});
