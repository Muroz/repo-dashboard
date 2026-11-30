// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_NOTE_LENGTH, type NoteSaveResult } from '../../shared/types';
import type { NotesState } from '../hooks/useNotes';
import { EntryNote, NotesProvider, PREVIEW_LENGTH, notePreview } from './EntryNote';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderNote(texts: Record<string, string> = {}, overrides: Partial<NotesState> = {}) {
  const save = vi.fn(async (): Promise<NoteSaveResult> => ({ ok: true, note: null }));
  const notes: NotesState = { status: 'ready', texts: new Map(Object.entries(texts)), save, ...overrides };
  render(
    <NotesProvider value={notes}>
      <EntryNote realpath="/code/app" label="app" />
    </NotesProvider>,
  );
  return { save: (overrides.save ?? save) as typeof save };
}

const toggle = () => screen.getByRole<HTMLButtonElement>('button', { name: /note for app$/ });
const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Note for app' });
const settle = () => act(async () => {});

describe('notePreview', () => {
  it('returns the first non-blank line, trimmed', () => {
    expect(notePreview('\n  \n  first line  \nsecond')).toBe('first line');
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
  it('shows no preview and an Add button when the entry has no note', () => {
    renderNote();
    expect(screen.queryByTestId('note-preview')).toBeNull();
    expect(toggle().textContent).toBe('Add note');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the first line and an icon when the entry has a note, and no editor', () => {
    renderNote({ '/code/app': 'Fix the build\nthen release' });
    expect(screen.getByTestId('note-preview').textContent).toBe('Fix the build');
    expect(screen.getByTestId('note-icon')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows no preview for a note that is only whitespace', () => {
    renderNote({ '/code/app': '   \n' });
    expect(screen.queryByTestId('note-preview')).toBeNull();
  });

  it('expands into a plain textarea holding the note, and collapses back to the preview', () => {
    renderNote({ '/code/app': 'Fix the build' });
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(editor().value).toBe('Fix the build');
    expect(screen.queryByTestId('note-preview')).toBeNull();

    fireEvent.click(toggle());
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByTestId('note-preview').textContent).toBe('Fix the build');
  });

  it('saves after typing stops, not on each keystroke', () => {
    vi.useFakeTimers();
    const { save } = renderNote();
    fireEvent.click(toggle());
    for (const value of ['a', 'ab', 'abc']) {
      fireEvent.change(editor(), { target: { value } });
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }
    expect(save).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('/code/app', 'abc');
  });

  it('saves at once on blur', () => {
    const { save } = renderNote();
    fireEvent.click(toggle());
    fireEvent.change(editor(), { target: { value: 'quick' } });
    fireEvent.blur(editor());
    expect(save).toHaveBeenCalledWith('/code/app', 'quick');
  });

  it.each([
    { result: { ok: false, code: 'UNKNOWN_REPO' } as const, message: /not in the current scan/ },
    // The handler accepts exactly `MAX_NOTE_LENGTH` characters, so the limit is "at most".
    {
      result: { ok: false, code: 'TOO_LONG' } as const,
      message: new RegExp(`too long.*Keep it to ${MAX_NOTE_LENGTH} characters or fewer\\.`),
    },
    { result: { ok: false, code: 'FAILED' } as const, message: /Could not save/ },
  ])('shows why a save failed: $result.code', async ({ result, message }) => {
    renderNote({}, { save: vi.fn(async () => result) });
    fireEvent.click(toggle());
    fireEvent.change(editor(), { target: { value: 'x' } });
    fireEvent.blur(editor());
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
    fireEvent.change(editor(), { target: { value: 'x' } });
    fireEvent.blur(editor());
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('Could not save the note.');

    fireEvent.change(editor(), { target: { value: 'xy' } });
    fireEvent.blur(editor());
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
    fireEvent.change(editor(), { target: { value: 'one' } });
    fireEvent.blur(editor());
    fireEvent.change(editor(), { target: { value: 'two' } });
    fireEvent.blur(editor());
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
