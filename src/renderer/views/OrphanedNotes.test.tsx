// @vitest-environment jsdom

import '../notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  NoteDeleteResult,
  NoteReattachRequest,
  NoteReattachResult,
  NoteRecord,
  OrphansApi,
  RepoEntry,
} from '../../shared/types';
import { OrphanedNotesView, type OrphanedNotesViewProps } from './OrphanedNotes';

const orphan: NoteRecord = {
  id: 'orphan',
  realpath: '/old/app',
  normalizedOriginUrl: 'github.com/acme/app',
  lastKnownPath: '/old/app',
  lastKnownRemote: 'git@github.com:acme/app.git',
  text: 'Remember to rebase',
  updatedAt: '2026-11-01T00:00:00.000Z',
  orphaned: true,
};

const second: NoteRecord = { ...orphan, id: 'second', lastKnownPath: '/old/tool', lastKnownRemote: null, text: 'Tool note' };

const entry = (name: string): RepoEntry => ({
  id: `/code/${name}`,
  name,
  path: `/code/${name}`,
  displayPath: `~/code/${name}`,
  status: 'loaded',
});
const alpha = entry('alpha');
const beta = entry('beta');

/** A fake bridge. `notes` stands in for `notes.json`, and `betaText` for the note beta already has. */
function fakeApi(initial: NoteRecord[] = [orphan, second], betaText = 'Beta note') {
  const notes = [...initial];
  const api = {
    listOrphanedNotes: vi.fn(async () => notes.filter((note) => note.orphaned)),
    reattachNote: vi.fn(async ({ noteId, targetRealpath, mode }: NoteReattachRequest): Promise<NoteReattachResult> => {
      const index = notes.findIndex((note) => note.id === noteId);
      if (index === -1) return { ok: false, code: 'NOT_ORPHAN' };
      if (targetRealpath === beta.id && betaText !== '' && mode === undefined) return { ok: false, code: 'CONFLICT' };
      const { orphaned: _orphaned, ...rest } = notes[index]!;
      const text = mode === 'merge' ? `${betaText}\n\n${rest.text}` : rest.text;
      const moved = { ...rest, realpath: targetRealpath, text };
      notes[index] = moved;
      return { ok: true, note: moved };
    }),
    deleteOrphanedNote: vi.fn(async (noteId: string): Promise<NoteDeleteResult> => {
      const index = notes.findIndex((note) => note.id === noteId);
      if (index === -1) return { ok: false, code: 'NOT_ORPHAN' };
      notes.splice(index, 1);
      return { ok: true };
    }),
  } satisfies OrphansApi;
  return { api, notes };
}

const settle = () => act(async () => {});

async function renderView(api: OrphansApi, props: Partial<OrphanedNotesViewProps> = {}) {
  const onNotesChanged = vi.fn();
  const view = render(
    <OrphanedNotesView
      api={api}
      entries={[alpha, beta]}
      noteTexts={new Map([[beta.id, 'Beta note']])}
      reloadKey={0}
      onNotesChanged={onNotesChanged}
      {...props}
    />,
  );
  await settle();
  return { ...view, onNotesChanged };
}

const rows = () => screen.queryAllByTestId('orphan');
const rowTexts = () => rows().map((row) => within(row).getByTestId('orphan-text').textContent);
const click = (name: string | RegExp, scope: HTMLElement = document.body) =>
  fireEvent.click(within(scope).getByRole('button', { name }));

async function pickTarget(name: string) {
  click('Reattach note from /old/app');
  click(new RegExp(`^${name}`), screen.getByRole('dialog'));
  await settle();
}

/** A promise the test resolves by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const pressEscape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Orphaned notes view', () => {
  it('lists each orphan with its text, last known path and last known remote', async () => {
    const { api } = fakeApi();
    await renderView(api);
    expect(rowTexts()).toEqual(['Remember to rebase', 'Tool note']);
    const [first, other] = rows();
    expect(within(first!).getByTestId('orphan-path').textContent).toBe('/old/app');
    expect(within(first!).getByTestId('orphan-remote').textContent).toBe('git@github.com:acme/app.git');
    expect(within(other!).getByTestId('orphan-remote').textContent).toBe('None');
  });

  it('renders each note as Markdown, as the card and the View note dialog do', async () => {
    const markdown = '# Plan\n\n- [ ] **rebase** onto `main`\n\n<script>alert(1)</script> ![x](https://example.com/x.png)';
    const { api } = fakeApi([{ ...orphan, text: markdown }]);
    await renderView(api);
    const text = within(rows()[0]!).getByTestId('orphan-text');
    expect(text.querySelector('h1')?.textContent).toBe('Plan');
    expect(text.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(text.querySelector('strong')?.textContent).toBe('rebase');
    expect(text.querySelector('code')?.textContent).toBe('main');
    expect(text.querySelector('script, img')).toBeNull();
    expect(text.textContent).toContain('<script>alert(1)</script>');
    expect(text.querySelector('a')?.getAttribute('href')).toBe('https://example.com/x.png');
  });

  it('renders Markdown in the delete confirmation too', async () => {
    const { api } = fakeApi([{ ...orphan, text: '## Gone soon' }]);
    await renderView(api);
    click('Delete note from /old/app');
    expect(within(screen.getByRole('alertdialog')).getByRole('heading', { name: 'Gone soon' })).toBeTruthy();
  });

  it('shows an empty state when there are no orphans', async () => {
    const { api } = fakeApi([]);
    await renderView(api);
    expect(rows()).toEqual([]);
    expect(screen.getByText(/No orphaned notes/)).not.toBeNull();
  });

  it('shows an error when the list cannot load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = fakeApi();
    api.listOrphanedNotes.mockRejectedValueOnce(new Error('ipc down'));
    await renderView(api);
    expect(screen.getByRole('alert').textContent).toBe('Could not read orphaned notes.');
  });

  it('loads the list again when the reload key changes', async () => {
    const { api, notes } = fakeApi();
    const { rerender, onNotesChanged } = await renderView(api);
    notes.splice(1, 1);
    rerender(
      <OrphanedNotesView api={api} entries={[alpha]} noteTexts={new Map()} reloadKey={1} onNotesChanged={onNotesChanged} />,
    );
    await settle();
    expect(rowTexts()).toEqual(['Remember to rebase']);
  });

  describe('reattach', () => {
    it('lists the current entries to pick from', async () => {
      const { api } = fakeApi();
      await renderView(api);
      click('Reattach note from /old/app');
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
        'alpha~/code/alpha',
        'beta~/code/beta',
      ]);
    });

    it('moves the note to a target with no note, then refreshes the list and the entries', async () => {
      const { api, notes } = fakeApi();
      const { onNotesChanged } = await renderView(api);
      await pickTarget('alpha');
      expect(api.reattachNote).toHaveBeenCalledWith({ noteId: 'orphan', targetRealpath: '/code/alpha' });
      expect(notes[0]).toMatchObject({ realpath: '/code/alpha' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(rowTexts()).toEqual(['Tool note']);
      expect(onNotesChanged).toHaveBeenCalledTimes(1);
    });

    it('says when there are no entries to pick', async () => {
      const { api } = fakeApi();
      await renderView(api, { entries: [] });
      click('Reattach note from /old/app');
      expect(within(screen.getByRole('dialog')).getByText('No repos from the last scan.')).not.toBeNull();
    });

    it('Cancel in the picker closes it and changes nothing', async () => {
      const { api, notes } = fakeApi();
      const { onNotesChanged } = await renderView(api);
      const before = structuredClone(notes);
      click('Reattach note from /old/app');
      click('Cancel', screen.getByRole('dialog'));
      await settle();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(api.reattachNote).not.toHaveBeenCalled();
      expect(notes).toEqual(before);
      expect(onNotesChanged).not.toHaveBeenCalled();
    });
  });

  describe('when the target already has a note', () => {
    it('asks to replace or merge, and shows the current note', async () => {
      const { api } = fakeApi();
      await renderView(api);
      await pickTarget('beta');
      const confirm = screen.getByRole('alertdialog');
      expect(within(confirm).getByText('beta already has a note')).not.toBeNull();
      expect(within(confirm).getByLabelText('Current note').textContent).toBe('Beta note');
      expect(rowTexts()).toEqual(['Remember to rebase', 'Tool note']);
    });

    it('renders the current note as Markdown', async () => {
      const { api } = fakeApi();
      await renderView(api, { noteTexts: new Map([[beta.id, '# Beta plan\n\n**ship** it']]) });
      await pickTarget('beta');
      const current = within(screen.getByRole('alertdialog')).getByLabelText('Current note');
      expect(within(current).getByRole('heading', { level: 1, name: 'Beta plan' })).toBeTruthy();
      expect(current.querySelector('strong')?.textContent).toBe('ship');
      expect(current.textContent).not.toMatch(/[#*]/);
    });

    it('Replace sends mode replace and moves the note', async () => {
      const { api, notes } = fakeApi();
      const { onNotesChanged } = await renderView(api);
      await pickTarget('beta');
      click('Replace', screen.getByRole('alertdialog'));
      await settle();
      expect(api.reattachNote).toHaveBeenLastCalledWith({ noteId: 'orphan', targetRealpath: '/code/beta', mode: 'replace' });
      expect(notes[0]).toMatchObject({ realpath: '/code/beta', text: 'Remember to rebase' });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(rowTexts()).toEqual(['Tool note']);
      expect(onNotesChanged).toHaveBeenCalledTimes(1);
    });

    it('Merge sends mode merge', async () => {
      const { api, notes } = fakeApi();
      await renderView(api);
      await pickTarget('beta');
      click('Merge', screen.getByRole('alertdialog'));
      await settle();
      expect(api.reattachNote).toHaveBeenLastCalledWith({ noteId: 'orphan', targetRealpath: '/code/beta', mode: 'merge' });
      expect(notes[0]).toMatchObject({ realpath: '/code/beta', text: 'Beta note\n\nRemember to rebase' });
    });

    it('Cancel leaves both notes as they were', async () => {
      const { api, notes } = fakeApi();
      const { onNotesChanged } = await renderView(api);
      const before = structuredClone(notes);
      await pickTarget('beta');
      click('Cancel', screen.getByRole('alertdialog'));
      await settle();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.reattachNote).toHaveBeenCalledTimes(1);
      expect(notes).toEqual(before);
      expect(rowTexts()).toEqual(['Remember to rebase', 'Tool note']);
      expect(onNotesChanged).not.toHaveBeenCalled();
    });

    it('shows the reason when main refuses a merge as too long', async () => {
      const { api } = fakeApi();
      await renderView(api);
      await pickTarget('beta');
      api.reattachNote.mockResolvedValueOnce({ ok: false, code: 'TOO_LONG' });
      click('Merge', screen.getByRole('alertdialog'));
      await settle();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByRole('alert').textContent).toMatch(/too long/);
    });
  });

  describe('delete', () => {
    it('asks first, then removes the note and refreshes the list', async () => {
      const { api, notes } = fakeApi();
      const { onNotesChanged } = await renderView(api);
      click('Delete note from /old/app');
      const confirm = screen.getByRole('alertdialog');
      expect(within(confirm).getByText('Delete this note?')).not.toBeNull();
      expect(api.deleteOrphanedNote).not.toHaveBeenCalled();
      click('Delete', confirm);
      await settle();
      expect(api.deleteOrphanedNote).toHaveBeenCalledWith('orphan');
      expect(notes.map((note) => note.id)).toEqual(['second']);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(rowTexts()).toEqual(['Tool note']);
      expect(onNotesChanged).toHaveBeenCalledTimes(1);
    });

    it('Cancel keeps the note', async () => {
      const { api, notes } = fakeApi();
      await renderView(api);
      const before = structuredClone(notes);
      click('Delete note from /old/app');
      click('Cancel', screen.getByRole('alertdialog'));
      await settle();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.deleteOrphanedNote).not.toHaveBeenCalled();
      expect(notes).toEqual(before);
      expect(rowTexts()).toEqual(['Remember to rebase', 'Tool note']);
    });

    it('refreshes the list when main says the note is no longer an orphan', async () => {
      const { api, notes } = fakeApi();
      const { onNotesChanged } = await renderView(api);
      notes.splice(0, 1);
      click('Delete note from /old/app');
      click('Delete', screen.getByRole('alertdialog'));
      await settle();
      expect(screen.getByRole('alert').textContent).toMatch(/no longer an orphan/);
      expect(rowTexts()).toEqual(['Tool note']);
      expect(onNotesChanged).not.toHaveBeenCalled();
    });

    it('shows a failure when the request rejects, and keeps the row', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { api } = fakeApi();
      await renderView(api);
      api.deleteOrphanedNote.mockRejectedValueOnce(new Error('ipc down'));
      click('Delete note from /old/app');
      click('Delete', screen.getByRole('alertdialog'));
      await settle();
      expect(screen.getByRole('alert').textContent).toBe('Could not save the change. Try again.');
      expect(rowTexts()).toEqual(['Remember to rebase', 'Tool note']);
      expect(console.error).toHaveBeenCalledWith('Could not change an orphaned note', expect.any(Error));
    });
  });

  describe('while a request is in flight', () => {
    type Api = ReturnType<typeof fakeApi>['api'];
    const cases: {
      name: string;
      role: 'dialog' | 'alertdialog';
      /** Holds the next request on `gate`, then opens the dialog and clicks the action. */
      start(api: Api, gate: Promise<never>): Promise<void>;
      done: NoteReattachResult | NoteDeleteResult;
    }[] = [
      {
        name: 'the picker',
        role: 'dialog',
        start: async (api, gate) => {
          api.reattachNote.mockReturnValueOnce(gate);
          await pickTarget('alpha');
        },
        done: { ok: true, note: orphan },
      },
      {
        name: 'the conflict confirm, on Merge',
        role: 'alertdialog',
        start: async (api, gate) => {
          await pickTarget('beta');
          api.reattachNote.mockReturnValueOnce(gate);
          click('Merge', screen.getByRole('alertdialog'));
          await settle();
        },
        done: { ok: true, note: orphan },
      },
      {
        name: 'the conflict confirm, on Replace',
        role: 'alertdialog',
        start: async (api, gate) => {
          await pickTarget('beta');
          api.reattachNote.mockReturnValueOnce(gate);
          click('Replace', screen.getByRole('alertdialog'));
          await settle();
        },
        done: { ok: true, note: orphan },
      },
      {
        name: 'the delete confirm',
        role: 'alertdialog',
        start: async (api, gate) => {
          api.deleteOrphanedNote.mockReturnValueOnce(gate);
          click('Delete note from /old/app');
          click('Delete', screen.getByRole('alertdialog'));
          await settle();
        },
        done: { ok: true },
      },
    ];

    it.each(cases)('$name disables its buttons and stays open until the answer arrives', async ({ role, start, done }) => {
      const { api } = fakeApi();
      await renderView(api);
      const gate = deferred<never>();
      await start(api, gate.promise);

      const dialog = screen.getByRole(role);
      const buttons = within(dialog).getAllByRole('button');
      expect(buttons.length).toBeGreaterThan(1);
      expect(buttons.every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
      click('Cancel', dialog);
      pressEscape();
      await settle();
      expect(screen.getByRole(role)).toBe(dialog);

      gate.resolve(done as never);
      await settle();
      expect(screen.queryByRole(role)).toBeNull();
    });
  });

  describe('when main refuses a reattach', () => {
    const messages = {
      NOT_ORPHAN: 'That note is no longer an orphan. The list now shows the current orphans.',
      UNKNOWN_REPO: 'That repo is not in the last scan. Refresh and try again.',
      FAILED: 'Could not save the change. Try again.',
      CONFLICT: 'That repo already has a note. Try again and choose Replace or Merge.',
    };
    type Outcome = keyof typeof messages | 'rejected';
    const stages = [
      { stage: 'picker', button: null },
      { stage: 'conflict confirm', button: 'Merge' },
      { stage: 'conflict confirm', button: 'Replace' },
    ] as const;
    const outcomes: Outcome[] = ['NOT_ORPHAN', 'UNKNOWN_REPO', 'FAILED', 'rejected', 'CONFLICT'];
    // A CONFLICT answer to a request without a mode opens the confirm instead, which other tests cover.
    const cases = stages.flatMap(({ stage, button }) =>
      outcomes.filter((outcome) => button !== null || outcome !== 'CONFLICT').map((outcome) => ({ stage, button, outcome })),
    );

    it.each(cases)('$outcome from the $stage ($button) shows why, closes the dialog and leaves the entries alone', async ({
      button,
      outcome,
    }) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { api, notes } = fakeApi();
      const { onNotesChanged } = await renderView(api);
      const before = structuredClone(notes);
      const answer = () =>
        outcome === 'rejected'
          ? api.reattachNote.mockRejectedValueOnce(new Error('ipc down'))
          : api.reattachNote.mockResolvedValueOnce({ ok: false, code: outcome });

      if (button === null) {
        answer();
        await pickTarget('alpha');
      } else {
        await pickTarget('beta');
        answer();
        click(button, screen.getByRole('alertdialog'));
        await settle();
      }

      expect(screen.getByRole('alert').textContent).toBe(messages[outcome === 'rejected' ? 'FAILED' : outcome]);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.listOrphanedNotes).toHaveBeenCalledTimes(outcome === 'NOT_ORPHAN' ? 2 : 1);
      expect(rowTexts()).toEqual(['Remember to rebase', 'Tool note']);
      expect(notes).toEqual(before);
      expect(onNotesChanged).not.toHaveBeenCalled();
    });
  });
});
